import { describe, it, expect } from 'vitest';
import { IntegerAttribute } from '../src/datafinder/typed-attributes';
import { Column, JoinOperation, JoinKind, NoOperation, Table, TableAlias, QuerySpecification, Decimal, Interval, ComparisonOperation, ComparisonOperator, LogicalOperation, LogicalOperator, IsNullOperation, MilestoningScheme, Schema, UnionOperation, queryOf, schemaOf, tablesReadBy, JoinTreeNodeOperation, StepMap, StepSet, ColumnWithJoin, StringConstantOperation } from '../src/model/relational';
import { _QUERY_FIRM_X_PEOPLE, _QUERY_POSITION_VIEW, _QUERY_RATE_QUERY, _QUERY_UNIT_QUERY } from './generated_examples/sql_queries/SQLQueriesMappingQueries';
import { _QUERY_CUSTOMER_SETS } from './generated_examples/sql_query_sets/SQLQuerySetsMappingQueries';

/** or on the operations that are not conditions of a column. Where the parentheses go in a chain of and and or is in the specs (finance trade_or). */
describe('or', () => {
  const price = new IntegerAttribute('Price', 'price', 'INT', new Table('trades', []));
  // exists and not exists combined with or, under an and, are specced (orgchart_exists: exists_or_a_comparison_under_an_and, not_exists_or_a_comparison)
  describe('or', () => {
    it('NoOperation or anything matches every row', () => {
      expect(new NoOperation().or(price.eq(1))).toBeInstanceOf(NoOperation);
    });

  });
});

describe('column nullable', () => {
  describe('Column nullable', () => {
    it('is nullable by default', () => {
      expect(new Column('name', 'VARCHAR').nullable).toBe(true);
    });

    it('can be declared not null', () => {
      expect(new Column('name', 'VARCHAR', undefined, false, false).nullable).toBe(false);
    });

    it('is never nullable for a primary key', () => {
      expect(new Column('id', 'INTEGER', undefined, true).nullable).toBe(false);
      expect(new Column('id', 'INTEGER', undefined, true, true).nullable).toBe(false);
    });
  });
});

describe('column owner', () => {
  describe('a column is owned by a Relation', () => {
    it('a table owns the columns it is made of', () => {
      const a = new Column('a', 'INT');
      const table = new Table('t', [a]);
      expect(a.owner).toBe(table);
      expect(a.ownerRelation).toBe(table);
      expect(a.ownerName).toBe('t');
    });

    it('is read by the qualified name of its table', () => {
      const column = new Column('a', 'INT', new Table('t', []));
      expect(column.ownerName).toBe('t');
    });

    it('refuses a name for an owner', () => {
      expect(() => new Column('a', 'INT', 't' as never)).toThrow(/owned by a Relation, not by the name 't'/);
    });

    it('says clearly that a column has no owner', () => {
      const column = new Column('a', 'INT');
      expect(column.owner).toBeUndefined();
      expect(() => column.ownerRelation).toThrow(/Column 'a' has no owner/);
    });

    it('a table alias is a named relation, and an alias of a table has columns of its own', () => {
      const table = new Table('t', [new Column('a', 'INT')]);
      const alias = new TableAlias(table, 't1');
      expect(alias.name).toBe('t1');
      expect(alias.relation).toBe(table);
      // the same names and types, owned by the alias: that tells employee.manager_id from manager.id when a table is on both sides
      expect(alias.columns.map(c => [(c as Column).name, (c as Column).type, (c as Column).ownerRelation])).toEqual([['a', 'INT', alias]]);
      expect(alias.columns[0]).not.toBe(table.columns[0]);
      expect(alias.column('b', 'VARCHAR').ownerRelation).toBe(alias);
      expect(alias.column('a', 'INT')).toBe(alias.columns[0]);
      expect(alias.qualifiedName).toBe('t1');
      expect(new Column('a', 'INT', alias).ownerName).toBe('t1');
    });

    it('a query has no name to read its columns by', () => {
      const query = new QuerySpecification([], undefined as never, [], undefined);
      expect(() => new Column('a', 'INT', query).ownerName).toThrow(/has no name/);
    });
  });
});

/**
 * What a spec cannot say about a decimal: the error thrown for what is not digits. The constants it writes (`CAST('0.10' AS DECIMAL(2, 2))`,
 * its precision and scale) are in the full SQL of the decimal specs (`a_navigation_is_filtered_by_a_decimal`, ...).
 */
describe('decimal', () => {
  describe('a decimal', () => {
    it('refuses what is not digits', () => {
      for (const bad of ['', 'abc', '1e3', '1.2.3', 'NaN', '0x10']) expect(() => new Decimal(bad), bad).toThrow('A decimal is written as digits');
    });
  });
});

/** The time between two timestamps is an interval, not a number: compared with an Interval, with a min and a max, and no arithmetic. */
describe('Interval', () => {
  describe('Interval', () => {
    it('is made of a length of time', () => {
      expect(Interval.days(2).milliseconds).toBe(172_800_000);
      expect(Interval.hours(36).totalSeconds()).toBe(129_600);
      expect(Interval.seconds(1.5).equals(Interval.milliseconds(1500))).toBe(true);
      expect(() => new Interval(NaN)).toThrow(RangeError);
    });
  });
});

/** JoinOperation(name, target, operation, kind): a join is a condition, and the owner of each column in it says which side it is on. */
describe('JoinOperation', () => {
  const firms = () => new Table('org.firms', []);
  const persons = () => new Table('org.persons', []);
  const firmId = () => new Column('id', 'INT', firms(), true);
  const personFirm = () => new Column('firm_id', 'INT', persons());
  describe('on keys', () => {
    it('is one column equal to another, with the target the table joined', () => {
      const join = JoinOperation.onKeys('Firm', firms(), personFirm(), firmId(), JoinKind.LEFT);
      expect(join.kind).toBe(JoinKind.LEFT);
      expect(join.operation).toBeInstanceOf(ComparisonOperation);
      expect(join.table.name).toBe('org.firms');
      const [source, target] = join.keys();
      expect((source.ownerRelation as Table).name).toBe('org.persons');
      expect((target.ownerRelation as Table).name).toBe('org.firms');
      expect(join.columns().map(c => c.name)).toEqual(['firm_id', 'id']);
    });

    it('the owner of a column says which side it is on', () => {
      const join = JoinOperation.onKeys('Firm', firms(), personFirm(), firmId(), JoinKind.INNER);
      expect(join.isTarget(personFirm())).toBe(false);
      expect(join.isTarget(firmId())).toBe(true);
    });

    it('a table joined to itself is read through an alias that owns its columns', () => {
      const employees = new Table('hr.employees', []);
      const join = JoinOperation.onKeys('Manager', employees, new Column('manager_id', 'INT', employees), new Column('id', 'INT', employees, true), JoinKind.LEFT);
      expect(join.target).toBeInstanceOf(TableAlias);
      expect((join.target as TableAlias).name).toBe('Manager');
      expect(join.table).toBe(employees);
      const [source, target] = join.keys();
      expect(source.ownerRelation).toBe(employees);
      expect(target.ownerRelation).toBe(join.target);
      expect(join.isTarget(source)).toBe(false);
      expect(join.isTarget(target)).toBe(true);
    });

    it('a column that belongs to no relation cannot say which side it is on', () => {
      expect(() => new JoinOperation('x', firms(), new ComparisonOperation(new Column('a', 'INT'), ComparisonOperator.EQUAL, firmId()), JoinKind.LEFT)).toThrow();
    });

    it('a condition with more than the keys has no key pair to read', () => {
      const join = JoinOperation.onKeys('Firm', firms(), personFirm(), firmId(), JoinKind.LEFT);
      const more = new JoinOperation('Firm', join.target, new LogicalOperation(join.operation, LogicalOperator.AND,
        new IsNullOperation(new Column('flag', 'INT', firms()))), JoinKind.LEFT);
      expect(() => more.keys()).toThrow('no key to read');
      expect(more.columns().map(c => c.name)).toEqual(['firm_id', 'id', 'flag']);
    });
  });
});

// Ports of Python's test_milestoning_scheme and test_query_of: a milestoning scheme is one of the supported milestonings, and a query that
// a class is mapped to is an alias of a query expression, which carries the SQL it was read from and what it reads.
describe('query relations', () => {
  describe('MilestoningScheme.kind', () => {
    const kinds: [string, ConstructorParameters<typeof MilestoningScheme>, string][] = [
      ['processing only', ['any name', 'in_z', 'out_z'], 'processing_only'],
      ['a business date', ['any name', undefined, undefined, 'd'], 'business_date'],
      ['a business date and processing', ['any name', 'in_z', 'out_z', 'd'], 'business_date_processing'],
      ['bitemporal', ['any name', 'in_z', 'out_z', undefined, 'f', 't'], 'bitemporal'],
      ['a business range', ['any name', undefined, undefined, undefined, 'f', 't'], 'business_date_range'],
      ['a processing snapshot', ['any name', undefined, undefined, undefined, undefined, undefined, undefined, 'taken_at'], 'processing_snapshot'],
    ];
    it.each(kinds)('%s is a kind', (_label, args, kind) => {
      expect(new MilestoningScheme(...args).kind()).toBe(kind);
    });

    const refused: [string, ConstructorParameters<typeof MilestoningScheme>, RegExp][] = [
      ['no columns', ['odd'], /has no columns/],
      ['a processing start alone', ['odd', 'in_z'], /has both processing_start and processing_end/],
      ['a processing end alone', ['odd', undefined, 'out_z'], /has both processing_start and processing_end/],
      ['a business start alone', ['odd', undefined, undefined, undefined, 'f'], /has both business_date_from and business_date_to/],
      ['a business end and a business date', ['odd', undefined, undefined, 'd', undefined, 't'], /has both business_date_from and business_date_to/],
      ['a business date and a range', ['odd', undefined, undefined, 'd', 'f', 't'], /a business date .* or a business range .*, not both/],
      ['a snapshot beside a processing range', ['odd', 'in_z', 'out_z', undefined, undefined, undefined, undefined, 'taken_at'],
        /cannot be combined with processing_start, processing_end/],
      ['a snapshot beside a business date', ['odd', undefined, undefined, 'd', undefined, undefined, undefined, 'taken_at'], /cannot be combined with business_date/],
    ];
    it.each(refused)('%s is refused', (_label, args, message) => {
      expect(() => new MilestoningScheme(...args).kind()).toThrow(message);
    });
  });
  describe('queryOf', () => {
    const people = new Table('people', [new Column('id', 'INT'), new Column('name', 'VARCHAR')]);

    it('a table, and an alias of a table, are not queries', () => {
      expect(queryOf(people)).toBeUndefined();
      expect(queryOf(new TableAlias(people, 'p'))).toBeUndefined();
    });

    it('an alias of a select is a query', () => {
      const select = new QuerySpecification([new Column('id', 'INT', people)], new NoOperation(), [], people);
      const alias = new TableAlias(select, 'PEOPLE_Q', [new Column('id', 'INT')]);
      expect(queryOf(alias)).toBe(alias);
    });

    it('the union of the sets of a class is an alias of a union, and a query', () => {
      expect(_QUERY_CUSTOMER_SETS.relation).toBeInstanceOf(UnionOperation);
      expect(queryOf(_QUERY_CUSTOMER_SETS)).toBe(_QUERY_CUSTOMER_SETS);
    });
  });
  describe('a query that a class is mapped to', () => {
    it('has the SQL it was read from', () => {
      expect(_QUERY_FIRM_X_PEOPLE.sql).toContain('SELECT p.person_id, p.first_name');
      expect(_QUERY_POSITION_VIEW.sql).toContain('SUM(qty) AS quantity');
    });

    it('reads the tables of the data store, and the queries it reads', () => {
      expect(_QUERY_FIRM_X_PEOPLE.reads.map(r => r.qualifiedName)).toEqual(['org.people', 'org.firms']);
      expect(tablesReadBy(_QUERY_FIRM_X_PEOPLE).map(t => t.qualifiedName)).toEqual(['org.people', 'org.firms']);
      expect(tablesReadBy(new Table('org.people', []))).toEqual([]);
    });

    it('has the schema of the first table it reads, and a table its own', () => {
      const schema = new Schema('org');
      const table = new Table('t', [], schema);
      expect(schemaOf(table)).toBe(schema);
      expect(schemaOf(_QUERY_FIRM_X_PEOPLE)?.name).toBe('org');   // the generated tables a query reads are in the schema of the mapping's stores module
    });

    it('keeps its milestoning scheme with the columns it makes', () => {
      expect(_QUERY_RATE_QUERY.milestoningScheme?.kind()).toBe('business_date_range');
      expect(_QUERY_RATE_QUERY.milestoningColumns).toBeDefined();
      expect(_QUERY_UNIT_QUERY.milestoningScheme).toBeUndefined();
    });
  });
});

/**
 * A join step has a value identity: steps that say the same are one wherever they are collected (`StepMap` and `StepSet` hold them by `key()`). The
 * SQL that follows from it (one join for a navigation written twice, another for other dates) is specced: finance `branch` and `milestoned_union_order`.
 */
describe('a join step', () => {
  const firms = new Table('firms', [new Column('id', 'INT'), new Column('name', 'VARCHAR')]);
  const people = new Table('people', [new Column('id', 'INT'), new Column('firm_id', 'INT')]);
  const join = () => JoinOperation.onKeys('firm', firms, people.columns[1], firms.columns[0], JoinKind.LEFT);
  const step = (options: { many?: boolean; businessDate?: Date; parent?: JoinTreeNodeOperation } = {}) =>
    new JoinTreeNodeOperation(join(), options.parent, options.many ?? false, true, options.businessDate ?? null, null);

  it('is equal to a step made again from the same join and dates, though not the same object', () => {
    const first = step();
    const again = step();
    expect(again).not.toBe(first);
    expect(again.key()).toBe(first.key());
    expect(again.equals(first)).toBe(true);
  });

  it('is another step for other dates, a to-many flag or another step above', () => {
    const first = step();
    expect(step({ businessDate: new Date('2024-01-01') }).equals(first)).toBe(false);
    expect(step({ businessDate: new Date('2024-01-01') }).equals(step({ businessDate: new Date('2024-01-01') }))).toBe(true);
    expect(step({ many: true }).equals(first)).toBe(false);
    expect(step({ parent: step() }).equals(first)).toBe(false);
    expect(step({ parent: step() }).equals(step({ parent: step() }))).toBe(true);
  });

  it('has the filter that was set on its join after it was made in its key', () => {
    const first = step();
    const filtered = step();
    const before = filtered.key();
    filtered.join.filter = new ComparisonOperation(new ColumnWithJoin(firms.columns[1], filtered), ComparisonOperator.EQUAL, new StringConstantOperation('Acme'));
    expect(filtered.key()).not.toBe(before);
    expect(filtered.equals(first)).toBe(false);
    // the same condition written on another copy of the step, which reads its own step, is the same step
    const copy = step();
    copy.join.filter = new ComparisonOperation(new ColumnWithJoin(firms.columns[1], copy), ComparisonOperator.EQUAL, new StringConstantOperation('Acme'));
    expect(copy.equals(filtered)).toBe(true);
    copy.join.filter = new ComparisonOperation(new ColumnWithJoin(firms.columns[1], copy), ComparisonOperator.EQUAL, new StringConstantOperation('Beta'));
    expect(copy.equals(filtered)).toBe(false);
  });

  it('is one entry of a StepMap and a StepSet with the steps that say the same', () => {
    const map = new StepMap<string>();
    const first = step();
    map.set(first, 'first');
    expect(map.get(step())).toBe('first');
    expect(map.has(step())).toBe(true);
    map.set(step(), 'again');
    expect(map.size).toBe(1);
    expect([...map.keys()]).toEqual([first]);
    expect(map.has(step({ many: true }))).toBe(false);
    expect(map.delete(step())).toBe(true);
    expect(map.size).toBe(0);

    const set = new StepSet();
    set.add(first).add(step()).add(step({ many: true }));
    expect(set.size).toBe(2);
    expect(set.has(step())).toBe(true);
  });
});
