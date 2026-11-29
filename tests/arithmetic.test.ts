/** Arithmetic between numeric columns. Mirrors TestArithmetic and the Python finance numeric specs. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { DuckDBInstance, DuckDBConnection } from '@duckdb/node-api';
import { registerDuckDb } from './duckdb-runner';
import { loadSuite } from './spec-suites';
import './generated_examples/finance/AccountFinder';
import './generated_examples/finance/BranchFinder';
import './generated_examples/finance/ContractualPositionFinder';
import './generated_examples/finance/InstrumentFinder';
import { CompanyFinder } from './generated_examples/companies/CompanyFinder';
import { constant } from '../src/datafinder';
import { toSql } from '../src/datafinder/sql-generator';
import { DoubleAttribute, StringAttribute } from '../src/datafinder/typed-attributes';
import { ArithmeticOperation, Column, NoOperation, Table } from '../src/model/relational';

const a = new DoubleAttribute('A', 'a', 'DOUBLE', new Table('t', []));
const b = new DoubleAttribute('B', 'b', 'DOUBLE', new Table('t', []));
const select = (...columns: Parameters<typeof toSql>[2]) =>
  toSql(null, null, columns, new Table('t', [new Column('a', 'DOUBLE', new Table('t', [])), new Column('b', 'DOUBLE', new Table('t', []))]), new NoOperation());
const one = (expression: ArithmeticOperation) => select(expression).replace(/^SELECT (.*) AS "Expression" FROM t AS t0$/, '$1');

describe('the SQL', () => {
  it('operators', () => {
    expect(select(a.plus(b), a.minus(b), a.times(b), a.dividedBy(b))).toBe(
      'SELECT t0.a + t0.b AS "Expression",t0.a - t0.b AS "Expression",t0.a * t0.b AS "Expression",' +
      't0.a / t0.b AS "Expression" FROM t AS t0');
  });

  it('a number on either side', () => {
    expect(select(a.times(2), constant(2).times(a), constant(1).minus(a), constant(1.5).dividedBy(a))).toBe(
      'SELECT t0.a * 2 AS "Expression",2 * t0.a AS "Expression",1 - t0.a AS "Expression",' +
      '1.5 / t0.a AS "Expression" FROM t AS t0');
  });

  it.each([
    ['(a + b) * 2', a.plus(b).times(2), '(t0.a + t0.b) * 2'],
    ['a + b * 2', a.plus(b.times(2)), 't0.a + t0.b * 2'],
    ['a * (b + 1)', a.times(b.plus(1)), 't0.a * (t0.b + 1)'],
    ['a - (b - 1)', a.minus(b.minus(1)), 't0.a - (t0.b - 1)'],
    ['(a - b) - 1', a.minus(b).minus(1), 't0.a - t0.b - 1'],
    ['a / (b * 2)', a.dividedBy(b.times(2)), 't0.a / (t0.b * 2)'],
    ['(a / b) * 2', a.dividedBy(b).times(2), 't0.a / t0.b * 2'],
    ['a + (b + 1)', a.plus(b.plus(1)), 't0.a + t0.b + 1'],
  ])('parentheses only where the meaning needs them: %s', (_label, expression, expected) => {
    expect(one(expression)).toBe(expected);
  });

  it('aggregates and functions are operands', () => {
    expect(select(a.sum().times(2))).toBe('SELECT SUM(t0.a) * 2 AS "Expression" FROM t AS t0');
    expect(select(a.abs().plus(b))).toBe('SELECT ABS(t0.a) + t0.b AS "Expression" FROM t AS t0');
  });

  it('is grouped by the other columns when it holds an aggregate', () => {
    expect(select(b, a.sum().dividedBy(a.count())).endsWith('GROUP BY t0.b')).toBe(true);
  });

  it('a string is not a number', () => {
    expect(() => a.plus('x' as never)).toThrow(TypeError);
    expect(() => a.times(true as never)).toThrow(TypeError);
    expect(() => a.times(NaN)).toThrow(TypeError);
  });

  it('a function that gives text is not a number', () => {
    const upper = new StringAttribute('Name', 'name', 'VARCHAR', new Table('t', [])).toUpperCase();
    // text has no arithmetic: the compiler refuses it, and so does a call that gets past it
    expect('plus' in upper).toBe(false);
    expect(() => a.plus(upper as never)).toThrow(/not StringFunctionOperation/);
  });

  it('a result can be named, sorted and compared', () => {
    expect(select(a.times(2).alias('Double'))).toBe('SELECT t0.a * 2 AS "Double" FROM t AS t0');
    expect(toSql(null, null, [a], new Table('t', [new Column('a', 'DOUBLE', new Table('t', []))]), a.times(2).gte(8)).split(' WHERE ')[1]).toBe('t0.a * 2 >= 8');
    expect(toSql(null, null, [a], new Table('t', [new Column('a', 'DOUBLE', new Table('t', []))]), new NoOperation(), [a.times(2).descending()]))
      .toContain('ORDER BY t0.a * 2 DESC');
  });
});

describe('filtering on arithmetic', () => {
  let instance: DuckDBInstance;
  let conn: DuckDBConnection;
  const f = new CompanyFinder();

  beforeAll(async () => {
    instance = await DuckDBInstance.create(':memory:');
    conn = await instance.connect();
    registerDuckDb(conn);
    await loadSuite(conn, 'companies');
  });
  afterAll(() => { conn.disconnectSync(); instance.closeSync(); });

  it('on arithmetic', async () => {
    const query = f.findAll([f.id()], f.id().times(2).gte(8)).orderBy(f.id().ascending());
    expect(query.toSql()).toContain('t0.id * 2 >= 8');
    expect((await query.toRows()).map(r => Number(r[0]))).toEqual([4, 5]);
  });

  it('comparing two expressions', async () => {
    const rows = await f.findAll([f.id()], f.name().length().gt(f.category().length().plus(1))).orderBy(f.id().ascending()).toRows();
    expect(rows.map(r => Number(r[0]))).toEqual([2, 4, 5]);
  });

  it('combined with another filter', async () => {
    const rows = await f.findAll([f.id()], f.name().toUpperCase().eq('DELTA LTD').or(f.id().times(1).eq(1))).orderBy(f.id().ascending()).toRows();
    expect(rows.map(r => Number(r[0]))).toEqual([1, 5]);
  });
});

describe('a number that is not finite', () => {
  it('is refused as an operand', () => {
    expect(() => a.plus(Infinity)).toThrow(TypeError);
    expect(() => a.times(NaN)).toThrow(/non-finite/);
  });
});
