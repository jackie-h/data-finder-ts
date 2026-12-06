/** join() joins the values of a group into one text. Mirrors TestJoin and the Python companies specs. */
import { describe, it, expect } from 'vitest';
import { toSql } from '../src/datafinder/sql-generator';
import { StringAttribute } from '../src/datafinder/typed-attributes';
import { Column, NoOperation, Table } from '../src/model/relational';
import type { Attribute } from '../src/datafinder/attribute';
import type { RelationalOperationElement } from '../src/model/relational';

const a = new StringAttribute('A', 'a', 'VARCHAR', new Table('t', []));
const sql = (columns: (Attribute | RelationalOperationElement)[], groupBy: Attribute[] = []) =>
  toSql(null, null, columns, new Table('t', [new Column('a', 'VARCHAR', new Table('t', [])), new Column('b', 'VARCHAR', new Table('t', []))]), new NoOperation(), [], groupBy);

describe('the SQL', () => {
  it('a quote in the separator does not end it', () => {
    expect(sql([a.join("', '")])).toContain("''', '''");
  });
});
