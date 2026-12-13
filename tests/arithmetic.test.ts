/** Arithmetic between numeric columns. Arithmetic of aggregates and of functions, and a filter on an expression, are specced in finance and companies. */
import { describe, it, expect } from 'vitest';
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

  it('is grouped by the other columns when it holds an aggregate', () => {
    expect(select(b, a.sum().dividedBy(a.count())).endsWith('GROUP BY t0.b')).toBe(true);
  });

  it('a string is not a number', () => {
    expect(() => a.plus('x' as never)).toThrow(TypeError);
    expect(() => a.times(true as never)).toThrow(TypeError);
    expect(() => a.times(NaN)).toThrow(RangeError);   // a value that is not allowed, not a value of another type
  });

  it('a function that gives text is not a number', () => {
    const upper = new StringAttribute('Name', 'name', 'VARCHAR', new Table('t', [])).toUpperCase();
    // text has no arithmetic: the compiler refuses it, and so does a call that gets past it
    expect('plus' in upper).toBe(false);
    expect(() => a.plus(upper as never)).toThrow('Arithmetic needs a number on each side, but one side is of type value of another type');
  });

  it('a result can be named, sorted and compared', () => {
    expect(select(a.times(2).alias('Double'))).toBe('SELECT t0.a * 2 AS "Double" FROM t AS t0');
    expect(toSql(null, null, [a], new Table('t', [new Column('a', 'DOUBLE', new Table('t', []))]), a.times(2).gte(8)).split(' WHERE ')[1]).toBe('t0.a * 2 >= 8');
    expect(toSql(null, null, [a], new Table('t', [new Column('a', 'DOUBLE', new Table('t', []))]), new NoOperation(), [a.times(2).descending()]))
      .toContain('ORDER BY t0.a * 2 DESC');
  });
});

describe('a number that is not finite', () => {
  it('is refused as an operand', () => {
    expect(() => a.plus(Infinity)).toThrow(RangeError);
  });
});
