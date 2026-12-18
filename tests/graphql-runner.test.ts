import { Table } from '@model/relational';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import type * as http from 'node:http';
import { startMockServer } from './graphql-mock-server';
import { GraphQLConnect, GraphQLPushdownError, GraphQLUnsupportedError, buildFieldsStr, buildServerArgs, checkExpansion, flattenRows, sortExpanded } from '../src/datafinder/graphql-runner';
import { GraphQLEndpoint, GraphQLQuery, GraphQLProcessingMilestone, GraphQLBusinessDateMilestone, GraphQLBiTemporalMilestone, GraphQLFilterConvention, formatPathSegment } from '../src/model/graphql_mapping';
import { StringAttribute, IntegerAttribute, DoubleAttribute } from '../src/datafinder/typed-attributes';
import { registerRunner, clearRunner, convertInputsAndSelect } from '../src/datafinder/runner';
import { NoOperation, ComparisonOperation, ComparisonOperator, LogicalOperation, LogicalOperator, WindowFunction, WindowFunctionOperation, Operation } from '../src/model/relational';
import { CompanyFinder as GraphQLCompanyFinder } from './generated_graphql/companies/CompanyFinder';
import { constant } from '../src/datafinder';
import { csvTable, startGraphQLServer } from './csv-graphql-server';
import { CompanyFinder } from './generated_examples/companies/CompanyFinder';

describe('GraphQL queries', () => {
  // ---------------------------------------------------------------------------
  // Finder classes backed by GraphQL mappings (hand-written, mirroring Python)
  // ---------------------------------------------------------------------------

  class AccountGraphQLFinder {
    private readonly _query: GraphQLQuery;
    private readonly _id = new IntegerAttribute('Id', 'id', 'INT', new Table('accounts', []));
    private readonly _name = new StringAttribute('Name', 'name', 'STRING', new Table('accounts', []));

    constructor(query: GraphQLQuery) { this._query = query; }

    id(): IntegerAttribute { return this._id; }
    name(): StringAttribute { return this._name; }

    findAll(businessDate: Date | null, processingTime: Date | null, displayColumns: Parameters<typeof convertInputsAndSelect>[2], filterOp = new NoOperation()) {
      return convertInputsAndSelect(businessDate, processingTime, displayColumns, this._query, filterOp);
    }
  }
  class InstrumentGraphQLFinder {
    private readonly _query: GraphQLQuery;
    private readonly _symbol = new StringAttribute('Symbol', 'symbol', 'STRING', new Table('instruments', []));
    private readonly _price = new DoubleAttribute('Price', 'price', 'FLOAT', new Table('instruments', []));

    constructor(query: GraphQLQuery) { this._query = query; }

    symbol(): StringAttribute { return this._symbol; }
    price(): DoubleAttribute { return this._price; }

    findAll(businessDate: Date | null, processingTime: Date | null, displayColumns: Parameters<typeof convertInputsAndSelect>[2], filterOp = new NoOperation()) {
      return convertInputsAndSelect(businessDate, processingTime, displayColumns, this._query, filterOp);
    }
  }
  class TradeGraphQLFinder {
    private readonly _query: GraphQLQuery;
    private readonly _symbol = new StringAttribute('Symbol', 'symbol', 'STRING', new Table('trades', []));
    private readonly _price = new DoubleAttribute('Price', 'price', 'FLOAT', new Table('trades', []));

    constructor(query: GraphQLQuery) { this._query = query; }

    symbol(): StringAttribute { return this._symbol; }
    price(): DoubleAttribute { return this._price; }

    findAll(businessDate: Date | null, processingTime: Date | null, displayColumns: Parameters<typeof convertInputsAndSelect>[2], filterOp = new NoOperation()) {
      return convertInputsAndSelect(businessDate, processingTime, displayColumns, this._query, filterOp);
    }
  }
  class ContractualPositionGraphQLFinder {
    private readonly _query: GraphQLQuery;
    private readonly _businessDate = new StringAttribute('Business Date', 'businessDate', 'STRING', new Table('contractualPositions', []));
    private readonly _instrument = new StringAttribute('Instrument', 'instrument', 'STRING', new Table('contractualPositions', []));
    private readonly _counterparty = new IntegerAttribute('Counterparty', 'counterparty', 'INT', new Table('contractualPositions', []));
    private readonly _quantity = new DoubleAttribute('Quantity', 'quantity', 'FLOAT', new Table('contractualPositions', []));

    constructor(query: GraphQLQuery) { this._query = query; }

    businessDate(): StringAttribute { return this._businessDate; }
    instrument(): StringAttribute { return this._instrument; }
    counterparty(): IntegerAttribute { return this._counterparty; }
    quantity(): DoubleAttribute { return this._quantity; }

    findAll(businessDate: Date | null, processingTime: Date | null, displayColumns: Parameters<typeof convertInputsAndSelect>[2], filterOp = new NoOperation()) {
      return convertInputsAndSelect(businessDate, processingTime, displayColumns, this._query, filterOp);
    }
  }
  // ---------------------------------------------------------------------------
  // Test setup
  // ---------------------------------------------------------------------------

  let server: http.Server;
  let baseUrl: string;
  let endpoint: GraphQLEndpoint;
  beforeAll(async () => {
    ({ server, url: baseUrl } = await startMockServer());
    endpoint = new GraphQLEndpoint(baseUrl);
  });
  afterAll(() => { server.close(); });
  beforeEach(() => { registerRunner(new GraphQLConnect()); });
  afterEach(() => { clearRunner(); });
  function makeFinders() {
    const af = new AccountGraphQLFinder(new GraphQLQuery('accounts', endpoint));
    const inf = new InstrumentGraphQLFinder(new GraphQLQuery('instruments', endpoint));
    const tf = new TradeGraphQLFinder(new GraphQLQuery('trades', endpoint));
    const cpf = new ContractualPositionGraphQLFinder(new GraphQLQuery('contractualPositions', endpoint));
    return { af, inf, tf, cpf };
  }
  // ---------------------------------------------------------------------------
  // Basic queries (no milestoning)
  // ---------------------------------------------------------------------------

  describe('GraphQL basic queries', () => {

    it('queries all accounts', async () => {
      const { af } = makeFinders();
      const rows = await af.findAll(null, null, [af.id(), af.name()]).toRows();
      expect(rows).toEqual([[211978, 'Trading Account 1']]);
    });

    it('queries single account column', async () => {
      const { af } = makeFinders();
      const rows = await af.findAll(null, null, [af.name()]).toRows();
      expect(rows).toEqual([['Trading Account 1']]);
    });

    it('queries all instruments', async () => {
      const { inf } = makeFinders();
      const rows = await inf.findAll(null, null, [inf.symbol(), inf.price()]).toRows();
      expect(rows).toEqual([['IBM', 2304.5], ['GS', 45.7], ['AAPL', 84.11]]);
    });

    it('queries all trades', async () => {
      const { tf } = makeFinders();
      const rows = await tf.findAll(null, null, [tf.symbol(), tf.price()]).toRows();
      expect(rows).toEqual([['IBM', 3000.5], ['GS', 45.7], ['AAPL', 84.11]]);
    });

    it('queries contractual positions — instrument and quantity', async () => {
      const { cpf } = makeFinders();
      const rows = await cpf.findAll(null, null, [cpf.instrument(), cpf.quantity()]).toRows();
      expect(rows).toEqual([['IBM', 200.0], ['GS', 1000.0]]);
    });

    it('queries contractual positions — all columns', async () => {
      const { cpf } = makeFinders();
      const rows = await cpf.findAll(null, null,
        [cpf.businessDate(), cpf.instrument(), cpf.counterparty(), cpf.quantity()]).toRows();
      expect(rows).toHaveLength(2);
      expect(rows[0][1]).toBe('IBM');
      expect(rows[1][3]).toBe(1000.0);
    });

    it('mapping wires class to endpoint', () => {
      const q = new GraphQLQuery('accounts', endpoint);
      expect(q.name).toBe('accounts');
      expect(q.endpoint.url).toBe(baseUrl);
    });
  });
  // ---------------------------------------------------------------------------
  // Processing milestone (asOf)
  // ---------------------------------------------------------------------------

  describe('GraphQL processing milestone (asOf)', () => {

    it('returns IBM price before change at 08:30', async () => {
      const q = new GraphQLQuery('instruments', endpoint, new GraphQLProcessingMilestone('asOf'));
      const inf = new InstrumentGraphQLFinder(q);
      const rows = await inf.findAll(null, new Date('2020-01-01T08:30:00Z'), [inf.symbol(), inf.price()]).toRows();
      const ibm = rows.find(r => r[0] === 'IBM');
      expect(ibm?.[1]).toBe(1203.5);
    });

    it('returns IBM price after change at 10:00', async () => {
      const q = new GraphQLQuery('instruments', endpoint, new GraphQLProcessingMilestone('asOf'));
      const inf = new InstrumentGraphQLFinder(q);
      const rows = await inf.findAll(null, new Date('2020-01-01T10:00:00Z'), [inf.symbol(), inf.price()]).toRows();
      const ibm = rows.find(r => r[0] === 'IBM');
      expect(ibm?.[1]).toBe(2304.5);
    });

    it('returns open-ended records when no asOf supplied', async () => {
      const q = new GraphQLQuery('instruments', endpoint, new GraphQLProcessingMilestone('asOf'));
      const inf = new InstrumentGraphQLFinder(q);
      const rows = await inf.findAll(null, null, [inf.symbol()]).toRows();
      const symbols = rows.map(r => r[0]);
      expect(symbols).toContain('IBM');
      expect(symbols).toContain('GS');
      expect(symbols).toContain('AAPL');
    });
  });
  // ---------------------------------------------------------------------------
  // Business date milestone
  // ---------------------------------------------------------------------------

  describe('GraphQL business date milestone', () => {

    it('returns IBM positions on 2024-01-10', async () => {
      const q = new GraphQLQuery('contractualPositions', endpoint, new GraphQLBusinessDateMilestone('businessDate'));
      const cpf = new ContractualPositionGraphQLFinder(q);
      const rows = await cpf.findAll(new Date('2024-01-10T00:00:00Z'), null, [cpf.instrument(), cpf.quantity()]).toRows();
      expect(rows).toEqual([['IBM', 200.0]]);
    });

    it('returns GS positions on 2024-01-11', async () => {
      const q = new GraphQLQuery('contractualPositions', endpoint, new GraphQLBusinessDateMilestone('businessDate'));
      const cpf = new ContractualPositionGraphQLFinder(q);
      const rows = await cpf.findAll(new Date('2024-01-11T00:00:00Z'), null, [cpf.instrument(), cpf.quantity()]).toRows();
      expect(rows).toEqual([['GS', 1000.0]]);
    });

    it('returns all positions when no business date supplied', async () => {
      const q = new GraphQLQuery('contractualPositions', endpoint, new GraphQLBusinessDateMilestone('businessDate'));
      const cpf = new ContractualPositionGraphQLFinder(q);
      const rows = await cpf.findAll(null, null, [cpf.instrument()]).toRows();
      expect(rows).toHaveLength(2);
    });
  });
  // ---------------------------------------------------------------------------
  // Bi-temporal milestone
  // ---------------------------------------------------------------------------

  describe('GraphQL bi-temporal milestone', () => {

    it('returns IBM original price at 09:00', async () => {
      const q = new GraphQLQuery('trades', endpoint,
        new GraphQLBiTemporalMilestone('businessDate', 'asOf'));
      const tf = new TradeGraphQLFinder(q);
      const rows = await tf.findAll(null, new Date('2020-01-01T09:00:00Z'), [tf.symbol(), tf.price()]).toRows();
      const ibm = rows.find(r => r[0] === 'IBM');
      expect(ibm?.[1]).toBe(1203.5);
    });

    it('returns IBM amended price at 11:00', async () => {
      const q = new GraphQLQuery('trades', endpoint,
        new GraphQLBiTemporalMilestone('businessDate', 'asOf'));
      const tf = new TradeGraphQLFinder(q);
      const rows = await tf.findAll(null, new Date('2020-01-01T11:00:00Z'), [tf.symbol(), tf.price()]).toRows();
      const ibm = rows.find(r => r[0] === 'IBM');
      expect(ibm?.[1]).toBe(3000.5);
    });

    it('milestone metadata is preserved on GraphQLQuery', () => {
      const m = new GraphQLBiTemporalMilestone('businessDate', 'asOf');
      const q = new GraphQLQuery('trades', endpoint, m);
      expect((q.milestone as GraphQLBiTemporalMilestone).businessDateArgument).toBe('businessDate');
      expect((q.milestone as GraphQLBiTemporalMilestone).processingArgument).toBe('asOf');
    });
  });
});

describe('GraphQL strict mode', () => {
  const CONVENTION = new GraphQLFilterConvention('where', 'order_by', 'limit');
  const name = () => new StringAttribute('Account Name', 'account.name', 'STRING', new Table('trades', []));
  const price = () => new DoubleAttribute('Price', 'price', 'DOUBLE', new Table('trades', []));
  const projectsName = () => new StringAttribute('Project Name', 'projects[].name', 'STRING', new Table('employees', []));
  const fieldComparedToField = () =>
    new ComparisonOperation(price().cwj(), ComparisonOperator.EQUAL, price().cwj());
  describe('pushing filters, sorts and limits', () => {
    it('pushes a top-level filter', () => {
      expect(buildServerArgs(price().eq(1.5), undefined, undefined, CONVENTION)).toEqual(['where: { price: { _eq: 1.5 } }']);
    });

    it('pushes a nested filter as nested objects', () => {
      expect(buildServerArgs(name().eq('Acme'), undefined, undefined, CONVENTION))
        .toEqual(['where: { account: { name: { _eq: "Acme" } } }']);
    });

    it('pushes a nested sort as nested objects', () => {
      expect(buildServerArgs(undefined, [name().ascending()], undefined, CONVENTION))
        .toEqual(['order_by: [{ account: { name: asc_nulls_first } }]']);
    });

    it('pushes a string prefix as like', () => {
      expect(buildServerArgs(name().startsWith('Ac'), undefined, undefined, CONVENTION))
        .toEqual(['where: { account: { name: { _like: "Ac%" } } }']);
    });

    it('pushes a limit', () => {
      expect(buildServerArgs(undefined, undefined, 5, CONVENTION)).toEqual(['limit: 5']);
    });

    it('needs no convention when there is nothing to push', () => {
      expect(buildServerArgs(undefined, undefined, undefined, undefined)).toEqual([]);
    });

    it.each([
      ['a filter', () => buildServerArgs(price().eq(1.5), undefined, undefined, undefined)],
      ['a sort', () => buildServerArgs(undefined, [price().ascending()], undefined, undefined)],
      ['a limit', () => buildServerArgs(undefined, undefined, 5, undefined)],
    ])('fails to push %s without a filter convention', (_what, push) => {
      expect(push).toThrow(GraphQLPushdownError);
      expect(push).toThrow(/no filter convention/);
    });

    it('fails an or with an unpushable side rather than narrowing', () => {
      const op = new LogicalOperation(price().eq(2.0), LogicalOperator.OR, fieldComparedToField());
      expect(() => buildServerArgs(op, undefined, undefined, CONVENTION)).toThrow(GraphQLPushdownError);
    });

    it('fails an and with an unpushable side', () => {
      const op = price().eq(2.0).and(fieldComparedToField());
      expect(() => buildServerArgs(op, undefined, undefined, CONVENTION)).toThrow(GraphQLPushdownError);
    });
  });
  describe('strict mode', () => {
    it('fails on a column expression it cannot compute rather than dropping it', () => {
      const rank = new WindowFunctionOperation(price().cwj(), WindowFunction.RANK, 'Rank');
      expect(() => buildFieldsStr([rank])).toThrow(GraphQLUnsupportedError);
      expect(() => buildFieldsStr([rank])).toThrow(/WindowFunctionOperation/);
    });

    it('selects nested fields inside their parents', () => {
      expect(buildFieldsStr([name(), price(), projectsName()])).toBe('account { name } price projects { name }');
    });
  });
  describe('to-many relations', () => {
    it('expands to a row per child', () => {
      expect(flattenRows({ name: 'Bob', projects: [{ name: 'Alpha' }, { name: 'Beta' }] })).toEqual([
        { name: 'Bob', 'projects.name': 'Alpha' },
        { name: 'Bob', 'projects.name': 'Beta' },
      ]);
    });

    it('keeps the parent without the fields when there are no children', () => {
      expect(flattenRows({ name: 'Alice', projects: [] })).toEqual([{ name: 'Alice' }]);
    });

    it('pushes a to-many filter as a nested object without the marker', () => {
      expect(buildServerArgs(projectsName().eq('Alpha'), undefined, undefined, CONVENTION))
        .toEqual(['where: { projects: { name: { _eq: "Alpha" } } }']);
    });

    it('does not push a sort on a to-many relation', () => {
      expect(() => buildServerArgs(undefined, [projectsName().ascending()], undefined, CONVENTION))
        .toThrow(/to-many/);
    });

    it('fails filtering and selecting the same to-many relation', () => {
      expect(() => checkExpansion(projectsName().eq('Alpha'), [projectsName()], undefined))
        .toThrow(/same to-many relation/);
    });

    it('fails a limit on rows expanded by a to-many relation', () => {
      expect(() => checkExpansion(undefined, [projectsName()], 5)).toThrow(/limit/);
    });

    it('sorts expanded rows after expansion', () => {
      const rows = [{ 'projects.name': 'Beta', name: 'Bob' }, { 'projects.name': 'Alpha', name: 'Bob' }];
      expect(sortExpanded(rows, [projectsName().ascending()]).map(r => r['projects.name'])).toEqual(['Alpha', 'Beta']);
    });
  });
  describe('filtering a relation', () => {
    const filteredProjectsName = (filters: Record<string, unknown>) =>
      new StringAttribute('Project Name', formatPathSegment('projects', true, filters) + '.name', 'STRING', new Table('employees', []));

    it('sends a filtered to-many relation a where argument', () => {
      expect(buildFieldsStr([filteredProjectsName({ code: 'ALPHA' })], CONVENTION))
        .toBe('projects(where: { code: { _eq: "ALPHA" } }) { name }');
    });

    it('ands several filters on a relation', () => {
      expect(buildFieldsStr([filteredProjectsName({ code: 'ALPHA', name: 'Alpha Initiative' })], CONVENTION))
        .toBe('projects(where: { _and: [{ code: { _eq: "ALPHA" } }, { name: { _eq: "Alpha Initiative" } }] }) { name }');
    });

    it('fails to filter a to-one relation, which takes no arguments on a server', () => {
      const attr = new StringAttribute('Account Name', formatPathSegment('account', false, { name: 'Acme' }) + '.name', 'STRING', new Table('trades', []));
      expect(() => buildFieldsStr([attr], CONVENTION)).toThrow(GraphQLPushdownError);
      expect(() => buildFieldsStr([attr], CONVENTION)).toThrow(/to-one relation account/);
    });

    it('fails to filter a relation without a filter convention', () => {
      expect(() => buildFieldsStr([filteredProjectsName({ code: 'ALPHA' })], undefined)).toThrow(/no filter convention/);
    });

    it('fails when one relation is selected with different filters', () => {
      const columns = [filteredProjectsName({ code: 'ALPHA' }), filteredProjectsName({ code: 'BETA' })];
      expect(() => buildFieldsStr(columns, CONVENTION)).toThrow(/different filters/);
    });

    it('sends the dates a relation is read at as its arguments', () => {
      const dated = (date: string) => new StringAttribute('Account Name',
        formatPathSegment('account', false, {}, { asOf: date }) + '.name', 'STRING', new Table('trades', []));
      expect(buildFieldsStr([dated('2021-06-01T00:00:00')], CONVENTION)).toBe('account(asOf: "2021-06-01T00:00:00") { name }');
      const filtered = new StringAttribute('Project Name',
        formatPathSegment('projects', true, { code: 'ALPHA' }, { asOf: '2021-06-01' }) + '.name', 'STRING', new Table('employees', []));
      expect(buildFieldsStr([filtered], CONVENTION))
        .toBe('projects(asOf: "2021-06-01", where: { code: { _eq: "ALPHA" } }) { name }');
    });

    it('fails when one relation is selected at different dates', () => {
      const dated = (date: string) => new StringAttribute('Account Name',
        formatPathSegment('account', false, {}, { asOf: date }) + '.name', 'STRING', new Table('trades', []));
      expect(() => buildFieldsStr([dated('2021-06-01'), dated('2022-06-01')], CONVENTION)).toThrow(/different dates/);
    });
  });
});

/**
 * constant() selects a fixed value next to the columns. Its rows, names, SQL and errors are specced (constant_string_column, constant_number_and_boolean_columns ...),
 * and the specs run on GraphQL too: what is left is the refusal of a GraphQL query of only constants.
 */
describe('constant columns', () => {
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
});

/** distinct() returns each row once. Mirrors TestDistinct in the Python project and its companies specs. */
describe('distinct', () => {
  type Case = [string, (f: CompanyFinder) => ReturnType<CompanyFinder['findAll']>, unknown[][]];
  const cases: Case[] = [
    ['distinct removes repeated rows', f => f.findAll([f.category()]).distinct().orderBy(f.category().ascending()),
      [['Finance'], ['Manufacturing'], ['Technology']]],
    ['without distinct rows repeat', f => f.findAll([f.category()]).orderBy(f.category().ascending()),
      [['Finance'], ['Finance'], ['Manufacturing'], ['Technology'], ['Technology']]],
    ['distinct keeps rows that differ in any column', f => f.findAll([f.category(), f.name()]).distinct()
      .orderBy(f.category().ascending(), f.name().ascending()).limit(3),
      [['Finance', 'Delta Ltd'], ['Finance', 'Gamma LLC'], ['Manufacturing', 'Acme Industries']]],
    ['distinct with a filter', f => f.findAll([f.category()], f.name().startsWith('Acme')).distinct()
      .orderBy(f.category().ascending()), [['Manufacturing'], ['Technology']]],
    ['distinct applies before the limit', f => f.findAll([f.category()]).distinct()
      .orderBy(f.category().ascending()).limit(2), [['Finance'], ['Manufacturing']]],
  ];
  describe('against GraphQL', () => {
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
    afterAll(() => { clearRunner(); server.close(); });

    for (const [name, query, expected] of cases) {
      it(name, async () => {
        // the same query on the GraphQL finder, whose classes mirror the SQL ones
        const result = query(new GraphQLCompanyFinder(endpoint) as unknown as CompanyFinder);
        expect(await result.toRows()).toEqual(expected);
      });
    }
  });
});

/**
 * isIn / isNotIn filters, against DuckDB and against the GraphQL mock server. Mirrors
 * datafinder_duckdb/tests/test_is_in_e2e.py and the Python companies is_in specs.
 */
describe('isIn and isNotIn', () => {
  const name = new StringAttribute('First Name', 'first_name', 'VARCHAR', new Table('people', []));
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
});
