/** contains / startsWith / endsWith match the value literally: %, _ and the escape character are not wildcards. */
import { describe, it, expect } from 'vitest';
import { buildServerArgs, likeForServer } from '../src/datafinder/graphql-runner';
import { StringAttribute } from '../src/datafinder/typed-attributes';
import { GraphQLFilterConvention } from '../src/model/graphql_mapping';
import { Column, Table } from '../src/model/relational';

const table = new Table('notes', [new Column('id', 'INTEGER', new Table('notes', [])), new Column('text', 'VARCHAR', new Table('notes', []))]);
const text = new StringAttribute('Text', 'text', 'VARCHAR', new Table('notes', []));

// escapeLike and the ESCAPE of the SQL are specced in companies_string_scalar; the GraphQL conversion is not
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
