/** A join condition is written with the key column first, as Legend writes it. The common orders are in the specs (the ON of every join). */
import { describe, it, expect } from 'vitest';
import { toSql } from '../src/datafinder/sql-generator';
import { StringAttribute } from '../src/datafinder/typed-attributes';
import { Column, JoinOperation, JoinKind, JoinTreeNodeOperation, NoOperation, Table } from '../src/model/relational';

describe('the SQL', () => {


  it('a key on the source stays first', () => {
    const person = new Table('person', []);
    const join = JoinOperation.onKeys('Firm', new Table('firm', []), new Column('ID', 'INT', new Table('person', []), true), new Column('FIRMID', 'INT', new Table('firm', [])), JoinKind.LEFT);
    const name = new StringAttribute('Name', 'NAME', 'VARCHAR', new Table('firm', []), new JoinTreeNodeOperation(join));
    expect(toSql(null, null, [name], person, new NoOperation()).endsWith('ON ("t0"."ID" = "t1"."FIRMID")')).toBe(true);
  });
});
