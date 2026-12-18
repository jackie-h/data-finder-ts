/** alias() names a column in the result. Mirrors TestAlias in the Python project. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type * as http from 'node:http';
import { CompanyFinder as GraphQLCompanyFinder } from './generated_graphql/companies/CompanyFinder';
import { GraphQLConnect } from '../src/datafinder/graphql-runner';
import { clearRunner, registerRunner } from '../src/datafinder/runner';
import { toSql } from '../src/datafinder/sql-generator';
import { IntegerAttribute, StringAttribute } from '../src/datafinder/typed-attributes';
import { GraphQLEndpoint, GraphQLFilterConvention } from '../src/model/graphql_mapping';
import { Alias, Aliasable, Column, CountAllOperation, NoOperation, RelationalOperationElement, Table } from '../src/model/relational';
import { csvTable, startGraphQLServer } from './csv-graphql-server';
import type { Attribute } from '../src/datafinder/attribute';

const select = (...columns: (Attribute | RelationalOperationElement)[]) =>
  toSql(null, null, columns, new Table('t', [new Column('a', 'INT', new Table('t', []))]), new NoOperation());
const id = new IntegerAttribute('Id', 'id', 'INT', new Table('t', []));
const name = new StringAttribute('Name', 'name', 'VARCHAR', new Table('t', []));

describe('alias in SQL', () => {



  it('COUNT(*) takes the alias', () => {
    expect(select(new CountAllOperation('t').alias('N'))).toBe('SELECT COUNT(*) AS "N" FROM "t" AS "t0"');
  });



  it('an alias does not change the aliased column', () => {
    id.alias('Key');
    expect(select(id)).toBe('SELECT "t0"."id" AS "Id" FROM "t" AS "t0"');
  });

  it('an alias is an Alias wrapping the column', () => {
    const alias = id.alias('Key');
    expect(alias).toBeInstanceOf(Alias);
    expect(alias.name).toBe('Key');
  });

  it('everything a column can be implements Aliasable', () => {
    const columns: Aliasable[] = [id, id.sum(), name.toUpperCase(), new CountAllOperation('t'), id.alias('A')];
    expect(columns.map(c => c.alias('X')).every(a => a instanceof Alias)).toBe(true);
  });

  it('a sort cannot be aliased', () => {
    expect('alias' in id.ascending()).toBe(false);
  });
});


describe('alias against GraphQL', () => {
  let server: http.Server;
  let endpoint: GraphQLEndpoint;
  const runner = new GraphQLConnect();

  beforeAll(async () => {
    let url: string;
    ({ server, url } = await startGraphQLServer({
      companies: csvTable('companies.csv', { id: ['id', 'int'], name: 'name', category: 'category' }),
    }));
    endpoint = new GraphQLEndpoint(url, new GraphQLFilterConvention('where', 'order_by', 'limit'));
    registerRunner(runner);
  });
  afterAll(() => { clearRunner(); server.close(); });

  it('reads the column and names it', async () => {
    const f = new GraphQLCompanyFinder(endpoint);
    const rows = await f.findAll([f.name().alias('Company'), f.category()]).orderBy(f.name().ascending()).limit(1).toRows();
    expect(rows).toEqual([['Acme Corp', 'Technology']]);
    expect(runner.lastColumns).toEqual(['Company', 'Category']);
  });
});
