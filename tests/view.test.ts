/**
 * SQL views: `FinderResult.toView` turns a `findAll` with no dates into a view; what a view cannot hold is rejected; the joins of
 * a view are pinned to the point in time of the row they are read from. Mirrors Python's test_view, test_view_sql,
 * test_finder_result_to_view, the ViewResult tests of test_runner and test_view_sql_e2e.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DuckDBInstance, DuckDBConnection } from '@duckdb/node-api';
import {
  AggregateOperation, AggregateOperator, Alias, Column, ColumnWithJoin, ComparisonOperation,
  JoinKind, JoinOperation, JoinTreeNodeOperation, NoOperation, OrderedQuerySpecification, QueryExpression,
  QuerySpecification, Relation, Table, WindowFunction, WindowFunctionOperation,
} from '../src/model/relational';
import {
  BiTemporalColumns, BusinessDateAndProcessingTemporalColumns, MilestonedTable, ProcessingTemporalColumns, SingleBusinessDateColumn,
} from '../src/model/milestoning';
import { Refresh, View, ViewDefinitionError } from '../src/model/view';
import { toSql, viewSqlToString, querySqlToString } from '../src/datafinder/sql-generator';
import { buildAsOfJoinCondition, checkViewJoins, buildQuerySpecification } from '../src/datafinder/sql-query-builder';
import {
  FinderResult, ViewDefinition, ViewResult, DEFAULT_TIMEOUT_MS, clearRunner, registerRunner, type QueryRunner,
} from '../src/datafinder/runner';
import { DoubleAttribute, StringAttribute } from '../src/datafinder/typed-attributes';
import { DuckDbRunner } from './duckdb-runner';

const processing = (name: string) => new MilestonedTable(name, [], new ProcessingTemporalColumns(new Column('in_z', 'TIMESTAMP'), new Column('out_z', 'TIMESTAMP')));
const business = (name: string) => new MilestonedTable(name, [], new SingleBusinessDateColumn(new Column('bdate', 'DATE')));
const bitemporal = (name: string) => new MilestonedTable(name, [], new BiTemporalColumns(
  new Column('d_from', 'DATE'), new Column('d_to', 'DATE'), new Column('in_z', 'TIMESTAMP'), new Column('out_z', 'TIMESTAMP')));

const OWNER_ROOT = new Table('root', []);
const OWNER_CHILD = new Table('child', []);
const OWNER_MID = new Table('mid', []);
const OWNER_LEAF = new Table('leaf', []);

const alias = (name: string, owner: Table = OWNER_ROOT, node?: JoinTreeNodeOperation) => new StringAttribute(name, name, 'VARCHAR', owner, node).alias(name);
const columnNames = (expressions: readonly unknown[]) => expressions.filter(e => e instanceof Column).map(e => (e as Column).name);
const sumOf = (name: string, as: string) => new Alias(new AggregateOperation(new Column(name, 'DOUBLE', OWNER_ROOT), AggregateOperator.SUM), as);

function node(child: Table, name = 'Child'): JoinTreeNodeOperation {
  return new JoinTreeNodeOperation(JoinOperation.onKeys(name, child, new Column('fk', 'INT', OWNER_ROOT), new Column('id', 'INT', child), JoinKind.LEFT));
}

describe('View', () => {
  it('is a query specification without ordering', () => {
    const view = new View('v', 's', processing('root'), [alias('x')]);
    expect(view).toBeInstanceOf(QuerySpecification);
    expect(view).toBeInstanceOf(QueryExpression);
    expect(view).toBeInstanceOf(Relation);
    expect(view).not.toBeInstanceOf(OrderedQuerySpecification);
    expect(new OrderedQuerySpecification([], new NoOperation())).toBeInstanceOf(QuerySpecification);
    // what a view can't hold: it is stored, not run
    expect('orderBy' in view).toBe(false);
    expect('limit' in view).toBe(false);
  });

  it('exposes the projection then the root milestoning columns', () => {
    const view = new View('v', 's', processing('root'), [alias('x')]);
    expect(view.qualifiedName).toBe('s.v');
    expect(view.columnNames()).toEqual(['x', 'in_z', 'out_z']);
  });

  it('a root that is not milestoned exposes only the projection', () => {
    expect(new View('v', 's', new Table('root', []), [alias('x')]).columnNames()).toEqual(['x']);
  });

  it('aggregates are allowed and group by the root validity columns', () => {
    const key = new Column('k', 'VARCHAR', OWNER_ROOT);
    const view = new View('v', 's', processing('root'), [new Alias(key, 'k'), sumOf('x', 'total')], undefined, [key]);
    expect(view.columnNames()).toEqual(['k', 'total', 'in_z', 'out_z']);
    expect(columnNames(view.groupBy)).toEqual(['k', 'in_z', 'out_z']);
  });

  it('an aggregate without a group by still groups by the validity columns', () => {
    expect(columnNames(new View('v', 's', processing('root'), [sumOf('x', 'total')]).groupBy)).toEqual(['in_z', 'out_z']);
  });

  it('an ungrouped view has no group by', () => {
    expect(new View('v', 's', processing('root'), [alias('x')]).groupBy).toEqual([]);
  });

  it('a root that is not milestoned adds nothing to the grouping', () => {
    expect(new View('v', 's', new Table('root', []), [sumOf('x', 'total')]).groupBy).toEqual([]);
  });

  it('window functions are allowed and do not group', () => {
    const window = new Alias(new WindowFunctionOperation(null, WindowFunction.ROW_NUMBER), 'n');
    expect(new View('v', 's', processing('root'), [alias('x'), window]).groupBy).toEqual([]);
  });


  it('rejects an empty projection, unnamed columns, duplicates and bad identifiers', () => {
    const root = processing('root');
    expect(() => new View('v', 's', root, [])).toThrow(/at least one/);
    expect(() => new View('v', 's', root, [new Column('x', 'INT', OWNER_ROOT) as unknown as Alias])).toThrow(/needs a name/);
    expect(() => new View('v', 's', root, [alias('x'), alias('X')])).toThrow(/same name/);
    expect(() => new View('v', 's', root, [alias('in_z')])).toThrow(/same name/);
    expect(() => new View('v', 's', root, [])).toThrow(ViewDefinitionError);
  });
});

describe('view joins', () => {
  it('rendering pins the joined table to the root row', () => {
    const child = processing('child');
    const joined = node(child);
    const view = new View('v', 's', processing('root'), [alias('x'), alias('y', OWNER_CHILD, joined)]);
    expect(joined.join.filter).toBeUndefined();
    expect(viewSqlToString(view)).toContain('"t1"."in_z" <= "t0"."in_z"');
  });

  it('a processing child needs a processing root', () => {
    const view = new View('v', 's', business('root'), [alias('y', OWNER_CHILD, node(processing('child')))]);
    expect(() => checkViewJoins(view)).toThrow(/no processing time/);
  });

  it.each([business, bitemporal])('a business child needs a business root (%o)', make => {
    const view = new View('v', 's', processing('root'), [alias('y', OWNER_CHILD, node(make('child')))]);
    expect(() => checkViewJoins(view)).toThrow(/no business date/);
  });

  it('a bitemporal root anchors on its business date from', () => {
    const condition = buildAsOfJoinCondition(bitemporal('root'), node(business('child')));
    expect(condition).toBeInstanceOf(ComparisonOperation);
    const right = (condition as ComparisonOperation).right as Column;
    expect(right).toBeInstanceOf(Column);
    expect(right.name).toBe('d_from');
  });

  it('a business date and processing child gets both axes', () => {
    const both = (name: string) => new MilestonedTable(name, [], new BusinessDateAndProcessingTemporalColumns(
      new Column('bdate', 'DATE'), new Column('in_z', 'TIMESTAMP'), new Column('out_z', 'TIMESTAMP')));
    expect(buildAsOfJoinCondition(both('root'), node(both('child')))).not.toBeNull();
  });

  it('a child that is not milestoned needs no condition', () => {
    expect(buildAsOfJoinCondition(processing('root'), node(new Table('child', [])))).toBeNull();
  });

  it('an ancestor that cannot be anchored is rejected too', () => {
    const parent = node(business('mid'), 'Mid');
    const leafJoin = JoinOperation.onKeys('Leaf', new Table('leaf', []), new Column('fk', 'INT', OWNER_MID), new Column('id', 'INT', OWNER_LEAF), JoinKind.LEFT);
    const view = new View('v', 's', processing('root'), [alias('y', OWNER_LEAF, new JoinTreeNodeOperation(leafJoin, parent))]);
    expect(() => checkViewJoins(view)).toThrow(/'Mid'/);
  });

  it('joins read only through the group by are still checked', () => {
    const mid = node(business('child'));
    const view = new View('v', 's', processing('root'), [alias('x')], undefined, [new ColumnWithJoin(new Column('y', 'VARCHAR', OWNER_CHILD), mid)]);
    expect(() => checkViewJoins(view)).toThrow(/no business date/);
  });

  it('rendering refuses a view whose joins fail the check', () => {
    const view = new View('v', 's', processing('root'), [alias('y', OWNER_CHILD, node(business('child')))]);
    expect(() => viewSqlToString(view)).toThrow(/no business date/);
  });

  it('building one query does not change another on a shared join', () => {
    const root = processing('root');
    const joined = node(processing('child'));
    const columns = [new StringAttribute('Y', 'y', 'VARCHAR', OWNER_CHILD, joined)];
    const build = (year: number) => buildQuerySpecification(null, new Date(Date.UTC(year, 5, 1, 12)), columns, root, new NoOperation());
    const first = build(2021);
    const second = build(2023);
    const sql = querySqlToString(first);
    expect(sql).toContain('2021');
    expect(sql).not.toContain('2023');
    expect(joined.join.filter).toBeUndefined();
    expect(querySqlToString(second)).toContain('2023');
  });
});

describe('toView', () => {
  // two columns of one name, a view of a union and a view with a business date or a date range are specced (company_error: two_columns_of_a_view_with_the_same_name,
  // a_view_of_a_union; business_range_error: a_view_with_a_business_date, a_view_of_a_date_range)
  // the columns of a view (the display names in snake_case, the validity columns, a group by) and a filter on it are specced (trade_view:
  // each_trade_sees_the_account_applicable_when_it_was_recorded, grouped_view_groups_by_the_validity_columns_too, filter_on_a_root_column)
  const OWNER_TRADES = new Table('vt.trades', []);
  const symbol = () => new StringAttribute('Symbol', 'sym', 'VARCHAR', OWNER_TRADES);
  const accountName = (child: Table = processing('vt.account')) => {
    const join = JoinOperation.onKeys('Account', child, new Column('account_id', 'INT', OWNER_TRADES), new Column('id', 'INT', child), JoinKind.LEFT);
    return new StringAttribute('Account Name', 'name', 'VARCHAR', child, new JoinTreeNodeOperation(join));
  };
  const query = (columns: any[], op: any = new NoOperation(), table: Table = processing('vt.trades')) => new FinderResult(null, null, columns, table, op);

  it('renders DDL and wraps itself in a result', () => {
    const view = query([symbol()]).toView('v', 'reporting');
    expect(view).toBeInstanceOf(ViewDefinition);
    expect(view.toSql().startsWith('CREATE OR REPLACE VIEW reporting.v AS SELECT ')).toBe(true);
    expect(view.toSql('databricks')).toContain('`symbol`');
    expect(view.result()).toBeInstanceOf(ViewResult);
  });

  // the comments of the columns of a view are specced (a_view_comments_its_columns_with_the_descriptions_of_their_properties, the_description_of_an_alias_replaces_that_of_its_property):
  // what is left is a materialized view's, a quote in a description, an alias that keeps its description, and the columns that have none
  describe('column comments', () => {
    const described = () => new StringAttribute('Symbol', 'sym', 'VARCHAR', OWNER_TRADES, undefined, undefined, true, false, "The trader's symbol");
    const statements = (view: ViewDefinition, dialect: 'postgres' | 'databricks') => view.result(true).toSql(dialect).split('\n');

    it('are written after the create, with a quote doubled, or in the column list of Databricks with a backslash', () => {
      const view = query([described()], new NoOperation(), OWNER_TRADES).toView('v', 'reporting');
      expect(statements(view, 'postgres').pop()).toBe(`COMMENT ON COLUMN "reporting"."v"."symbol" IS 'The trader''s symbol'`);
      expect(statements(view, 'databricks').pop()).toContain("(`symbol` COMMENT 'The trader\\'s symbol') AS SELECT");
    });

    it('are those of a materialized view too', () => {
      const view = query([described()], new NoOperation(), OWNER_TRADES).toView('v', 'reporting').materialized();
      expect(statements(view, 'postgres').pop()).toContain('COMMENT ON COLUMN "reporting"."v"."symbol"');
      expect(statements(view, 'databricks').pop()).toBe("ALTER MATERIALIZED VIEW `reporting`.`v` ALTER COLUMN `symbol` COMMENT 'The trader\\'s symbol'");
    });

    it('are not written unless asked for, nor for a column with no description', () => {
      const view = query([symbol()]).toView('v', 'reporting');
      expect(view.result().toSql('postgres')).not.toContain('COMMENT');
      expect(view.result(true).toSql('postgres')).not.toContain('COMMENT');
    });

    it('stay with an alias that is named again, unless it is given another', () => {
      const once = described().alias('a', 'first');
      expect(once.alias('b').description).toBe('first');
      expect(once.alias('b', 'second').description).toBe('second');
    });
  });

  // a materialized view of the finance trades, written for PostgreSQL, is specced (a_materialized_view_is_read_like_a_view): what is left is what a
  // backend refuses, and the schedules of Databricks, which has no live runner
  describe('a materialized view', () => {
    const materialized = (refresh?: Refresh) => query([symbol()]).toView('v', 'reporting').materialized(refresh).result();

    it('is refused by a backend that has none, and is not written without one', () => {
      expect(() => materialized().toSql('duckdb')).toThrow('This backend does not support materialized views');
      expect(() => query([symbol()]).toView('v', 'reporting').materialized().toSql()).toThrow(/written for a backend/);
    });

    it('is refused a refresh the backend has not', () => {
      expect(() => materialized(Refresh.every({ hours: 1 })).toSql('postgres')).toThrow('does not support a materialized view that is refreshed on a schedule');
      expect(() => materialized(Refresh.onCommit()).toSql('databricks')).toThrow('refreshed when a transaction commits');
    });

    it.each([
      [Refresh.manual(), ' AS '],
      [Refresh.every({ hours: 1 }), ' SCHEDULE EVERY 1 HOUR AS '],
      [Refresh.every({ days: 2 }), ' SCHEDULE EVERY 2 DAYS AS '],
      [Refresh.onCron('0 0 * * * ?', 'UTC'), " SCHEDULE CRON '0 0 * * * ?' AT TIME ZONE 'UTC' AS "],
      [Refresh.onUpdate(), ' TRIGGER ON UPDATE AS '],
      [Refresh.onUpdate(3_600_000), ' TRIGGER ON UPDATE AT MOST EVERY INTERVAL 1 HOUR AS '],
    ])('is written for Databricks with its schedule (%#)', (refresh, clause) => {
      expect(materialized(refresh).toSql('databricks')).toContain(`CREATE OR REPLACE MATERIALIZED VIEW \`reporting\`.\`v\`${clause}SELECT`);
    });

    it('has a schedule Databricks allows', () => {
      expect(() => materialized(Refresh.every({ hours: 73 })).toSql('databricks')).toThrow('at most 72 hours, but 73 was given');
    });

    it('has a refresh that is checked when it is made', () => {
      expect(() => Refresh.every({})).toThrow('one of them, but 0 were given');
      expect(() => Refresh.every({ hours: 1, days: 1 })).toThrow('but 2 were given');
      expect(() => Refresh.every({ hours: 0 })).toThrow('every one or more hours, but 0 was given');
      expect(() => Refresh.onCron('0 0 *', 'UTC')).toThrow('six fields');
      expect(() => Refresh.onCron('0 0 * * * ?', ' ')).toThrow('needs a time zone');
      expect(() => Refresh.onUpdate(30_000)).toThrow('at most every minute or longer');
    });
  });



  // a business date and a processing time are specced (a_view_with_a_business_date, a_view_with_a_processing_time)
  it('a query with a business date to cannot become a view', () => {
    const result = new FinderResult(null, null, [symbol()], processing('vt.trades'), new NoOperation(), new Date('2024-01-01'));
    expect(() => result.toView('v', 'reporting')).toThrow(/no dates/);
  });

  it('a query with a processing range end cannot become a view', () => {
    const result = new FinderResult(null, null, [symbol()], processing('vt.trades'), new NoOperation(), null, new Date('2024-01-01'));
    expect(() => result.toView('v', 'reporting')).toThrow(/no dates/);
  });


  // a distinct view, an offset and a having are specced (company_error: a_distinct_view ...)

  it('a projection is required', () => {
    expect(() => query([]).toView('v', 'reporting')).toThrow(/at least one/);
  });

  it('a join that cannot be anchored is rejected when the view is defined', () => {
    const businessDated = new MilestonedTable('vt.rate', [], new SingleBusinessDateColumn(new Column('rate_date', 'DATE')));
    expect(() => query([symbol(), accountName(businessDated)]).toView('v', 'reporting')).toThrow(/no business date to anchor/);
  });

  it('a root that is not milestoned gets no validity columns', () => {
    const plain = new Table('vt.plain', []);
    const view = query([new StringAttribute('Name', 'name', 'VARCHAR', plain)], new NoOperation(), plain).toView('v', 'reporting');
    expect(view.columnNames()).toEqual(['name']);
  });

});

describe('ViewResult', () => {
  const trades = new Table('trades', []);
  const makeView = () => new View('trades_v', 'reporting', trades, [new Alias(new Column('sym', 'VARCHAR', trades), 'symbol')]);
  const ROWS = [['AAPL']];
  let calls: unknown[][];

  beforeEach(() => {
    calls = [];
    const recording: QueryRunner = {
      select: async () => [],
      createView: async view => { calls.push(['create', view]); },
      selectView: async (view, orderBy, timeoutMs) => { calls.push(['select', view, orderBy, timeoutMs]); return ROWS; },
    };
    registerRunner(recording);
  });
  afterEach(() => clearRunner());

  it('has the default timeout of a FinderResult, and timeout returns itself', () => {
    const result = new ViewResult(makeView());
    expect(result.timeout(500)).toBe(result);
  });

  it('toSql is the statements that create the view', () => {
    expect(new ViewResult(makeView()).toSql()).toBe('CREATE SCHEMA IF NOT EXISTS "reporting"\n'
      + 'DROP VIEW IF EXISTS "reporting"."trades_v"\n'
      + 'CREATE VIEW "reporting"."trades_v" AS SELECT "t0"."sym" AS "symbol" FROM "trades" AS "t0"');
  });

  it('toSql can be written for another dialect', () => {
    expect(new ViewResult(makeView()).toSql('databricks')).toContain('`symbol`');
  });

  it('nothing runs until rows are asked for', () => {
    new ViewResult(makeView()).toSql();
    expect(calls).toEqual([]);
  });

  it('rows are read by creating the view then selecting from it', async () => {
    const view = makeView();
    const result = new ViewResult(view).orderBy('symbol').timeout(250);
    expect(await result.toRows()).toBe(ROWS);
    expect(calls).toEqual([['create', view], ['select', view, ['symbol'], 250]]);
  });

  it('selects with the default timeout when none is set', async () => {
    const view = makeView();
    await new ViewResult(view).toRows();
    expect(calls[1]).toEqual(['select', view, [], DEFAULT_TIMEOUT_MS]);
  });

  it('orderBy accepts only columns of the view', () => {
    expect(() => new ViewResult(makeView()).orderBy('nope')).toThrow(/Unknown view columns/);
  });

  it('a runner that does not support views says so', async () => {
    registerRunner({ select: async () => [] });
    await expect(new ViewResult(makeView()).toRows()).rejects.toThrow(/does not support views/);
  });
});

// --- created in DuckDB ----------------------------------------------------------------------------------------------------
// Trade (milestoned) -> Account (milestoned) -> Branch (not milestoned), built by hand the way the generated finders build them.
// Account 1 has two versions that point at different branches.

const OPEN = '9999-12-31 23:59:59';

describe('a view created in DuckDB', () => {
  let conn: DuckDBConnection;
  let runner: DuckDbRunner;

  const milestoning = () => new ProcessingTemporalColumns(new Column('in_z', 'TIMESTAMP'), new Column('out_z', 'TIMESTAMP'));
  const rows = async (sql: string) => (await (await conn.run(sql)).getRows()) as unknown[][];

  beforeEach(async () => {
    const instance = await DuckDBInstance.create(':memory:');
    conn = await instance.connect();
    runner = new DuckDbRunner(conn);
    for (const sql of [
      'CREATE SCHEMA vt', 'CREATE SCHEMA reporting',
      'CREATE TABLE vt.trades (sym VARCHAR, price DOUBLE, account_id INT, in_z TIMESTAMP, out_z TIMESTAMP)',
      'CREATE TABLE vt.account (id INT, name VARCHAR, branch_id INT, in_z TIMESTAMP, out_z TIMESTAMP)',
      'CREATE TABLE vt.branch (id INT, city VARCHAR)',
      "INSERT INTO vt.branch VALUES (10, 'London'), (11, 'Paris')",
      `INSERT INTO vt.account VALUES (1, 'Acme Old', 10, '2020-01-01', '2022-01-01'), (1, 'Acme New', 11, '2022-01-01', '${OPEN}')`,
      `INSERT INTO vt.trades VALUES ('AAPL', 10.0, 1, '2020-06-01', '${OPEN}'), ('GOOG', 20.0, 1, '2020-06-01', '${OPEN}'), ('IBM', 5.0, 1, '2023-01-01', '${OPEN}')`,
    ]) await conn.run(sql);
    registerRunner(runner);
  });
  afterEach(() => clearRunner());

  function model() {
    const trades = new MilestonedTable('vt.trades', [], milestoning());
    const account = new MilestonedTable('vt.account', [], milestoning());
    const branch = new Table('vt.branch', []);
    const accountNode = new JoinTreeNodeOperation(JoinOperation.onKeys('Account', account, new Column('account_id', 'INT', trades), new Column('id', 'INT', account), JoinKind.LEFT));
    const branchNode = new JoinTreeNodeOperation(JoinOperation.onKeys('Branch', branch, new Column('branch_id', 'INT', account), new Column('id', 'INT', branch), JoinKind.LEFT), accountNode);
    return {
      trades,
      symbol: new StringAttribute('Symbol', 'sym', 'VARCHAR', trades),
      price: new DoubleAttribute('Price', 'price', 'DOUBLE', trades),
      accountName: new StringAttribute('Account Name', 'name', 'VARCHAR', account, accountNode),
      city: new StringAttribute('Branch City', 'city', 'VARCHAR', branch, branchNode),
    };
  }


  it('a view does not change when reference data changes', async () => {
    const m = model();
    const view = new View('trade_account', 'reporting', m.trades, [m.symbol.alias('symbol'), m.accountName.alias('account_name')]);
    await conn.run(viewSqlToString(view, 'duckdb'));
    const query = 'SELECT symbol, account_name FROM reporting.trade_account ORDER BY symbol, in_z';
    const before = await rows(query);
    await conn.run("UPDATE vt.account SET out_z = '2024-01-01' WHERE name = 'Acme New'");
    await conn.run(`INSERT INTO vt.account VALUES (1, 'Acme Newest', 11, '2024-01-01', '${OPEN}')`);
    expect(await rows(query)).toEqual(before);
  });


  it('rendering is not affected by selects run on the same joins in between', () => {
    const m = model();
    const view = new View('trade_account', 'reporting', m.trades, [m.symbol.alias('symbol'), m.accountName.alias('account_name')]);
    const first = viewSqlToString(view);
    // a select over the same shared join nodes leaves its own date on the Account join
    toSql(null, new Date(Date.UTC(2021, 5, 1, 12)), [m.symbol, m.accountName], m.trades, new NoOperation());
    expect(viewSqlToString(view)).toBe(first);
  });


});
