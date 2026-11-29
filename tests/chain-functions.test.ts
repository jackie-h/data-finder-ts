/**
 * Scalar functions chain, and an expression can be compared like a column. Mirrors the Python specs for
 * chaining functions and filtering on a function of a column.
 */
import { describe, it, expect } from 'vitest';
import './generated_examples/finance/AccountFinder';
import './generated_examples/finance/BranchFinder';
import './generated_examples/finance/ContractualPositionFinder';
import './generated_examples/finance/InstrumentFinder';
import { StringFunctionOperation, NumericFunctionOperation } from '../src/datafinder';
import { toSql } from '../src/datafinder/sql-generator';
import { IntegerAttribute, StringAttribute } from '../src/datafinder/typed-attributes';
import { ComparisonOperation, Column, NoOperation, Table } from '../src/model/relational';

const name = new StringAttribute('Name', 'name', 'VARCHAR', new Table('t', []));
const price = new IntegerAttribute('Price', 'price', 'INT', new Table('t', []));
const table = new Table('t', [new Column('name', 'VARCHAR', new Table('t', [])), new Column('price', 'INT', new Table('t', []))]);
const select = (...columns: Parameters<typeof toSql>[2]) => toSql(null, null, columns, table, new NoOperation());
const where = (op: ComparisonOperation) => toSql(null, null, [name], table, op).split(' WHERE ')[1];

describe('functions chain', () => {
  it('a text function of a text function', () => {
    expect(select(name.toUpperCase().replace('A', 'X'))).toBe(`SELECT REPLACE(UPPER(t0.name), 'A', 'X') AS "Replace Upper Name" FROM t AS t0`);
  });

  it('a number function of a text function, labelled after the whole chain', () => {
    expect(select(name.toUpperCase().length())).toBe('SELECT LENGTH(UPPER(t0.name)) AS "Length Upper Name" FROM t AS t0');
  });

  it('numeric functions chain', () => {
    expect(select(price.sqrt().floor())).toBe('SELECT FLOOR(SQRT(t0.price)) AS "Floor Sqrt Price" FROM t AS t0');
    expect(select(price.sqrt().power(2))).toBe('SELECT POWER(SQRT(t0.price), 2) AS "Power Sqrt Price" FROM t AS t0');
  });

  it('an argument is kept at each step', () => {
    expect(select(name.toLowerCase().left(4))).toBe('SELECT LEFT(LOWER(t0.name), 4) AS "Left Lower Name" FROM t AS t0');
    expect(select(name.substring(1, 3).toUpperCase())).toBe('SELECT UPPER(SUBSTRING(t0.name, 2, 3)) AS "Upper Substring Name" FROM t AS t0');
  });

  it('a function result is typed by what it gives', () => {
    expect(name.toUpperCase()).toBeInstanceOf(StringFunctionOperation);
    expect(name.length()).toBeInstanceOf(NumericFunctionOperation);
    expect(price.abs()).toBeInstanceOf(NumericFunctionOperation);
  });

  it('can be named and sorted like any other column', () => {
    expect(select(name.toUpperCase().length().alias('N'))).toBe('SELECT LENGTH(UPPER(t0.name)) AS "N" FROM t AS t0');
  });
});

describe('comparing an expression', () => {
  it('compares with a value', () => {
    expect(where(name.toUpperCase().eq('ACME CORP'))).toBe("UPPER(t0.name) = 'ACME CORP'");
    expect(where(name.length().gt(10))).toBe('LENGTH(t0.name) > 10');
    expect(where(name.toLowerCase().ne('acme corp'))).toBe("LOWER(t0.name) <> 'acme corp' OR LOWER(t0.name) IS NULL");   // a missing value is different
    expect(where(name.length().lte(3))).toBe('LENGTH(t0.name) <= 3');
    expect(where(name.length().gte(3))).toBe('LENGTH(t0.name) >= 3');
    expect(where(name.length().lt(3))).toBe('LENGTH(t0.name) < 3');
  });

  it('compares with another expression, or an attribute', () => {
    expect(where(name.length().gt(price.abs()))).toBe('LENGTH(t0.name) > ABS(t0.price)');
    expect(where(name.length().gt(price))).toBe('LENGTH(t0.name) > t0.price');
  });

  it('escapes a quote in the value', () => {
    expect(where(name.toUpperCase().eq("O'BRIEN"))).toBe("UPPER(t0.name) = 'O''BRIEN'");
  });

  it('refuses a value it cannot compare with', () => {
    expect(() => name.length().eq([1] as never)).toThrow(TypeError);
  });
});
