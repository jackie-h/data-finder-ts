/** firstDayOfWeek / Month / Quarter / Year truncate a date to the start of its period. Mirrors the Python positions specs. */
import { describe, it, expect } from 'vitest';
import { toSql } from '../src/datafinder/sql-generator';
import { DateAttribute, DateTimeAttribute } from '../src/datafinder/typed-attributes';
import { Column, DateOnly, DateTruncOperation, NoOperation, Table } from '../src/model/relational';

const date = new DateAttribute('Day', 'day', 'DATE', new Table('t', []));
const at = new DateTimeAttribute('At', 'at', 'TIMESTAMP', new Table('t', []));
const table = new Table('t', [new Column('day', 'DATE', new Table('t', [])), new Column('at', 'TIMESTAMP', new Table('t', []))]);
const select = (...columns: Parameters<typeof toSql>[2]) => toSql(null, null, columns, table, new NoOperation());

describe('the SQL', () => {
  it('truncates a date', () => {
    expect(select(date.firstDayOfWeek(), date.firstDayOfMonth(), date.firstDayOfQuarter(), date.firstDayOfYear())).toBe(
      `SELECT CAST(DATE_TRUNC('week', t0.day) AS DATE) AS "First Day Of Week Day",` +
      `CAST(DATE_TRUNC('month', t0.day) AS DATE) AS "First Day Of Month Day",` +
      `CAST(DATE_TRUNC('quarter', t0.day) AS DATE) AS "First Day Of Quarter Day",` +
      `CAST(DATE_TRUNC('year', t0.day) AS DATE) AS "First Day Of Year Day" FROM t AS t0`);
  });

  it('truncates a timestamp to a date', () => {
    expect(select(at.firstDayOfMonth())).toBe(`SELECT CAST(DATE_TRUNC('month', t0.at) AS DATE) AS "First Day Of Month At" FROM t AS t0`);
  });

  it('is a DateTruncOperation that can be named, sorted and compared', () => {
    expect(date.firstDayOfYear()).toBeInstanceOf(DateTruncOperation);
    expect(select(date.firstDayOfYear().alias('Start'))).toContain('AS "Start"');
    expect(toSql(null, null, [date], table, new NoOperation(), [date.firstDayOfMonth().descending()]))
      .toContain(`ORDER BY CAST(DATE_TRUNC('month', t0.day) AS DATE) DESC`);
  });

  it('is compared with a date', () => {
    const sql = toSql(null, null, [date], table, date.firstDayOfMonth().eq(new DateOnly('2024-07-01')));
    expect(sql.split(' WHERE ')[1]).toBe(`CAST(DATE_TRUNC('month', t0.day) AS DATE) = '2024-07-01'`);
  });
});
