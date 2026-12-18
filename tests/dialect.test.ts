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
import { DateAttribute, DateTimeAttribute, DoubleAttribute, StringAttribute } from '../src/datafinder/typed-attributes';
import { Column, DatePart, NoOperation, SortOperation, Table } from '../src/model/relational';

const name = new StringAttribute('Name', 'name', 'VARCHAR', new Table('t', []));
const price = new DoubleAttribute('Price', 'price', 'DOUBLE', new Table('t', []));
const day = new DateAttribute('Day', 'day', 'DATE', new Table('t', []));
const table = new Table('t', [new Column('name', 'VARCHAR', new Table('t', [])), new Column('price', 'DOUBLE', new Table('t', [])), new Column('day', 'DATE', new Table('t', []))]);
const sql = (dialect: 'postgres' | 'duckdb' | 'databricks', column: Parameters<typeof toSql>[2][number], orderBy: Parameters<typeof toSql>[5] = []) =>
  toSql(null, null, [column], table, new NoOperation(), orderBy, [], undefined, null, false, undefined, undefined, dialect);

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

describe('a backslash in a LIKE pattern', () => {
  it('names the escape so the backslash is not LIKE\'s own', () => {
    for (const dialect of DIALECTS) {
      const sqlText = toSql(null, null, [name], table, name.contains('a\\b'), [], [], undefined, null, false, undefined, undefined, dialect);
      expect(sqlText, dialect).toContain("ESCAPE '!'");
    }
  });
});

describe('null order', () => {
  it('is spelled out on every sort, whatever the database, so a sort is the same everywhere', () => {
    // a missing value is the smallest value: first when ascending and last when descending
    // PostgreSQL has a missing value last when ascending and first when descending, as the sort is written there with nothing for the default
    expect(sql('postgres', name, [name.ascending()])).toMatch(/ORDER BY "t0"\."name" ASC NULLS FIRST$/);
    expect(sql('postgres', name, [name.descending()])).toMatch(/ORDER BY "t0"\."name" DESC NULLS LAST$/);
    for (const dialect of ['duckdb', 'databricks'] as const) {
      // Spark has a missing value first when ascending and last when descending, as it is here, so sqlglot leaves those out for it
      expect(sql(dialect, name, [name.ascending()]), dialect).toMatch(dialect === 'databricks' ? /ORDER BY t0\.name ASC$/ : /ORDER BY t0\.name ASC NULLS FIRST$/);
      // DuckDB puts a missing value last, so sqlglot leaves the NULLS LAST of a descending sort out
      expect(sql(dialect, name, [name.descending()]), dialect).toMatch(/ORDER BY t0\.name DESC$/);
    }
  });

  it('nulls says otherwise', () => {
    expect(sql('databricks', name, [name.ascending({ nulls: 'last' })])).toMatch(/ORDER BY t0\.name ASC NULLS LAST$/);
    expect(sql('databricks', name, [name.descending({ nulls: 'first' })])).toMatch(/ORDER BY t0\.name DESC NULLS FIRST$/);
    // the default of PostgreSQL is written as nothing
    expect(sql('postgres', name, [name.ascending({ nulls: 'last' })])).toMatch(/ORDER BY "t0"\."name" ASC$/);
    expect(sql('postgres', name, [name.descending({ nulls: 'first' })])).toMatch(/ORDER BY "t0"\."name" DESC$/);
    expect(() => name.ascending({ nulls: 'middle' as never })).toThrow("nulls is 'first' or 'last'");
  });

  it('applies inside a window and a string aggregate too', () => {
    const windowed = price.rank({ orderBy: price.descending() });
    expect(sql('databricks', windowed)).toContain('ORDER BY t0.price DESC)');
    // Spark 3.5 has no LISTAGG: the values are collected, sorted with a comparator that says where a missing key goes, and joined
    const joined = sql('databricks', name.join(',', [name.ascending({ nulls: 'last' })]));
    expect(joined).toContain('ARRAY_JOIN(TRANSFORM(ARRAY_SORT(COLLECT_LIST(');
    expect(joined).toContain('WHEN l.k0 IS NULL THEN 1 WHEN r.k0 IS NULL THEN -1');
  });
});

describe('what differs', () => {
  it('a selected double is written as it is, and double() keeps a whole number a double', () => {
    for (const dialect of ['postgres', 'duckdb', 'databricks'] as const) {
      expect(sql(dialect, constant(1.5)), dialect).toContain('SELECT 1.5 AS');
      expect(sql(dialect, double(5)), dialect).toContain('SELECT 5.0 AS');
      expect(sql(dialect, constant(5)), dialect).toContain('SELECT 5 AS');
    }
  });

  it('the values of a percentile are ordered as Postgres has them in Databricks, where a missing value is the smallest', () => {
    expect(sql('postgres', price.percentile(0.5))).toContain('WITHIN GROUP (ORDER BY CAST("t0"."price" AS DOUBLE PRECISION) ASC)');
    expect(sql('databricks', price.percentile(0.5))).toContain('WITHIN GROUP (ORDER BY CAST(t0.price AS DOUBLE) ASC NULLS LAST)');
    expect(sql('databricks', price.percentile(0.25, { ascending: false }))).toContain('(ORDER BY CAST(t0.price AS DOUBLE) DESC NULLS FIRST)');
    expect(sql('databricks', price.percentile(0.5, { continuous: false }))).toContain('PERCENTILE_DISC(0.5) WITHIN GROUP (ORDER BY t0.price ASC NULLS LAST)');
  });

  it('a date moved by days, months or years is a date in every dialect, and a timestamp stays one', () => {
    expect(sql('postgres', day.addDays(5))).toContain(`CAST("t0"."day" + INTERVAL '5 DAY' AS DATE)`);
    expect(sql('postgres', day.subtractMonths(1))).toContain(`CAST("t0"."day" - INTERVAL '1 MONTH' AS DATE)`);
    for (const dialect of ['duckdb', 'databricks'] as const) {
      expect(sql(dialect, day.addDays(5))).toContain("CAST(t0.day + INTERVAL '5' DAY AS DATE)");
      expect(sql(dialect, day.subtractMonths(1))).toContain("CAST(t0.day - INTERVAL '1' MONTH AS DATE)");
    }
    const moment = new DateTimeAttribute('Moment', 'moment', 'TIMESTAMP', new Table('t', []));
    expect(sql('databricks', moment.addHours(2))).toContain("t0.moment + INTERVAL '2' HOUR");
    expect(sql('databricks', moment.addHours(2))).not.toContain('CAST');
  });

  it('string aggregate', () => {
    expect(sql('postgres', name.join(', ', [name.ascending()]))).toContain(`STRING_AGG("t0"."name", ', ' ORDER BY "t0"."name" ASC NULLS FIRST)`);
    expect(sql('duckdb', name.join(', ', [name.ascending()]))).toContain("LISTAGG(t0.name, ', ' ORDER BY t0.name ASC NULLS FIRST)");
    expect(sql('databricks', name.join(', ', [name.ascending()]))).toContain("COLLECT_LIST(CASE WHEN NOT t0.name IS NULL THEN STRUCT(t0.name AS v, t0.name AS k0) END)");
    expect(sql('databricks', name.join(', '))).toContain("ARRAY_JOIN(COLLECT_LIST(t0.name), ', ')");
    expect(sql('databricks', name.join('|'))).toContain("ARRAY_JOIN(COLLECT_LIST(t0.name), '|')");
    expect(sql('databricks', name.join('|'))).not.toContain('LISTAGG');
  });

  it('day of the week is the ISO day, Monday is 1 and Sunday is 7, everywhere', () => {
    expect(sql('postgres', day.dayOfWeek())).toContain('EXTRACT(ISODOW FROM "t0"."day")');
    expect(sql('duckdb', day.dayOfWeek())).toContain('EXTRACT(ISODOW FROM t0.day)');
    expect(sql('databricks', day.dayOfWeek())).toContain('EXTRACT(DOW_ISO FROM t0.day)');
  });

  it('other parts of a date are extracted the same way', () => {
    for (const dialect of DIALECTS) expect(sql(dialect, day.year())).toContain(dialect === 'postgres' ? 'EXTRACT(YEAR FROM "t0"."day")' : 'EXTRACT(YEAR FROM t0.day)');
  });

  it('date difference', () => {
    const days = day.diffDays(new Date('2024-01-01'));
    // a date minus a date is a number of days in Postgres and DuckDB and an interval in Spark, but the difference of two timestamps is an interval
    // in all of them, so the days are the DAY of that interval
    const interval = (type: string, column: string) => `EXTRACT(DAY FROM (CAST(CAST('2024-01-01 00:00:00' AS DATE) AS ${type}) - CAST(CAST(${column} AS DATE) AS ${type})))`;
    for (const dialect of DIALECTS) {
      // Spark's TIMESTAMP has the time zone of the session: a datetime is a TIMESTAMP_NTZ there
      expect(sql(dialect, days)).toContain(interval(dialect === 'databricks' ? 'TIMESTAMP_NTZ' : 'TIMESTAMP', dialect === 'postgres' ? '"t0"."day"' : 't0.day'));
      expect(sql(dialect, days)).not.toContain('DATEDIFF');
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
