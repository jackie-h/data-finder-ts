/** contains / startsWith / endsWith match the value literally: %, _ and the escape character are not wildcards. */
import { describe, it, expect } from 'vitest';
import { toSql } from '../src/datafinder/sql-generator';
import { buildServerArgs, likeForServer } from '../src/datafinder/graphql-runner';
import { StringAttribute } from '../src/datafinder/typed-attributes';
import { GraphQLFilterConvention } from '../src/model/graphql_mapping';
import { Column, Operation, Table, escapeLike } from '../src/model/relational';

const table = new Table('notes', [new Column('id', 'INTEGER', new Table('notes', [])), new Column('text', 'VARCHAR', new Table('notes', []))]);
const text = new StringAttribute('Text', 'text', 'VARCHAR', new Table('notes', []));

describe('escapeLike', () => {
  it('escapes %, _ and the escape character', () => {
    expect(escapeLike('50%')).toBe('50!%');
    expect(escapeLike('a_b')).toBe('a!_b');
    expect(escapeLike('wow!')).toBe('wow!!');
    expect(escapeLike('plain')).toBe('plain');
  });
});

describe('the SQL', () => {
  const sql = (op: Operation) => toSql(null, null, [text], table, op);

  it('names the escape only where it is needed', () => {
    expect(sql(text.contains('a_b'))).toMatch(/LIKE '%a!_b%' ESCAPE '!'$/);
    expect(sql(text.contains('ab'))).toMatch(/LIKE '%ab%'$/);
  });

  it('names it for notContains too', () => {
    expect(sql(text.notContains('50%'))).toMatch(/NOT LIKE '%50!%%' ESCAPE '!'$/);
  });
});

describe('for a GraphQL server', () => {
  it.each([
    ['%abc%', '%abc%'],
    ['%50!%%', '%50\\%%'],
    ['a!_b%', 'a\\_b%'],
    ['wow!!%', 'wow!%'],
    ['back\\slash%', 'back\\\\slash%'],
    ['trailing!', 'trailing!'],
  ])('converts %s', (pattern, expected) => {
    expect(likeForServer(pattern)).toBe(expected);
  });

  it('pushes the converted pattern in the where clause', () => {
    const [arg] = buildServerArgs(text.contains('50%'), undefined, undefined, new GraphQLFilterConvention('where', 'order_by', 'limit'));
    expect(arg).toBe('where: { text: { _like: "%50\\\\%%" } }');
  });
});
