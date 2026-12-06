/**
 * A window with no order is ordered by the column itself; the specs say how (`rank_with_no_order_ranks_by_the_column_...`, `shift_..._fill_value`).
 * What a spec cannot say is the error thrown for a direction that has no order to apply to.
 */
import { describe, it, expect } from 'vitest';
import { IntegerAttribute } from '../src/datafinder/typed-attributes';
import { Column, Table } from '../src/model/relational';

const table = new Table('t', [new Column('id', 'INTEGER', new Table('t', []))]);
const id = new IntegerAttribute('Id', 'id', 'INTEGER', table);

describe('a window with no order', () => {
  it('refuses ascending: false with an order, which has its own directions', () => {
    expect(() => id.rank({ ascending: false, orderBy: id.ascending() })).toThrow(/ascending: false cannot be combined/);
  });
});
