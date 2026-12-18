/**
 * A datetime column compared with a date string, which the library takes as a date literal (Python's types refuse a text there, so no spec says it).
 * A processing date given as a date or as a datetime keeps its precision in the SQL: specced in a_date_as_the_processing_time and the specs next to it.
 */
import { describe, it, expect } from 'vitest';
import { toSql } from '../src/datafinder/sql-generator';
import { DateTimeAttribute, IntegerAttribute } from '../src/datafinder/typed-attributes';
import { Table } from '../src/model/relational';

const id = new IntegerAttribute('Id', 'id', 'INT', new Table('trades', []));

describe('DateTimeAttribute compared with a date', () => {
  const attr = new DateTimeAttribute('Start', 'in_z', 'TIMESTAMP', new Table('trades', []));
  const where = (op: ReturnType<typeof attr.eq>) => toSql(null, null, [id], new Table('trades', []), op).split(' WHERE ')[1];

  it('renders a date string as a date literal', () => {
    expect(where(attr.gt('2017-06-11'))).toBe("\"t0\".\"in_z\" > '2017-06-11'");
    expect(where(attr.eq('2017-06-11'))).toBe("\"t0\".\"in_z\" = '2017-06-11'");
  });

});
