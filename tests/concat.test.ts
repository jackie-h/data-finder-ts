/** Joining text. Mirrors TestConcat and the Python companies and orgchart specs. */
import { describe, it, expect } from 'vitest';
import { toSql } from '../src/datafinder/sql-generator';
import { IntegerAttribute, StringAttribute } from '../src/datafinder/typed-attributes';
import { ConcatOperation, Column, NoOperation, Table, concat } from '../src/model/relational';

const a = new StringAttribute('A', 'a', 'VARCHAR', new Table('t', []));
const b = new StringAttribute('B', 'b', 'VARCHAR', new Table('t', []));
const table = new Table('t', [new Column('a', 'VARCHAR', new Table('t', [])), new Column('b', 'VARCHAR', new Table('t', []))]);
const select = (...columns: Parameters<typeof toSql>[2]) => toSql(null, null, columns, table, new NoOperation());

describe('the SQL', () => {
  it('two columns', () => {
    expect(select(a.concat(b))).toBe('SELECT t0.a || t0.b AS "Expression" FROM t AS t0');
  });

  it('a string on either side, and a chain is flat', () => {
    expect(select(a.concat(' ', b), concat('>', a), a.concat('!'))).toBe(
      `SELECT t0.a || ' ' || t0.b AS "Expression",'>' || t0.a AS "Expression",t0.a || '!' AS "Expression" FROM t AS t0`);
  });

  it('concatenations join into one', () => {
    expect(select(a.concat('-').concat(b.concat('-')))).toBe(`SELECT t0.a || '-' || t0.b || '-' AS "Expression" FROM t AS t0`);
    expect(select(concat(a.concat('-'), b.concat('-')))).toBe(`SELECT t0.a || '-' || t0.b || '-' AS "Expression" FROM t AS t0`);
  });

  it('functions that give text are parts', () => {
    expect(select(a.toUpperCase().concat(b), concat('x', b.toLowerCase()))).toBe(
      `SELECT UPPER(t0.a) || t0.b AS "Expression",'x' || LOWER(t0.b) AS "Expression" FROM t AS t0`);
  });

  it('escapes a quote in a string part', () => {
    expect(select(a.concat("it's"))).toBe(`SELECT t0.a || 'it''s' AS "Expression" FROM t AS t0`);
  });

  it('a number is not text', () => {
    expect(() => a.concat(1 as never)).toThrow(/Text is joined with text/);
    expect(() => concat(1 as never)).toThrow(TypeError);
  });

  it('a column of numbers still adds', () => {
    const n = new IntegerAttribute('N', 'n', 'INT', new Table('t', []));
    expect(select(n.plus(1))).toBe('SELECT t0.n + 1 AS "Expression" FROM t AS t0');
  });

  it('is a ConcatOperation that can be named, sorted and compared', () => {
    const joined = a.concat('/', b);
    expect(joined).toBeInstanceOf(ConcatOperation);
    expect(select(joined.alias('Both'))).toContain('AS "Both"');
    expect(toSql(null, null, [a], table, new NoOperation(), [joined.descending()])).toContain("ORDER BY t0.a || '/' || t0.b DESC");
    expect(toSql(null, null, [a], table, joined.eq('x/y')).split(' WHERE ')[1]).toBe("t0.a || '/' || t0.b = 'x/y'");
  });
});
