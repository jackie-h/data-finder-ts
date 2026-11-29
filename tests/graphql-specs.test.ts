/**
 * Runs the shared specs against the GraphQL backend, in strict mode, using a mock server seeded from the
 * example CSV files. Mirrors datafinder_graphql/tests/test_specs_graphql.py from the Python project.
 *
 * Each scenario is a GraphQL mapping (whose finders tests/generated_graphql/ holds), the data the specs were
 * written against, and the specs to run. An expectation that does not apply to GraphQL carries a
 * `skipGraphql` reason in the spec itself. One that needs the result computed on the client (an aggregate,
 * a function, a window) is skipped when the runner reports it cannot.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type * as http from 'node:http';
import { GraphQLClientComputationError, GraphQLConnect } from '../src/datafinder/graphql-runner';
import { clearRunner, registerRunner } from '../src/datafinder/runner';
import { GraphQLEndpoint, GraphQLFilterConvention } from '../src/model/graphql_mapping';
import { csvTable, financeTables, startGraphQLServer, type GraphQLTable } from './csv-graphql-server';
import { runExpectation, type SpecCase } from './spec-harness';
import { SPEC_GROUPS as COMPANIES } from './generated_specs/cases/companies';
import { SPEC_GROUPS as COMPANIES_SCALAR } from './generated_specs/cases/companies-scalar';
import { SPEC_GROUPS as DIAMOND } from './generated_specs/cases/diamond';
import { SPEC_GROUPS as EMBEDDED } from './generated_specs/cases/embedded';
import { SPEC_GROUPS as FINANCE } from './generated_specs/cases/finance';
import { SPEC_GROUPS as FINANCE_GROUP_BY } from './generated_specs/cases/finance-group-by';
import { SPEC_GROUPS as FINANCE_NUMERIC } from './generated_specs/cases/finance-numeric';
import { SPEC_GROUPS as NULL_END } from './generated_specs/cases/null-end-milestoning';
import { SPEC_GROUPS as ORGCHART } from './generated_specs/cases/orgchart';
import { SPEC_GROUPS as ORGCHART_INHERITANCE } from './generated_specs/cases/orgchart-inheritance';
import { SPEC_GROUPS as POSITIONS } from './generated_specs/cases/positions';

const FILTER_CONVENTION = new GraphQLFilterConvention('where', 'order_by', 'limit');

// ---------------------------------------------------------------------------
// Data, shaped as GraphQL responses
// ---------------------------------------------------------------------------

const companies = (csvName: string) => (): Record<string, GraphQLTable> => ({
  companies: csvTable(csvName, { id: ['id', 'int'], name: 'name', category: 'category' }),
});

const positions = (): Record<string, GraphQLTable> => ({
  positions: csvTable('positions_date.csv', { id: ['id', 'int'], tradeDate: 'trade_date', npv: ['npv', 'float'] }),
});

const nullEndPrices = (): Record<string, GraphQLTable> => ({
  prices: csvTable('null_end_prices.csv', { symbol: 'sym', price: ['price', 'float'] },
    { _in_z: 'in_z', _out_z: 'out_z' }, { processingMilestoned: true }),
});

const diamond = (): Record<string, GraphQLTable> => ({
  items: csvTable('diamond_items.csv', {
    id: ['item_id', 'int'], createdAt: 'created_at', updatedAt: 'updated_at',
    version: ['version', 'int'], recordName: 'record_name' }),
});

const orgchart = (): Record<string, GraphQLTable> => {
  const employees = csvTable('employees.csv', { id: ['id', 'int'], name: 'name' }, { _manager_id: ['manager_id', 'int'] });
  employees.nested = { manager: { foreignKey: '_manager_id', versions: employees.rows } };
  return { employees };
};

const orgchartInheritance = (): Record<string, GraphQLTable> => {
  const employees = csvTable('employees_inheritance.csv', {
    id: ['emp_id', 'int'], firstName: 'first_name', lastName: 'last_name', email: 'email', department: 'department',
  }, { _manager_id: ['manager_id', 'int'] });
  const projects = csvTable('projects.csv', { id: ['project_id', 'int'], name: 'name', code: 'code' },
    { _assignee_id: ['assignee_id', 'int'] });
  // a to-many relation is a list on each parent
  for (const employee of employees.rows) {
    employee.projects = projects.rows.filter(p => p._assignee_id === employee.id);
  }
  employees.nested = { manager: { foreignKey: '_manager_id', versions: employees.rows } };
  projects.nested = { assignee: { foreignKey: '_assignee_id', versions: employees.rows } };
  return { employees, projects };
};

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

type SpecGroups = Record<string, { finder: string; cases: SpecCase<any>[] }>;

interface Scenario {
  id: string;
  /** Directory under tests/generated_graphql/ holding the mapping's finders. */
  mapping: string;
  tables: () => Record<string, GraphQLTable>;
  /** The spec groups to run, from a spec module's SPEC_GROUPS. */
  specs: [groups: SpecGroups, names: string[]][];
}

const SCENARIOS: Scenario[] = [
  { id: 'finance', mapping: 'finance', tables: financeTables, specs: [[FINANCE, [
    'account', 'trade', 'contractual_position', 'trade_multi_hop', 'trade_exists', 'trade_or', 'trade_is_none',
    'trade_navigation_date', 'trade_one_way_association', 'branch', 'branch_exists', 'desk_exists', 'account_position_exists',
    'position_desk_exists', 'trade_to_many_exists']]] },
  { id: 'finance_group_by', mapping: 'finance',
    tables: () => financeTables('finance_accounts_group_by.csv', 'finance_trades_group_by.csv'),
    specs: [[FINANCE_GROUP_BY, ['trade_group_by']]] },
  { id: 'finance_numeric', mapping: 'finance',
    tables: () => financeTables('finance_accounts_numeric.csv', 'finance_trades_numeric.csv'),
    specs: [[FINANCE_NUMERIC, ['trade_numeric']]] },
  { id: 'finance_embedded', mapping: 'finance',
    tables: () => financeTables('finance_accounts_embedded.csv', 'finance_trades_embedded.csv', 'finance_branches_embedded.csv'),
    specs: [[EMBEDDED, ['embedded_trade']]] },
  { id: 'companies', mapping: 'companies', tables: companies('companies.csv'),
    specs: [[COMPANIES, ['company']]] },
  { id: 'companies_scalar', mapping: 'companies', tables: companies('companies_scalar.csv'),
    specs: [[COMPANIES_SCALAR, ['companies_string_scalar']]] },
  { id: 'positions', mapping: 'positions', tables: positions,
    specs: [[POSITIONS, ['position_date']]] },
  { id: 'null_end', mapping: 'null_end_milestoning', tables: nullEndPrices,
    specs: [[NULL_END, ['null_end_price']]] },
  { id: 'diamond', mapping: 'diamond', tables: diamond,
    specs: [[DIAMOND, ['diamond']]] },
  { id: 'orgchart', mapping: 'orgchart', tables: orgchart,
    specs: [[ORGCHART, ['orgchart']]] },
  { id: 'orgchart_inheritance', mapping: 'orgchart_inheritance', tables: orgchartInheritance,
    specs: [[ORGCHART_INHERITANCE, ['employee_inheritance', 'project']]] },
];

for (const scenario of SCENARIOS) {
  describe(scenario.id, () => {
    let server: http.Server;
    let endpoint: GraphQLEndpoint;

    beforeAll(async () => {
      let url: string;
      ({ server, url } = await startGraphQLServer(scenario.tables()));
      endpoint = new GraphQLEndpoint(url, FILTER_CONVENTION);
    });

    afterAll(() => { server.close(); });

    for (const [groups, names] of scenario.specs) {
      for (const name of names) {
        const { finder, cases } = groups[name];
        describe(name, () => {
          for (const c of cases) {
            it.skipIf(c.expected.skipGraphql !== undefined || c.expected.skip !== undefined)(c.name, async ctx => {
              const module = await import(`./generated_graphql/${scenario.mapping}/${finder}.ts`);
              const runner = new GraphQLConnect();
              registerRunner(runner);
              try {
                await runExpectation(c.query(new module[finder](endpoint)), runner, c.expected, 'graphql');
              } catch (e) {
                if (e instanceof GraphQLClientComputationError) return ctx.skip();
                throw e;
              } finally {
                clearRunner();
              }
            });
          }
        });
      }
    }
  });
}

it('has a spec group for every scenario entry', () => {
  for (const scenario of SCENARIOS) {
    for (const [groups, names] of scenario.specs) {
      for (const name of names) expect(groups[name], `${scenario.id}: ${name}`).toBeDefined();
    }
  }
});
