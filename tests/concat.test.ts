/** Joining text. The SQL of a join, a flat chain and a quote in a part is specced (concat_*, a_concatenation_*); what is left is the model API and what is refused. */
import { describe, it, expect } from 'vitest';
import { toSql } from '../src/datafinder/sql-generator';
import { StringAttribute } from '../src/datafinder/typed-attributes';
import { ConcatOperation, Column, NoOperation, Table } from '../src/model/relational';

const a = new StringAttribute('A', 'a', 'VARCHAR', new Table('t', []));
const b = new StringAttribute('B', 'b', 'VARCHAR', new Table('t', []));
const table = new Table('t', [new Column('a', 'VARCHAR', new Table('t', [])), new Column('b', 'VARCHAR', new Table('t', []))]);
const select = (...columns: Parameters<typeof toSql>[2]) => toSql(null, null, columns, table, new NoOperation());

describe('the SQL', () => {



  // a number joined to text is refused (text_joined_with_a_number, a_function_of_text_joined_with_a_number)


  it('is a ConcatOperation that can be named', () => {
    const joined = a.concat('/', b);
    expect(joined).toBeInstanceOf(ConcatOperation);
    expect(select(joined.alias('Both'))).toContain('AS "Both"');
  });
});
