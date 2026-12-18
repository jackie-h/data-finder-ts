/**
 * A processing date input keeps the precision it was given: a date (a DateOnly or a
 * YYYY-MM-DD string) renders as a date literal, a timestamp as a timestamp literal.
 */
import { describe, it, expect } from 'vitest';
import { FinderResult, convertInputsAndSelect } from '../src/datafinder/runner';
import { toSql } from '../src/datafinder/sql-generator';
import { DateTimeAttribute, IntegerAttribute } from '../src/datafinder/typed-attributes';
import { DateOnly, NoOperation, Table } from '../src/model/relational';

const id = new IntegerAttribute('Id', 'id', 'INT', new Table('trades', []));

// a date, a datetime at midnight and a datetime column compared with a date are specced (a_date_as_the_processing_time, a_datetime_at_midnight_as_the_processing_time ...)
describe('processing date rendering', () => {
  it('keeps a date string a DateOnly and a datetime string a plain Date', () => {
    const private_ = (r: FinderResult) => r.query().asOf?.processingDatetime;
    expect(private_(convertInputsAndSelect(null, '2024-06-01', [], new Table('t', []), new NoOperation()))).toBeInstanceOf(DateOnly);
    expect(private_(convertInputsAndSelect(null, '2024-06-01 00:00:00', [], new Table('t', []), new NoOperation()))).not.toBeInstanceOf(DateOnly);
  });

});

describe('DateTimeAttribute compared with a date', () => {
  const attr = new DateTimeAttribute('Start', 'in_z', 'TIMESTAMP', new Table('trades', []));
  const where = (op: ReturnType<typeof attr.eq>) => toSql(null, null, [id], new Table('trades', []), op).split(' WHERE ')[1];

  it('renders a date string as a date literal', () => {
    expect(where(attr.gt('2017-06-11'))).toBe("\"t0\".\"in_z\" > '2017-06-11'");
    expect(where(attr.eq('2017-06-11'))).toBe("\"t0\".\"in_z\" = '2017-06-11'");
  });

});
