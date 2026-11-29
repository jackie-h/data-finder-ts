/** HAVING, comparisons on aggregates, and string tests on expressions. Mirrors TestHaving. */
import { describe, it, expect } from 'vitest';
import { countAll } from '../src/datafinder';
import { FinderResult } from '../src/datafinder/runner';
import { IntegerAttribute, StringAttribute } from '../src/datafinder/typed-attributes';
import { Column, NoOperation, Table } from '../src/model/relational';

const table = new Table('t', [new Column('a', 'INT', new Table('t', [])), new Column('s', 'VARCHAR', new Table('t', []))]);
const a = new IntegerAttribute('A', 'a', 'INT', new Table('t', []));
const s = new StringAttribute('S', 's', 'VARCHAR', new Table('t', []));

describe('having', () => {
  it('having a count', () => {
    const sql = new FinderResult(null, null, [s, countAll()], table, new NoOperation()).groupBy(s).having(countAll().gt(1)).toSql();
    expect(sql).toBe('SELECT t0.s AS "S",COUNT(*) AS "Count" FROM t AS t0 GROUP BY t0.s HAVING COUNT(*) > 1');
  });

  it('conditions are anded and calls accumulate', () => {
    const result = new FinderResult(null, null, [s, a.sum()], table, new NoOperation()).groupBy(s);
    const sql = result.having(a.sum().gt(3), s.ne('x')).having(a.max().lt(9)).toSql();
    expect(sql.endsWith("HAVING SUM(t0.a) > 3 AND (t0.s <> 'x' OR t0.s IS NULL) AND MAX(t0.a) < 9")).toBe(true);
  });

  it('string tests on a joined text', () => {
    const sql = new FinderResult(null, null, [s, s.join(',')], table, new NoOperation()).groupBy(s).having(s.join(',').contains('x_')).toSql();
    expect(sql.endsWith("HAVING STRING_AGG(t0.s, ',') LIKE '%x!_%' ESCAPE '!'")).toBe(true);
  });

  it('a string test on a function result', () => {
    const sql = new FinderResult(null, null, [s], table, s.toUpperCase().startsWith('AC')).toSql();
    expect(sql.endsWith("WHERE UPPER(t0.s) LIKE 'AC%'")).toBe(true);
  });

  it('endsWith on an expression', () => {
    const sql = new FinderResult(null, null, [s], table, s.toUpperCase().endsWith('50%')).toSql();
    expect(sql.endsWith("WHERE UPPER(t0.s) LIKE '%50!%' ESCAPE '!'")).toBe(true);
  });
});
