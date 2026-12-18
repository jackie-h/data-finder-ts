/** A quote in a string value is doubled, so the value cannot end the literal and change the query. Mirrors the Python tests. */
import { describe, it, expect } from 'vitest';
import { toSql } from '../src/datafinder/sql-generator';
import { StringAttribute } from '../src/datafinder/typed-attributes';
import { Column, NoOperation, Table } from '../src/model/relational';

const table = new Table('t', [new Column('name', 'VARCHAR', new Table('t', []))]);
const attr = new StringAttribute('Name', 'name', 'VARCHAR', new Table('t', []));

// the quote in a value, in a comparison, a pattern, a list and an argument is specced in companies_string_scalar; only the default of orElse is not
describe('string literals are escaped', () => {
  it('orElse defaults', () => {
    const sql = toSql(null, null, [attr.orElse("it's")], table, new NoOperation());
    expect(sql).toContain(`COALESCE("t0"."name", 'it''s')`);
  });
});
