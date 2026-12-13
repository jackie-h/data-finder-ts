import { describe, it, expect } from 'vitest';
import { Table } from '../src/model/relational';
import { DoubleAttribute, IntegerAttribute } from '../src/datafinder/typed-attributes';

const table = new Table('prices', []);
const price = new DoubleAttribute('Price', 'price', 'DOUBLE', table);
const quantity = new IntegerAttribute('Quantity', 'quantity', 'INT', table);

describe('percentile and quantile', () => {
  it('a quantile method the compiler refuses (the error at run time is specced in company_error)', () => {
    // @ts-expect-error the other methods cannot be written in SQL
    void (() => price.quantile(0.5, { method: 'nearest' }));
  });

  it('a discrete percentile keeps the type of the column, a continuous one is a double', () => {
    expect(quantity.percentile(0.5, { continuous: false }).numberKind()).toBe('integer');
    expect(quantity.percentile(0.5).numberKind()).toBe('double');
  });
});
