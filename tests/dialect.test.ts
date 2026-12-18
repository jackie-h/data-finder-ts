/**
 * The SQL is written in Postgres by default, and for DuckDB or Databricks where they differ. Checked three ways:
 * what each dialect writes, that DuckDB runs what it is given, and (to a file, when asked) a corpus that
 * scripts/validate_dialects.py parses with sqlglot in each dialect.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DuckDBInstance, DuckDBConnection } from '@duckdb/node-api';
import { registerDuckDb } from './duckdb-runner';
import { loadSuite } from './spec-suites';
import { CompanyFinder } from './generated_examples/companies/CompanyFinder';
import { CORPUS, DIALECTS } from './dialect-corpus';
import { constant, double } from '../src/datafinder';
import { DATABRICKS, DUCKDB, POSTGRES, dialectOf, sortSuffix } from '../src/datafinder/dialect';
import { toSql } from '../src/datafinder/sql-generator';
import { intervalString } from '../src/datafinder/sql-strings';
import { StringAttribute } from '../src/datafinder/typed-attributes';
import { Column, DatePart, NoOperation, SortOperation, Table } from '../src/model/relational';

const name = new StringAttribute('Name', 'name', 'VARCHAR', new Table('t', []));
const table = new Table('t', [new Column('name', 'VARCHAR', new Table('t', [])), new Column('price', 'DOUBLE', new Table('t', [])), new Column('day', 'DATE', new Table('t', []))]);
const sql = (dialect: 'postgres' | 'duckdb' | 'databricks', column: Parameters<typeof toSql>[2][number], orderBy: Parameters<typeof toSql>[5] = []) =>
  toSql(null, null, [column], table, new NoOperation(), orderBy, [], undefined, null, false, undefined, undefined, dialect);

// a backslash in a LIKE pattern (ESCAPE '!') is specced in every dialect (the like specs of companies)
describe('the default is Postgres', () => {
  it('writes the same as asking for Postgres', () => {
    expect(toSql(null, null, [name.alias('N')], table, new NoOperation())).toBe(sql('postgres', name.alias('N')));
  });

  it('refuses a dialect it does not know', () => {
    expect(() => dialectOf('oracle' as never)).toThrow(/Unknown SQL dialect/);
  });
});

describe('quoting', () => {
  it('a name is a double-quoted identifier in Postgres and DuckDB, backticked in Databricks', () => {
    expect(sql('postgres', name.alias('My Col'))).toBe('SELECT "t0"."name" AS "My Col" FROM "t" AS "t0"');
    expect(sql('duckdb', name.alias('My Col'))).toBe('SELECT t0.name AS "My Col" FROM t AS t0');
    expect(sql('databricks', name.alias('My Col'))).toBe('SELECT t0.name AS `My Col` FROM t AS t0');
  });

  it('a quote inside a name is doubled so it cannot end it', () => {
    expect(sql('postgres', name.alias('a"b'))).toContain('AS "a""b"');
    expect(sql('databricks', name.alias('a`b'))).toContain('AS `a``b`');
  });

  it('a backslash and a quote in a string are escaped Databricks\' way (a doubled quote would be lost)', () => {
    expect(POSTGRES.stringLiteral("a\\b'c")).toBe("'a\\b''c'");
    expect(DUCKDB.stringLiteral("a\\b'c")).toBe("'a\\b''c'");
    expect(DATABRICKS.stringLiteral("a\\b'c")).toBe("'a\\\\b\\'c'");
  });
});

describe('null order', () => {
  // the NULLS FIRST / LAST of every sort in each dialect, in a window and a string aggregate, and what `nulls` says otherwise, are specced (every ordered
  // spec; companies_missing_category: an_ascending_sort_can_put_a_missing_value_last ...)
  it('nulls is first or last', () => {
    expect(() => name.ascending({ nulls: 'middle' as never })).toThrow("nulls is 'first' or 'last'");
  });
});

describe('what differs', () => {
  // a percentile's order, a date moved by days, months or years, a string aggregate, the day of the week, the parts of a date and a date difference are
  // specced in each dialect (the .sql of data-finder-specs-sql-postgres, -duckdb and -spark)
  it('a selected double is written as it is, and double() keeps a whole number a double', () => {
    for (const dialect of ['postgres', 'duckdb', 'databricks'] as const) {
      expect(sql(dialect, constant(1.5)), dialect).toContain('SELECT 1.5 AS');
      expect(sql(dialect, double(5)), dialect).toContain('SELECT 5.0 AS');
      expect(sql(dialect, constant(5)), dialect).toContain('SELECT 5 AS');
    }
  });

  it.each([DatePart.MONTH, DatePart.YEAR, DatePart.HOUR, DatePart.MINUTE, DatePart.SECOND])('Postgres differences in %s are written', unit => {
    expect(POSTGRES.dateDiff(unit, 'a', 'b')).toMatch(/EXTRACT/);
    expect(POSTGRES.dateDiff(unit, 'a', 'b')).not.toContain('AGE');
  });

  it('a difference in anything else is refused', () => {
    expect(() => POSTGRES.dateDiff(DatePart.MICROSECOND, 'a', 'b')).toThrow(/not MICROSECOND/);
    expect(() => POSTGRES.dateDiff(DatePart.ISODOW, 'a', 'b')).toThrow(/not ISODOW/);
    expect(() => POSTGRES.dateDiff(DatePart.QUARTER, 'a', 'b')).toThrow(/not QUARTER/);
  });

});

describe('DuckDB runs what it is given', () => {
  let instance: DuckDBInstance;
  let conn: DuckDBConnection;
  const f = new CompanyFinder();

  beforeAll(async () => {
    instance = await DuckDBInstance.create(':memory:');
    conn = await instance.connect();
    registerDuckDb(conn);
    await loadSuite(conn, 'companies');
  });
  afterAll(() => { conn.disconnectSync(); instance.closeSync(); });

  const run = async (text: string) => (await conn.runAndReadAll(text)).getRows();

  it('the default (Postgres) SQL for a plain query', async () => {
    const query = f.findAll([f.name(), f.id().times(2).alias('Double')], f.category().eq('Technology')).orderBy(f.id().ascending());
    expect((await run(query.toSql())).map(r => r[0])).toEqual(['Acme Corp', 'Beta Corp']);
  });

  it('a missing value is the smallest: first ascending, last descending', async () => {
    const values = '(VALUES (1), (NULL), (3)) AS v(x)';
    const ordered = async (sort: SortOperation) => (await run(`SELECT x FROM ${values} ORDER BY x` + sortSuffix(sort))).map(r => r[0]);
    expect(await ordered(f.id().ascending())).toEqual([null, 1, 3]);
    expect(await ordered(f.id().descending())).toEqual([3, 1, null]);
    expect(await ordered(f.id().ascending({ nulls: 'last' }))).toEqual([1, 3, null]);
    expect(await ordered(f.id().descending({ nulls: 'first' }))).toEqual([null, 3, 1]);
  });
});

describe('the corpus', () => {
  it('writes every query in every dialect', () => {
    for (const [label, query] of Object.entries(CORPUS)) {
      for (const dialect of DIALECTS) expect(query(dialect), `${label} in ${dialect}`).toMatch(/^SELECT /);
    }
  });

  it.runIf(process.env.DIALECT_CORPUS)('is written to a file for the sqlglot check', () => {
    const out: Record<string, Record<string, string>> = {};
    for (const dialect of DIALECTS) {
      out[dialect] = Object.fromEntries(Object.entries(CORPUS).map(([label, query]) => [label, query(dialect)]));
    }
    const path = process.env.DIALECT_CORPUS!;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(out, null, 2));
  });
});

describe('an interval is written in the units ANSI has', () => {
  it('a week is 7 days and a microsecond a millionth of a second', () => {
    expect(intervalString(2, DatePart.WEEK, DUCKDB)).toBe("INTERVAL '14' DAY");
    expect(intervalString(5, DatePart.MICROSECOND, DUCKDB)).toBe("INTERVAL '0.000005' SECOND");
    expect(intervalString(-1_500_000, DatePart.MICROSECOND, DUCKDB)).toBe("INTERVAL '-1.500000' SECOND");
    expect(intervalString(3, DatePart.HOUR, DUCKDB)).toBe("INTERVAL '3' HOUR");
  });

  it('a quarter, a day of the week and a day of the year are not a length of time', () => {
    for (const unit of [DatePart.QUARTER, DatePart.ISODOW, DatePart.DOY]) expect(() => intervalString(1, unit, DUCKDB)).toThrow(/not counted in/);
  });
});
