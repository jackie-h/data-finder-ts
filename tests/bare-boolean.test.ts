/** A boolean column alone is a condition: it is the same as `.isTrue()`, as an operand of `and` and `or` too. */
import { describe, it, expect } from 'vitest';
import { convertInputsAndSelect } from '../src/datafinder/runner';
import { BooleanAttribute, IntegerAttribute } from '../src/datafinder/typed-attributes';
import { Column, Table } from '../src/model/relational';

const table = new Table('flags', [new Column('id', 'INTEGER', new Table('flags', [])), new Column('on', 'BOOLEAN', new Table('flags', []))]);
const id = new IntegerAttribute('Id', 'id', 'INTEGER', table);
const on = new BooleanAttribute('On', 'on', 'BOOLEAN', table);
const sql = (filter: Parameters<typeof convertInputsAndSelect>[4]) => convertInputsAndSelect(null, null, [id], table, filter).toSql();

describe('a boolean column alone', () => {
  it('is the condition that it is true', () => {
    expect(sql(on)).toBe(sql(on.isTrue()));
    expect(sql(on)).toMatch(/WHERE .*on = TRUE$/i);
  });

  it('is an operand of and, and of or', () => {
    expect(sql(id.gt(1).and(on))).toBe(sql(id.gt(1).and(on.isTrue())));
    expect(sql(id.gt(1).or(on))).toBe(sql(id.gt(1).or(on.isTrue())));
  });
});
