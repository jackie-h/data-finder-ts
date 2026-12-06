/**
 * The database type of what a result column holds, which a step over the result compares it as (data-finder 0.1.24): a relative rank is a
 * double, and the first day of a period is a date, whatever the type of what it was taken from.
 */
import { describe, it, expect } from 'vitest';
import { columnType } from '../src/datafinder/sql-query-builder';
import { DateTimeAttribute, DoubleAttribute } from '../src/datafinder/typed-attributes';
import { Table } from '../src/model/relational';

const table = new Table('t', []);
const price = new DoubleAttribute('Price', 'price', 'DOUBLE', table);
const moment = new DateTimeAttribute('Moment', 'moment', 'TIMESTAMP', table);

describe('the type of a result column', () => {
  it('a relative rank is a double, and any other rank is a whole number', () => {
    expect(columnType(price.rank({ pct: true, orderBy: price.ascending() }))).toBe('DOUBLE');
    expect(columnType(price.rank({ pct: true, method: 'max', orderBy: price.ascending() }))).toBe('DOUBLE');
    expect(columnType(price.rank({ orderBy: price.ascending() }))).toBe('BIGINT');
  });

  it('the first day of a period is a date, of a timestamp too', () => {
    expect(columnType(moment.firstDayOfMonth())).toBe('DATE');
    expect(columnType(moment.firstDayOfYear())).toBe('DATE');
  });
});
