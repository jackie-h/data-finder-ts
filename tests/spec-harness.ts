/**
 * Runs the backend-agnostic expectations from the Python `datafinder_examples_tests` package
 * (see spec.py `TestExpectation.run`) against a DuckDB-backed TypeScript finder.
 * The specs in tests/generated_specs/ are generated from those Python specs by scripts/generate_spec_tests.py.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as path from 'node:path';
import { expect } from 'vitest';
import { ViewDefinition, type FinderResult, type ViewResult } from '../src/datafinder/runner';
import { Interval } from '../src/model/relational';
import type { DialectName, SqlDialect } from '../src/datafinder/dialect';

let _specsDir: string | undefined;

/** The `specs` folder of the `data-finder-specs` package (models/, mappings/, data/ and a folder for each suite), downloaded the first time. */
export function specsDir(): string {
  if (_specsDir === undefined) {
    const unpacked = path.join(__dirname, '..', '.specs', 'specs');
    // downloaded already: the folder is there, and `uv run` is for the first time, and for a version that is not the one that is here
    _specsDir = existsSync(path.join(unpacked, '..', 'VERSION')) && process.env.SPECS_REFRESH === undefined
      ? unpacked
      : execFileSync('uv', ['run', 'python', 'scripts/specs_source.py'], { encoding: 'utf8' }).trim();
  }
  return _specsDir;
}

/** The `specs` folder of the SQL that data-finder sends to DuckDB (`data-finder-specs-sql-duckdb`): a `.sql` at the path of each spec. */
export function sqlDir(): string {
  const dir = path.join(__dirname, '..', '.specs', 'sql', 'duckdb');
  if (!existsSync(dir)) execFileSync('uv', ['run', 'python', 'scripts/specs_source.py'], { encoding: 'utf8' });
  return dir;
}

/** The `specs` folder of the SQL that data-finder sends to Spark (`data-finder-specs-sql-spark`): a `.sql` at the path of each spec. */
export function sparkSqlDir(): string {
  const dir = path.join(__dirname, '..', '.specs', 'sql', 'spark');
  if (!existsSync(dir)) execFileSync('uv', ['run', 'python', 'scripts/specs_source.py'], { encoding: 'utf8' });
  return dir;
}

/** The `specs` folder of the SQL that data-finder sends to PostgreSQL (`data-finder-specs-sql-postgres`): a `.sql` at the path of each spec. */
export function postgresSqlDir(): string {
  const dir = path.join(__dirname, '..', '.specs', 'sql', 'postgres');
  if (!existsSync(dir)) execFileSync('uv', ['run', 'python', 'scripts/specs_source.py'], { encoding: 'utf8' });
  return dir;
}

/** Path of a CSV file of rows in `data-finder-specs`. */
export function examplePath(file: string): string {
  return path.join(specsDir(), 'data', file);
}

/** What the seeds of the specs load their tables through: a DuckDB connection, or a target that loads a CSV its own way (Spark). */
export interface SeedTarget {
  run(sql: string): Promise<unknown>;
  loadCsv?(table: string, path: string): Promise<void>;
}

/** Load a shipped CSV into an existing table, as the Python tests do with read_csv_auto. */
export async function loadCsv(conn: SeedTarget, table: string, file: string, dir?: string): Promise<void> {
  const csv = dir === undefined ? examplePath(file) : path.join(dir, file);
  if (conn.loadCsv !== undefined) return conn.loadCsv(table, csv);
  await conn.run(`INSERT INTO ${table} SELECT * FROM read_csv_auto('${csv}')`);
}

/** An expected timestamp/date value, compared by instant (Python uses np.datetime64). */
export class Temporal {
  constructor(readonly iso: string) {}
}
export const ts = (iso: string): Temporal => new Temporal(iso);

export interface Expectation {
  columns: string[];
  rows: unknown[][];
  /** The query is refused, with an error of this kind (`value` or `type`, as Python's ValueError and TypeError) and this message (Python's). */
  error?: { kind: string; message: string };
  /** The full SQL the finder writes (the `.sql` file of the spec in the DuckDB SQL package). */
  sql?: string;
  /** The SQL Python sends to Spark (the `.sql` file of the spec in the Spark SQL package), which ours is compared with exactly. */
  sparkSql?: string;
  /** The SQL Python sends to PostgreSQL (the `.sql` file of the spec in the PostgreSQL SQL package), which ours is compared with exactly: no database is run. */
  postgresSql?: string;
  /** Fragment that must appear in the generated SQL. */
  sqlContains?: string;
  /** Fragment that must not appear in the generated SQL. */
  unexpectedSql?: string;
  /** Why the expectation does not apply to the GraphQL backend; the GraphQL specs skip it. */
  skipGraphql?: string;
  /** Why the rows do not apply to DuckDB (it has no materialized views); the SQL of PostgreSQL is still compared, as it needs no database. */
  skipDuckdb?: string;
  /** Why the expectation does not apply to Spark; the Spark specs skip it. */
  skipSpark?: string;
  /** Why no finder query can ask this (the TPC-BiH cases the finders cannot express); the test is skipped. */
  skip?: string;
  /** Why the query of this spec cannot be written in TypeScript: the compiler refuses it (the query is under `@ts-expect-error`, which tsc checks), so the test runs nothing. */
  refusedByTypes?: string;
  /** For a view: the columns its rows are read back in the order of (a view has no order). */
  orderBy?: string[];
  /** For a view: its columns are commented with the descriptions of their properties. */
  comments?: boolean;
  /** Floating point values are compared to a relative 1e-9: the last digits of an aggregate depend on the order of its rows. */
  approximate?: boolean;
}

/** The backend an expectation runs against: SQL is only checked for `duckdb`. */
export type Backend = 'duckdb' | 'graphql' | 'spark';

/** What a runner reports about the last query it ran. */
export interface ColumnReporter {
  readonly lastColumns: string[];
  /** The dialect of the SQL the runner sends, which the expected SQL fragments are in. */
  readonly dialect?: DialectName | SqlDialect;
}

function instant(text: string): number {
  const iso = text.replace(' ', 'T');
  return Date.parse(/Z$|[+-]\d{2}:\d{2}$/.test(iso) ? iso : iso + 'Z');
}

/** Reduce a value to something comparable: numbers for numerics and instants, null for missing. */
function normalize(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Temporal) return instant(value.iso);
  if (value instanceof Interval) return value.milliseconds;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'object') {
    const name = (value).constructor?.name ?? '';
    // the values of DuckDB (a date, a timestamp, a decimal) are objects that write themselves as text
    /* eslint-disable @typescript-eslint/no-base-to-string */
    if (name === 'DuckDBDateValue' || name === 'DuckDBTimestampValue') return instant(String(value));
    if (name === 'DuckDBDecimalValue') return Number(String(value));
    /* eslint-enable @typescript-eslint/no-base-to-string */
    if (name === 'DuckDBIntervalValue') { // months have no fixed length, so an interval of months is not a length of time
      const { months, days, micros } = value as { months: number; days: number; micros: bigint };
      if (months !== 0) throw new Error(`An interval of months (${months}) is not a length of time`);
      return days * 86_400_000 + Number(micros) / 1000;
    }
  }
  return value;
}

/** The Databricks SQL we write is the SQL Python sends to Spark (the `.sql` of the spec in `data-finder-specs-sql-spark`), to the character. */
function expectSparkSql(result: FinderResult | ViewResult | ViewDefinition, expected: Expectation): void {
  if (expected.sparkSql === undefined) return;
  const sql = result.toSql('databricks').trim();
  if (sql !== expected.sparkSql.trim()) throw new Error(`Expected Spark SQL: ${expected.sparkSql}\nActual SQL:         ${sql}`);
}

/** The SQL we write for PostgreSQL, the default of `toSql()`, is the SQL Python sends to it, to the character. Nothing is run on a PostgreSQL. */
function expectPostgresSql(result: FinderResult | ViewResult | ViewDefinition, expected: Expectation): void {
  if (expected.postgresSql === undefined) return;
  const sql = result.toSql('postgres').trim();
  if (sql !== expected.postgresSql.trim()) throw new Error(`Expected PostgreSQL SQL: ${expected.postgresSql}\nActual SQL:         ${sql}`);
}

/**
 * A spec of an error: the query is refused, as a TypeError where Python's is a TypeError (`kind` is `type`) and as another error where it is a ValueError, with
 * With the message of the spec, to the character. It is refused as it is built or as its SQL is written, as nothing is run.
 */
export function runError(build: () => FinderResult | ViewResult | ViewDefinition, expected: Expectation, dialect: 'duckdb' | 'databricks' = 'duckdb'): void {
  const { kind, message } = expected.error!;
  let thrown: unknown;
  try {
    build().toSql(dialect);
  } catch (error) {
    thrown = error;
  }
  expect(thrown, 'the query is refused').toBeDefined();
  if (kind === 'type') expect(thrown).toBeInstanceOf(TypeError);
  else expect(thrown).not.toBeInstanceOf(TypeError);
  expect((thrown as Error).message).toBe(message);
}

/** Equivalent of TestExpectation.run: SQL fragments, then column names, then values. */
export async function runExpectation(
  result: FinderResult | ViewResult | ViewDefinition,
  runner: ColumnReporter,
  expected: Expectation,
  backend: Backend = 'duckdb',
): Promise<void> {
  // a view is created by the runner and read back in the order of the spec: its SQL is each statement that creates it, one to a line
  if (result instanceof ViewDefinition) result = result.result(expected.comments === true).orderBy(...(expected.orderBy ?? []));
  if (backend === 'duckdb' && expected.skipDuckdb !== undefined) {
    expectPostgresSql(result, expected);
    return;
  }
  if (backend === 'duckdb') {
    expectSparkSql(result, expected);   // needs no Spark, so the specs that the Spark run skips are checked too
    expectPostgresSql(result, expected);   // and the SQL of PostgreSQL, which needs no database
    // the SQL the spec expects is the SQL sent to DuckDB: the whole of it, and the fragments it holds and does not hold
    const sql = result.toSql('duckdb').trim();
    if (expected.sql !== undefined && sql !== expected.sql.trim()) throw new Error(`Expected SQL: ${expected.sql}\nActual SQL:   ${sql}`);
    if (expected.sqlContains !== undefined) expect(sql).toContain(expected.sqlContains);
    if (expected.unexpectedSql !== undefined) expect(sql).not.toContain(expected.unexpectedSql);
  }

  if (backend === 'spark') expectSparkSql(result, expected);

  const rows = await result.toRows();
  expect(runner.lastColumns).toEqual(expected.columns);
  expectRows(rows, expected.rows, expected.approximate === true);
}

/** Rows are the expected ones: values compared as numbers and instants, and two floats equal when they agree to a relative tolerance. */
export function expectRows(rows: unknown[][], expectedRows: unknown[][], approximate: boolean): void {
  // a GraphQL server returns dates and timestamps as text, so an expected instant is compared with the text read as one
  // the last digits of a sin, tan or log depend on the platform's math library, and those of an aggregate on the order its
  // rows were added in, so two floats are equal when they agree to a relative 1e-12 (1e-9 where the spec says approximate)
  const tolerance = approximate ? 1e-9 : 1e-12;
  const wanted = expectedRows.map(r => r.map(normalize));
  const actual = rows.map((r, i) => r.map((v, j) => {
    const value = normalize(expectedRows[i]?.[j] instanceof Temporal && typeof v === 'string' ? ts(v) : v);
    const want = wanted[i]?.[j];
    const close = typeof value === 'number' && typeof want === 'number' && Number.isFinite(value) && Number.isFinite(want)
      && Math.abs(value - want) <= tolerance * Math.max(Math.abs(want), 1e-300);
    return close ? want : value;
  }));
  expect(actual).toEqual(wanted);
}

/**
 * A TPC-BiH case run as the report's SQL (Python's BenchmarkCase.run_sql): the statements, the result columns that are compared
 * (by name, or by position for a column the SQL does not name), and the rows expected.
 */
export interface TpchBihSqlCase {
  id: string;
  statements: string[];
  select: (string | number)[];
  /** The SQL has an ORDER BY, so the rows are compared in order; otherwise they are sorted. */
  ordered: boolean;
  /** The compared columns are DISTINCT: the SQL repeats a row for versions the finder collapses. */
  distinct: boolean;
  approximate: boolean;
  rows: unknown[][];
}

function compareValues(a: unknown, b: unknown): number {
  if (a === null || b === null) return a === null ? (b === null ? 0 : 1) : -1;   // missing last
  const x = a as number | string, y = b as number | string;
  return x < y ? -1 : x > y ? 1 : 0;
}

/** The compared columns of a result, de-duplicated if `distinct` and sorted unless `ordered` (BenchmarkCase.project). */
export function projectRows(sqlCase: TpchBihSqlCase, names: string[], rows: unknown[][]): unknown[][] {
  const lowered = names.map(n => n.toLowerCase());
  const positions = sqlCase.select.map(c => (typeof c === 'number' ? c : lowered.indexOf(c.toLowerCase())));
  let out = rows.map(row => positions.map(i => normalize(row[i])));
  if (sqlCase.distinct) {
    const seen = new Set<string>();
    out = out.filter(row => { const key = JSON.stringify(row); if (seen.has(key)) return false; seen.add(key); return true; });
  }
  if (!sqlCase.ordered) {
    out.sort((a, b) => { for (let i = 0; i < a.length; i++) { const c = compareValues(a[i], b[i]); if (c !== 0) return c; } return 0; });
  }
  return out;
}

/** One generated expectation: the query is built from a finder so that cases can share one. */
export interface SpecCase<F> {
  name: string;
  query: (finder: F) => FinderResult | ViewResult | ViewDefinition;
  expected: Expectation;
}

/** A deterministic shuffle (mulberry32 seeded Fisher-Yates), so a failing order can be reproduced. */
export function shuffled<T>(items: readonly T[], seed: number): T[] {
  let state = seed >>> 0;
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
