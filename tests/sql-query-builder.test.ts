import { describe, it, expect } from 'vitest';
import { columnType } from '../src/datafinder/sql-query-builder';
import { DoubleAttribute } from '../src/datafinder/typed-attributes';
import { Table } from '../src/model/relational';

/**
 * The database type of what a result column holds, which a step over the result compares it as (data-finder 0.1.24): a relative rank is a
 * double, whatever the type of what it was taken from (the first day of a period is a date: first_day_of_the_week_month_quarter_and_year_of_a_datetime_column).
 */
describe('column types', () => {
  const table = new Table('t', []);
  const price = new DoubleAttribute('Price', 'price', 'DOUBLE', table);
  describe('the type of a result column', () => {
    it('a relative rank is a double, and any other rank is a whole number', () => {
      expect(columnType(price.rank({ pct: true, orderBy: price.ascending() }))).toBe('DOUBLE');
      expect(columnType(price.rank({ pct: true, method: 'max', orderBy: price.ascending() }))).toBe('DOUBLE');
      expect(columnType(price.rank({ orderBy: price.ascending() }))).toBe('BIGINT');
    });

  });
});
