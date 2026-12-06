/**
 * When a logical operation needs parentheses: none for the same operator, and some for a different one. The SQL of the milestoning predicates
 * (one flat AND, processing range first) and of the conditions is in the specs.
 */
import { describe, it, expect } from 'vitest';
import { needsParentheses } from '../src/datafinder/sql-strings';
import { IntegerAttribute } from '../src/datafinder/typed-attributes';
import { LogicalOperation, LogicalOperator, Table } from '../src/model/relational';

const id = new IntegerAttribute('Id', 'id', 'INT', new Table('trades', []));

describe('needsParentheses', () => {
  const cmp = (n: number) => id.eq(n);
  const op = (left: LogicalOperation | ReturnType<typeof cmp>, operator: LogicalOperator, right: LogicalOperation | ReturnType<typeof cmp>) =>
    new LogicalOperation(left, operator, right);
  const [AND, OR] = [LogicalOperator.AND, LogicalOperator.OR];

  it.each([AND, OR])('the same operator needs none on either side (%s)', operator => {
    const nested = op(cmp(1), operator, cmp(2));
    expect(needsParentheses(op(nested, operator, cmp(3)), nested)).toBe(false);
    expect(needsParentheses(op(cmp(3), operator, nested), nested)).toBe(false);
  });

  it.each([[AND, OR], [OR, AND]])('a different operator needs them on either side (%s in %s)', (parent, child) => {
    const nested = op(cmp(1), child, cmp(2));
    expect(needsParentheses(op(nested, parent, cmp(3)), nested)).toBe(true);
    expect(needsParentheses(op(cmp(3), parent, nested), nested)).toBe(true);
  });

  it('a comparison needs none', () => {
    const a = cmp(1);
    expect(needsParentheses(op(a, AND, cmp(2)), a)).toBe(false);
  });
});
