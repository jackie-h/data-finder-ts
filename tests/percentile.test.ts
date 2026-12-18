import { describe, it } from 'vitest';
import { Table } from '../src/model/relational';
import { DoubleAttribute } from '../src/datafinder/typed-attributes';

const table = new Table('prices', []);
const price = new DoubleAttribute('Price', 'price', 'DOUBLE', table);

describe('percentile and quantile', () => {
  it('a quantile method the compiler refuses (the error at run time is specced in company_error)', () => {
    // @ts-expect-error the other methods cannot be written in SQL
    void (() => price.quantile(0.5, { method: 'nearest' }));
  });

});
