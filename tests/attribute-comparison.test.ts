/** Comparing an attribute with another attribute or an expression, `ne` on every type, and a date difference between two columns. */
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
  // the six comparisons of two columns of each number, date and datetime type are specced (two_integer_columns_compared and the others)
  for (const kind of ['string', 'boolean']) {
    it(`${kind} equality with another attribute`, () => {
      const { left, right } = kinds[kind];
      expect(sql(left, left.eq(right))).toContain(` = "t0"."${right.column().name}"`);
      expect(sql(left, left.ne(right))).toContain(` <> "t0"."${right.column().name}"`);
    });
  }

  for (const [kind, { left, value }] of Object.entries(kinds)) {
    it(`${kind}.ne(value) compares with a value`, () => {
      expect(sql(left, left.ne(value))).toContain(' <> ');
    });
  }



});

// the difference of two date or datetime columns, as days, months, years, hours, minutes and seconds, is specced (the_difference_between_two_date_columns, diff_months ...)
describe('a date difference with a column', () => {
  it('a date difference with a value has the value as a date', () => {
    const { left: start } = kinds.date;
    expect(toSql(null, null, [start.diffDays(new Date('2024-06-15T00:00:00Z'))], table(), new NoOperation(), [], [], undefined, null, false, undefined, undefined, 'duckdb'))
      .toContain("EXTRACT(DAY FROM (CAST(CAST('2024-06-15 00:00:00' AS DATE) AS TIMESTAMP) - CAST(CAST(t0.A AS DATE) AS TIMESTAMP)))");
  });
});
