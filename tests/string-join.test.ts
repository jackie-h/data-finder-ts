/** join() joins the values of a group into one text. Mirrors TestJoin and the Python companies specs. */
import { describe, it, expect } from 'vitest';
import { toSql } from '../src/datafinder/sql-generator';
import { StringAttribute } from '../src/datafinder/typed-attributes';
import { AggregateOperator, Column, NoOperation, Table } from '../src/model/relational';
import type { Attribute } from '../src/datafinder/attribute';
import type { RelationalOperationElement } from '../src/model/relational';

const a = new StringAttribute('A', 'a', 'VARCHAR', new Table('t', []));
const b = new StringAttribute('B', 'b', 'VARCHAR', new Table('t', []));
const sql = (columns: (Attribute | RelationalOperationElement)[], groupBy: Attribute[] = []) =>
  toSql(null, null, columns, new Table('t', [new Column('a', 'VARCHAR', new Table('t', [])), new Column('b', 'VARCHAR', new Table('t', []))]), new NoOperation(), [], groupBy);

describe('the SQL', () => {
  it('separator only', () => {
    expect(sql([a.join(',')])).toBe(`SELECT STRING_AGG(t0.a, ',') AS "Join A" FROM t AS t0`);
  });

  it('no separator joins end to end', () => {
    expect(sql([a.join()])).toBe(`SELECT STRING_AGG(t0.a, '') AS "Join A" FROM t AS t0`);
  });

  it('in an order', () => {
    expect(sql([a.join(' ', [b.descending(), a.ascending()])]))
      .toBe(`SELECT STRING_AGG(t0.a, ' ' ORDER BY t0.b DESC NULLS LAST, t0.a ASC NULLS FIRST) AS "Join A" FROM t AS t0`);
  });

  it('a quote in the separator does not end it', () => {
    expect(sql([a.join("', '")])).toContain("''', '''");
  });

  it('grouped by the other columns', () => {
    expect(sql([b, a.join(',')], [b]).endsWith('GROUP BY t0.b')).toBe(true);
  });

  it('grouped implicitly by the other columns', () => {
    expect(sql([b, a.join(',')]).endsWith('GROUP BY t0.b')).toBe(true);
  });

  it('is a STRING_AGG aggregate', () => {
    expect(a.join(',').operator).toBe(AggregateOperator.STRING_AGG);
  });

  it('is named Join and the column', () => {
    expect(sql([a.join(',').alias('All')])).toContain('AS "All"');
  });
});
