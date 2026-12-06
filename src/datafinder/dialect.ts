/**
 * The SQL a query is written in. The generator writes Postgres by default; a dialect says where another database
 * differs, so the same query can be sent to DuckDB or Databricks: by translating the Postgres (`translate`, DuckDB), or by the hooks below, which
 * the generator calls as it writes (Databricks).
 *
 * Only what differs is here. Everything the databases share (joins, CASE, window functions, COUNT(DISTINCT), LIKE ...
 * ESCAPE, `||`, typed date literals, `INTERVAL '7' DAY`, ...) is written once by the generator.
 */
import { DatePart, ScalarFunction, SortDirection, SortOperation, VectorValue } from '../model/relational';

export type DialectName = 'postgres' | 'duckdb' | 'databricks';

/** What a joined group is ordered by: the SQL of the key, and which way, and where a missing value goes. */
export interface StringAggKey {
  readonly expression: string;
  readonly descending: boolean;
  readonly nullsFirst: boolean;
}

export interface SqlDialect {
  readonly name: DialectName;

  /**
   * A dialect that is Postgres written again: the generator writes Postgres and this gives the SQL of the database, as Python's
   * `sql_for_dialect` does with sqlglot. A dialect without it is written by the generator itself, through the hooks below.
   */
  translate?(postgresSql: string): string;

  /** A name as an identifier, used for the names of the result's columns. */
  quoteIdentifier(name: string): string;

  /** A string as a literal that can never end early, whatever it holds. */
  stringLiteral(value: string): string;

  /** What separates the columns of a SELECT: Postgres is written with a bare comma, and the databases translated from it with a comma and a space. */
  readonly listSeparator: string;

  /** ` ASC` or ` DESC` and where a missing value goes, for a database whose default can be left unsaid (`sortSuffix` says it every time). */
  sortSuffix(sort: SortOperation): string;

  /** A date and a timestamp as a typed literal, from the quoted text (`'2024-01-31'`). */
  dateLiteral(quoted: string): string;
  timestampLiteral(quoted: string): string;

  /** The part of a date `DATE_TRUNC` cuts to, from its name in capitals (`MONTH`). */
  truncPart(part: string): string;

  /** `EXISTS` over a SELECT. */
  exists(select: string): string;

  /** The name of a function or an aggregate where the database spells it other than Postgres does. */
  functionName(name: string): string;

  /** The current time. */
  readonly currentTimestamp: string;

  /** `element` is not in the list `values` (SQL, in brackets). */
  notIn(element: string, values: string): string;

  /** The remainder of `left` divided by `right`. */
  mod(left: string, right: string): string;

  /** The type of a whole number that a day count is cast to. */
  readonly integerType: string;

  /** The type a float constant is cast to, so it comes back as a double and not a decimal. */
  readonly doubleType: string;

  /** The ISO day of the week of a date or timestamp, 1 = Monday through 7 = Sunday. */
  isoDayOfWeek(expression: string): string;

  /** Whole `unit`s from `from` to `to`; both are SQL expressions. */
  dateDiff(unit: DatePart, from: string, to: string): string;

  /** Whether `expression` has a match for the regular expression `pattern` anywhere in it; both are SQL expressions. */
  regexMatches(expression: string, pattern: string): string;

  /** The distance (or the inner product) between the vector column `column` and `vector`, which is written as a literal. */
  vectorDistance(metric: ScalarFunction, column: string, vector: VectorValue): string;

  /**
   * The values of a group joined with `separator` (an SQL literal), in the order given. `windowed` is that the aggregate is over a window,
   * not a group.
   */
  stringAgg(expression: string, separator: string, orderBy: StringAggKey[], windowed: boolean): string;

  /** Whether a `SELECT DISTINCT` is ordered by the names of the columns it selects, as Databricks needs once the columns are aliased. */
  readonly distinctOrderedByName: boolean;

  /**
   * How the values of a percentile are ordered, ` ASC` or ` DESC` with where a missing value goes if the database does not have the
   * default of Postgres, where it is the largest: last in ascending order and first in descending.
   */
  percentileOrdering(descending: boolean): string;
}

import { POSTGRES } from './dialects/postgres';
import { DUCKDB } from './dialects/duckdb';
import { DATABRICKS } from './dialects/databricks';

export { POSTGRES, DUCKDB, DATABRICKS };
export { sortSuffix } from './dialects/shared';

const DIALECTS: Record<DialectName, SqlDialect> = { postgres: POSTGRES, duckdb: DUCKDB, databricks: DATABRICKS };

/** A dialect by name, or as given. */
export function dialectOf(dialect: DialectName | SqlDialect): SqlDialect {
  if (typeof dialect !== 'string') return dialect;
  const found = DIALECTS[dialect];
  if (found === undefined) throw new Error(`Unknown SQL dialect '${dialect}': one of ${Object.keys(DIALECTS).join(', ')}`);
  return found;
}
