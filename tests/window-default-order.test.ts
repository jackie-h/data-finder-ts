/** rank, qcut, shift, first and last order the rows by the column itself when no order is given. */
import { describe, it, expect } from 'vitest';
import { convertInputsAndSelect } from '../src/datafinder/runner';
import { IntegerAttribute } from '../src/datafinder/typed-attributes';
import { Column, Table } from '../src/model/relational';

const table = new Table('t', [new Column('id', 'INTEGER', new Table('t', []))]);
const id = new IntegerAttribute('Id', 'id', 'INTEGER', table);
const sql = (column: Parameters<typeof convertInputsAndSelect>[2][number]) => convertInputsAndSelect(null, null, [column], table).toSql();

describe('a window with no order', () => {
  it('orders by the column, smallest first', () => {
    expect(sql(id.rank())).toContain('OVER (ORDER BY t0.id ASC');
    expect(sql(id.qcut(2))).toContain('OVER (ORDER BY t0.id ASC');
    expect(sql(id.shift(1))).toContain('OVER (ORDER BY t0.id ASC');
    expect(sql(id.first())).toContain('OVER (ORDER BY t0.id ASC');
    expect(sql(id.last())).toContain('OVER (ORDER BY t0.id ASC');
  });

  it('ranks from the largest with ascending: false', () => {
    expect(sql(id.rank({ ascending: false }))).toContain('OVER (ORDER BY t0.id DESC');
  });

  it('refuses ascending: false with an order, which has its own directions', () => {
    expect(() => id.rank({ ascending: false, orderBy: id.ascending() })).toThrow(/ascending: false cannot be combined/);
  });

  it('keeps its order when over() gives none', () => {
    expect(sql(id.rank({ orderBy: id.descending() }).over([]))).toContain('OVER (ORDER BY t0.id DESC');
  });
});
