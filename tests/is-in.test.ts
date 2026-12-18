/**
 * isIn / isNotIn filters, against DuckDB and against the GraphQL mock server. Mirrors
 * datafinder_duckdb/tests/test_is_in_e2e.py and the Python companies is_in specs.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type * as http from 'node:http';
import { CompanyFinder as GraphQLCompanyFinder } from './generated_graphql/companies/CompanyFinder';
import { GraphQLConnect, buildServerArgs } from '../src/datafinder/graphql-runner';
import { clearRunner, registerRunner } from '../src/datafinder/runner';
import { GraphQLEndpoint, GraphQLFilterConvention } from '../src/model/graphql_mapping';
import { Column, InOperation, NotInOperation, Operation, Table } from '../src/model/relational';
import { toSql } from '../src/datafinder/sql-generator';
import { DateAttribute, IntegerAttribute, StringAttribute } from '../src/datafinder/typed-attributes';
import { csvTable, startGraphQLServer } from './csv-graphql-server';

const table = new Table('people', [new Column('id', 'INTEGER', new Table('people', [])), new Column('first_name', 'VARCHAR', new Table('people', []))]);
const id = new IntegerAttribute('Id', 'id', 'INTEGER', new Table('people', []));
const name = new StringAttribute('First Name', 'first_name', 'VARCHAR', new Table('people', []));
const where = (op: Operation) => toSql(null, null, [id], table, op).split(' WHERE ')[1];

describe('SQL rendering', () => {
  it('renders a date column\'s list of a text and a Date as date literals (Python\'s types refuse a text there)', () => {
    expect(where(new DateAttribute('Born', 'born', 'DATE', new Table('people', [])).isIn(['2020-01-15', new Date('2021-02-03')])))
      .toBe(`"t0"."born" IN ('2020-01-15', '2021-02-03')`);
  });


  it('is an InOperation / NotInOperation', () => {
    expect(name.isIn(['a'])).toBeInstanceOf(InOperation);
    expect(name.isNotIn(['a'])).toBeInstanceOf(NotInOperation);
  });



});

describe('GraphQL where clause', () => {
  const convention = new GraphQLFilterConvention('where', 'order_by', 'limit');
  const args = (op: Operation) => buildServerArgs(op, undefined, undefined, convention)[0];

  it('matches the nulls of a nullable field for isNotIn', () => {
    expect(args(name.isNotIn(['John']))).toBe('where: { _or: [{ first_name: { _nin: ["John"] } }, { first_name: { _is_null: true } }] }');
  });

  it('does not for a not-null field', () => {
    const notNull = new StringAttribute('First Name', 'first_name', 'VARCHAR', new Table('people', []), undefined, undefined, false);
    expect(args(notNull.isNotIn(['John']))).toBe('where: { first_name: { _nin: ["John"] } }');
  });
});

describe('GraphQL', () => {
  let server: http.Server;
  let endpoint: GraphQLEndpoint;

  beforeAll(async () => {
    let url: string;
    ({ server, url } = await startGraphQLServer({
      companies: csvTable('companies.csv', { id: ['id', 'int'], name: 'name', category: 'category' }),
    }));
    endpoint = new GraphQLEndpoint(url, new GraphQLFilterConvention('where', 'order_by', 'limit'));
    registerRunner(new GraphQLConnect());
  });

  afterAll(() => {
    clearRunner();
    server.close();
  });

  it('pushes isIn as _in', async () => {
    const f = new GraphQLCompanyFinder(endpoint);
    const rows = await f.findAll([f.name()], f.name().isIn(['Acme Corp', 'Gamma LLC'])).orderBy(f.name().ascending()).toRows();
    expect(rows).toEqual([['Acme Corp'], ['Gamma LLC']]);
  });

  it('pushes isNotIn as _nin', async () => {
    const f = new GraphQLCompanyFinder(endpoint);
    const rows = await f.findAll([f.name()], f.name().isNotIn(['Acme Corp', 'Acme Industries', 'Gamma LLC'])).orderBy(f.name().ascending()).toRows();
    expect(rows).toEqual([['Beta Corp'], ['Delta Ltd']]);
  });
});
