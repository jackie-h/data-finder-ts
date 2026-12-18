/** Comparing a boolean column with another column, and a date column's difference from a datetime. */
import { describe, it, expect } from 'vitest';
import {
  BooleanAttribute, DateAttribute, DateTimeAttribute, DecimalAttribute, DoubleAttribute, IntegerAttribute, StringAttribute,
} from '../src/datafinder/typed-attributes';
import { toSql } from '../src/datafinder/sql-generator';
import { Column, NoOperation, RelationalOperationElement, Table } from '../src/model/relational';

const table = () => new Table('t', [new Column('I', 'INT')]);
const sql = (select: RelationalOperationElement, condition: RelationalOperationElement) => toSql(null, null, [select as never], table(), condition);

type Kind = { left: any; right: any; value: unknown };
const kinds: Record<string, Kind> = {
  int: { left: new IntegerAttribute('I', 'I', 'INT', new Table('t', [])), right: new IntegerAttribute('J', 'J', 'INT', new Table('t', [])), value: 5 },
  double: { left: new DoubleAttribute('D', 'D', 'DOUBLE', new Table('t', [])), right: new DoubleAttribute('E', 'E', 'DOUBLE', new Table('t', [])), value: 1.5 },
  decimal: { left: new DecimalAttribute('N', 'N', 'DECIMAL', new Table('t', [])), right: new DecimalAttribute('M', 'M', 'DECIMAL', new Table('t', [])), value: 2.5 },
  string: { left: new StringAttribute('S', 'S', 'VARCHAR', new Table('t', [])), right: new StringAttribute('T', 'T', 'VARCHAR', new Table('t', [])), value: 'x' },
  date: { left: new DateAttribute('A', 'A', 'DATE', new Table('t', [])), right: new DateAttribute('B', 'B', 'DATE', new Table('t', [])), value: new Date('2024-01-02') },
  datetime: { left: new DateTimeAttribute('U', 'U', 'TIMESTAMP', new Table('t', [])), right: new DateTimeAttribute('V', 'V', 'TIMESTAMP', new Table('t', [])), value: new Date('2024-01-02T03:04:05Z') },
  boolean: { left: new BooleanAttribute('P', 'P', 'BOOLEAN', new Table('t', [])), right: new BooleanAttribute('Q', 'Q', 'BOOLEAN', new Table('t', [])), value: true },
};

describe('comparing an attribute with another attribute', () => {
  // the six comparisons of two columns of each number, date, datetime and text type, and ne of a value of each type, are specced
  // (two_integer_columns_compared, equal_between_two_columns_matches_two_missing_values, a_double_column_is_not_equal_to_a_value ...): a boolean column is not
  it('boolean equality with another attribute', () => {
    const { left, right } = kinds.boolean;
    expect(sql(left, left.eq(right))).toContain(` = "t0"."${right.column().name}"`);
    expect(sql(left, left.ne(right))).toContain(` <> "t0"."${right.column().name}"`);
  });



});

// the difference of two date or datetime columns, as days, months, years, hours, minutes and seconds, is specced (the_difference_between_two_date_columns, diff_months ...)
describe('a date difference with a column', () => {
  it('a date difference with a value has the value as a date', () => {
    const { left: start } = kinds.date;
    expect(toSql(null, null, [start.diffDays(new Date('2024-06-15T00:00:00Z'))], table(), new NoOperation(), [], [], undefined, null, false, undefined, undefined, 'duckdb'))
      .toContain("EXTRACT(DAY FROM (CAST(CAST('2024-06-15 00:00:00' AS DATE) AS TIMESTAMP) - CAST(CAST(t0.A AS DATE) AS TIMESTAMP)))");
  });
});
