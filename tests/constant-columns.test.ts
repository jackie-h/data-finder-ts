/**
 * constant() selects a fixed value next to the columns. Its rows, names, SQL and errors are specced (constant_string_column, constant_number_and_boolean_columns ...),
 * and the specs run on GraphQL too: what is left is the refusal of a GraphQL query of only constants.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type * as http from 'node:http';
import { CompanyFinder as GraphQLCompanyFinder } from './generated_graphql/companies/CompanyFinder';
import { GraphQLConnect } from '../src/datafinder/graphql-runner';
import { constant } from '../src/datafinder';
import { clearRunner, registerRunner } from '../src/datafinder/runner';
import { GraphQLEndpoint, GraphQLFilterConvention } from '../src/model/graphql_mapping';
import { csvTable, startGraphQLServer } from './csv-graphql-server';

describe('against GraphQL', () => {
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

  it('refuses a query of only constants', async () => {
    const f = new GraphQLCompanyFinder(endpoint);
    await expect(f.findAll([constant(1)]).toRows()).rejects.toThrow('only constants');
  });
});
