/** countDistinct counts the different non-NULL values. Mirrors TestCountDistinct and the Python companies specs. */
import { describe, it, expect } from 'vitest';
import { toSql } from '../src/datafinder/sql-generator';
import { StringAttribute } from '../src/datafinder/typed-attributes';
import { Column, NoOperation, Table } from '../src/model/relational';

describe('the SQL', () => {
  const a = new StringAttribute('A', 'a', 'VARCHAR', new Table('t', []));
  const b = new StringAttribute('B', 'b', 'VARCHAR', new Table('t', []));
  const table = new Table('t', [new Column('a', 'VARCHAR', new Table('t', [])), new Column('b', 'VARCHAR', new Table('t', []))]);

  it('counts distinct', () => {
    expect(toSql(null, null, [a.countDistinct()], table, new NoOperation()))
      .toBe('SELECT COUNT(DISTINCT t0.a) AS "A Count Distinct" FROM t AS t0');
  });

  it('with groupBy', () => {
    const sql = toSql(null, null, [b, a.countDistinct()], table, new NoOperation(), [], [b]);
    expect(sql).toContain('COUNT(DISTINCT t0.a)');
    expect(sql.endsWith('GROUP BY t0.b')).toBe(true);
  });
});
