/** A result can be ordered by an aggregate or another expression. Mirrors TestSortByAnAggregate and the Python specs. */
import { describe, it, expect } from 'vitest';
import { FinderResult, convertInputsAndSelect } from '../src/datafinder/runner';
import { toSql } from '../src/datafinder/sql-generator';
import { IntegerAttribute, StringAttribute } from '../src/datafinder/typed-attributes';
import { Column, NoOperation, SortDirection, Table } from '../src/model/relational';

const key = new StringAttribute('Category', 'category', 'VARCHAR', new Table('t', []));
const n = new IntegerAttribute('Id', 'id', 'INT', new Table('t', []));
const table = new Table('t', [new Column('category', 'VARCHAR', new Table('t', [])), new Column('id', 'INT', new Table('t', []))]);

describe('the SQL', () => {
  it('orders by an aggregate', () => {
    const sql = toSql(null, null, [key, n.count()], table, new NoOperation(), [n.count().descending(), key.ascending()], [key]);
    expect(sql.endsWith('GROUP BY t0.category ORDER BY COUNT(t0.id) DESC NULLS LAST, t0.category ASC NULLS FIRST')).toBe(true);
  });

  it('orders by a sum', () => {
    const sql = toSql(null, null, [n.sum()], table, new NoOperation(), [n.sum().ascending()]);
    expect(sql.endsWith('ORDER BY SUM(t0.id) ASC NULLS FIRST')).toBe(true);
  });

  it('orders by a function of a column', () => {
    const sql = toSql(null, null, [key], table, new NoOperation(), [key.toUpperCase().descending()]);
    expect(sql.endsWith('ORDER BY UPPER(t0.category) DESC NULLS LAST')).toBe(true);
  });

  it('an alias sorts by the name it gives the column, as Python writes it', () => {
    const sql = toSql(null, null, [n.sum().alias('Total')], table, new NoOperation(), [n.sum().alias('Total').ascending()]);
    expect(sql.endsWith('ORDER BY "Total" ASC NULLS FIRST')).toBe(true);
  });
});

describe('on a result', () => {
  const orders = (r: FinderResult) => r.query().orderBy.map(s => s.direction);
  const result = () => convertInputsAndSelect(null, null, [], new Table('t', []));

  it('sorting by an expression again adds a sort', () => {
    expect(orders(result().orderBy(n.count().ascending()).orderBy(n.count().descending()))).toEqual([SortDirection.DESC, SortDirection.ASC]);
  });

  it('sorting by the same expression object replaces its direction', () => {
    const count = n.count();
    expect(orders(result().orderBy(count.ascending()).orderBy(count.descending()))).toEqual([SortDirection.DESC]);
  });

  it('sorting by a column still replaces its earlier direction', () => {
    expect(orders(result().orderBy(key.ascending()).orderBy(key.descending()))).toEqual([SortDirection.DESC]);
  });
});

describe('sorting by an alias', () => {
  it('takes a direction and where the missing values go', () => {
    const named = key.alias('K');
    expect(named.descending().direction).toBe(SortDirection.DESC);
    expect(named.ascending().direction).toBe(SortDirection.ASC);
    expect(named.descending({ nulls: 'first' }).nullsFirst).toBe(true);
    expect(named.ascending({ nulls: 'last' }).nullsFirst).toBe(false);
  });
});
