/** HAVING, comparisons on aggregates, and string tests on expressions. Mirrors TestHaving. */
import { describe, it, expect } from 'vitest';
import { FinderResult } from '../src/datafinder/runner';
import { IntegerAttribute, StringAttribute } from '../src/datafinder/typed-attributes';
import { Column, NoOperation, Table } from '../src/model/relational';

const table = new Table('t', [new Column('a', 'INT', new Table('t', [])), new Column('s', 'VARCHAR', new Table('t', []))]);
const a = new IntegerAttribute('A', 'a', 'INT', new Table('t', []));
const s = new StringAttribute('S', 's', 'VARCHAR', new Table('t', []));

describe('having', () => {
  it('conditions are anded and calls accumulate', () => {
    const result = new FinderResult(null, null, [s, a.sum()], table, new NoOperation()).groupBy(s);
    const sql = result.having(a.sum().gt(3), s.ne('x')).having(a.max().lt(9)).toSql();
    expect(sql.endsWith("HAVING SUM(t0.a) > 3 AND (t0.s <> 'x' OR t0.s IS NULL) AND MAX(t0.a) < 9")).toBe(true);
  });
});
