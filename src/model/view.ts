import { MilestonedTable } from './milestoning';
import {
  Alias, Column, NoOperation, QuerySpecification, type RelationalOperationElement, Table, containsAggregate, containsAggregateOrWindow, pyList,
} from './relational';

export type RefreshKind = 'manual' | 'every' | 'cron' | 'on_update' | 'on_commit';

/**
 * When a materialized view is brought up to date with the tables it reads, as Python's `Refresh`. A backend supports some of these and refuses the others,
 * and says so when the DDL is written (`SqlDialect.refreshKinds`).
 *
 * `manual` is on request (the default: nothing in the DDL), `every` on a schedule of hours, days or weeks, `cron` on a Quartz cron schedule (six fields,
 * in a time zone), `on_update` when a table it reads changes (at most as often as `atMostEveryMs`), and `on_commit` when a transaction commits.
 */
export class Refresh {
  private constructor(
    readonly kind: RefreshKind,
    readonly period?: readonly [number, 'hour' | 'day' | 'week'],
    readonly cron?: string,
    readonly timeZone?: string,
    readonly atMostEveryMs?: number,
  ) {}

  static manual(): Refresh { return new Refresh('manual'); }

  /** On a schedule of every so many hours, days or weeks: give one of them. */
  static every(options: { hours?: number; days?: number; weeks?: number }): Refresh {
    const given = ([['hour', options.hours], ['day', options.days], ['week', options.weeks]] as const).filter(([, n]) => n !== undefined);
    if (given.length !== 1) throw new Error(`A schedule is every so many hours, days or weeks, one of them, but ${given.length} were given`);
    const [unit, n] = given[0];
    if (!Number.isInteger(n) || (n as number) < 1) throw new Error(`A schedule is every one or more ${unit}s, but ${n} was given`);
    return new Refresh('every', [n as number, unit]);
  }

  /** On a Quartz cron schedule: seconds, minutes, hours, day of month, month and day of week, with `?` for the day field that is not used. */
  static onCron(cron: string, timeZone: string): Refresh {
    if (cron.trim().split(/\s+/).length !== 6) throw new Error(`A cron schedule has six fields (seconds minutes hours day-of-month month day-of-week), but "${cron}" was given`);
    if (timeZone.trim() === '') throw new Error('A cron schedule needs a time zone');
    return new Refresh('cron', undefined, cron, timeZone);
  }

  /** When a table the view reads changes, and no more often than `atMostEveryMs` (at least a minute) when it is given. */
  static onUpdate(atMostEveryMs?: number): Refresh {
    if (atMostEveryMs !== undefined && atMostEveryMs < 60_000) throw new Error(`A refresh on update is at most every minute or longer, but ${atMostEveryMs / 1000} seconds was given`);
    return new Refresh('on_update', undefined, undefined, undefined, atMostEveryMs);
  }

  static onCommit(): Refresh { return new Refresh('on_commit'); }
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Raised when a view definition can't be made reproducible or unambiguous. */
export class ViewDefinitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ViewDefinitionError';
  }
}

function checkIdentifier(kind: string, value: unknown): void {
  if (typeof value !== 'string' || !IDENTIFIER.test(value)) {
    throw new ViewDefinitionError(`${kind} must be a plain identifier (letters, digits and underscores), but "${String(value)}" was given`);
  }
}

/**
 * A SQL view definition: a named query specification over a root table, with no dates.
 *
 * A view can hold what ANSI SQL allows in a view's query expression, which is everything a QuerySpecification has: joins, a
 * filter, grouping, aggregates and window functions. It has no ORDER BY or row limit.
 *
 * Its columns are the projection plus the root table's milestoning columns, so consumers choose the point in time when they
 * query it. If the view is grouped, the root's milestoning columns are grouped by too, so each group is a set of rows with the
 * same validity.
 *
 * Construction checks what can be checked from the definition alone. Whether its joins can be pinned to the root row's point in
 * time depends on how the joins are resolved, so that is checked by the SQL generator (`checkViewJoins`).
 *
 * Python's View is also a NamedRelation; one class cannot extend two here, so it has the name and schema itself.
 */
export class View extends QuerySpecification {
  declare readonly table: Table;
  readonly projection: readonly Alias[];
  readonly name: string;
  readonly schema: string;
  /** What was given to group by, before the validity columns are added to a grouped view. */
  readonly declaredGroupBy: readonly RelationalOperationElement[];
  /**
   * Set for a materialized view: a view whose rows are stored, as of when it was refreshed, and the `refresh` that says when it is brought up to date.
   * (Python has a `MaterializedView` class; a class here cannot be both that and a `ViewDefinition`, so it is this.)
   */
  readonly refresh?: Refresh;

  constructor(name: string, schema: string, table: Table, projection: readonly Alias[], filter?: RelationalOperationElement, groupBy: RelationalOperationElement[] = [], refresh?: Refresh) {
    checkIdentifier('View name', name);
    checkIdentifier('Schema name', schema);
    const milestoning = table instanceof MilestonedTable ? table.milestoningColumns.columns() : [];
    const milestoningAliases = milestoning.map(c => new Alias(new Column(c.name, c.type, table), c.name));
    const grouped = [...groupBy];
    if (grouped.length > 0 || projection.some(column => containsAggregate(column))) {
      grouped.push(...milestoningAliases.map(alias => alias.element));
    }
    super([...projection, ...milestoningAliases], filter ?? new NoOperation(), grouped, table);
    this.projection = [...projection];
    this.declaredGroupBy = [...groupBy];
    this.refresh = refresh;
    this.name = name;
    this.schema = schema;
    this.validate();
  }

  get qualifiedName(): string { return this.schema + '.' + this.name; }

  /** Projected column names followed by the root's milestoning columns. */
  columnNames(): string[] {
    return this.columns.map(column => (column as Alias).name);
  }

  private validate(): void {
    if (this.projection.length === 0) throw new ViewDefinitionError('A view needs at least one projected column');
    for (const column of this.projection) {
      if (!(column instanceof Alias)) {
        throw new ViewDefinitionError(`Every projected column needs a name, not a bare ${(column as object).constructor.name}`);
      }
    }
    if (containsAggregateOrWindow(this.filter)) throw new ViewDefinitionError("A view's filter can't contain aggregates, windows or counts");
    if (this.groupBy.some(expression => containsAggregateOrWindow(expression))) {
      throw new ViewDefinitionError("A view can't group by aggregates, windows or counts");
    }
    const names = this.columnNames().map(n => n.toLowerCase());
    const duplicates = [...new Set(names.filter(n => names.filter(m => m === n).length > 1))].sort();
    if (duplicates.length > 0) throw new ViewDefinitionError(`Projected columns resolve to the same name: ${pyList(duplicates)}`);
  }
}
