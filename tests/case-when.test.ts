/**
 * A condition as a column, and when / then / otherwise. Mirrors TestConditionAsColumn, TestIf and the Python specs.
 */
import { describe, it, expect } from 'vitest';
import { when } from '../src/datafinder';
import type { Attribute } from '../src/datafinder/attribute';
import { toSql } from '../src/datafinder/sql-generator';
import { IntegerAttribute, StringAttribute } from '../src/datafinder/typed-attributes';
import { Alias, CaseOperation, Column, NoOperation, RelationalOperationElement, Table } from '../src/model/relational';

const a = new IntegerAttribute('A', 'a', 'INT', new Table('t', []));
const b = new StringAttribute('B', 'b', 'VARCHAR', new Table('t', []));
const sql = (...columns: (Attribute | RelationalOperationElement)[]) =>
  toSql(null, null, columns, new Table('t', [new Column('a', 'INT', new Table('t', [])), new Column('b', 'VARCHAR', new Table('t', []))]), new NoOperation());

// a condition as a column is specced in companies_missing_category and the numeric specs
describe('when / then / otherwise', () => {
  it('two values', () => {
    expect(sql(when(a.gt(3)).then('big').otherwise('small'))).toBe(
      `SELECT CASE WHEN t0.a > 3 THEN 'big' ELSE 'small' END AS "Expression" FROM t AS t0`);
  });

  it('without otherwise', () => {
    expect(sql(when(a.gt(3)).then(1))).toBe('SELECT CASE WHEN t0.a > 3 THEN 1 END AS "Expression" FROM t AS t0');
  });

  it('several cases and columns as values', () => {
    expect(sql(when(a.lt(1)).then(b).when(a.lt(5)).then('mid').otherwise('high'))).toBe(
      `SELECT CASE WHEN t0.a < 1 THEN t0.b ELSE CASE WHEN t0.a < 5 THEN 'mid' ELSE 'high' END END AS "Expression" FROM t AS t0`);
  });

  it('several cases without otherwise are missing when none hold', () => {
    expect(sql(when(a.lt(1)).then('low').when(a.lt(5)).then('mid'))).toBe(
      `SELECT CASE WHEN t0.a < 1 THEN 'low' ELSE CASE WHEN t0.a < 5 THEN 'mid' END END AS "Expression" FROM t AS t0`);
  });

  it('a case can be named', () => {
    expect(sql(when(a.lt(1)).then('low').otherwise('high').alias('Size'))).toBe(
      `SELECT CASE WHEN t0.a < 1 THEN 'low' ELSE 'high' END AS "Size" FROM t AS t0`);
  });

  it('a combined condition', () => {
    expect(sql(when(a.eq(1).or(b.isNull())).then(true).otherwise(false))).toBe(
      'SELECT CASE WHEN t0.a = 1 OR t0.b IS NULL THEN TRUE ELSE FALSE END AS "Expression" FROM t AS t0');
  });

  it('escapes a quote in a value', () => {
    expect(sql(when(a.gt(1)).then("it's").otherwise('no'))).toContain(`THEN 'it''s'`);
  });

  it('the condition must be a condition', () => {
    expect(() => when(a as never)).toThrow(/condition/);
  });

  it('a branch must be a value', () => {
    expect(() => when(a.gt(1)).then([1] as never)).toThrow(/branch/);
  });

  it('is a CaseOperation', () => {
    expect(when(a.gt(1)).then(1).otherwise(0)).toBeInstanceOf(CaseOperation);
  });
});
