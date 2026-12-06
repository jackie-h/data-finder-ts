/** The ddof of a standard deviation or a variance is zero or one: the error thrown. Their SQL is in the specs (orgchart, trade_group_by). */
import { describe, it, expect } from 'vitest';
import { IntegerAttribute } from '../src/datafinder/typed-attributes';
import { Table } from '../src/model/relational';

describe('more aggregates', () => {
  const a = new IntegerAttribute('A', 'a', 'INT', new Table('t', []));

  it('ddof is zero or one', () => {
    expect(() => a.std(2)).toThrow(RangeError);
    expect(() => a.var(2)).toThrow(RangeError);
  });
});
