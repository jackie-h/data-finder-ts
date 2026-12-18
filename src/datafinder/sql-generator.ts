/** The entry points that write a query or a view as SQL: the query is planned (`sql-planner`), then written (`sql-strings`). */
import { Attribute, Comparand } from './attribute';
import { RelationalOperationElement, Operation, SortOperation, OrderedQuerySpecification, Relation } from '../model/relational';
import { View } from '../model/view';
import { DialectName, SqlDialect, dialectOf } from './dialect';
import { requiredJoinNodes, joinFiltersOf, buildQuerySpecification, buildAsOfJoinCondition, checkViewJoins } from './sql-query-builder';
import { queryToString } from './sql-strings';
import { planQuery } from './sql-planner';

export function querySqlToString(query: OrderedQuerySpecification, dialect: DialectName | SqlDialect = 'postgres'): string {
  return queryToString(planQuery(query), dialectOf(dialect));
}

export function toSql(
  businessDate: Date | null,
  processingDatetime: Date | null,
  columns: (Attribute | RelationalOperationElement)[],
  table: Relation,
  op: RelationalOperationElement,
  orderBy: SortOperation[] = [],
  groupBy: Comparand[] = [],
  limit?: number,
  businessDateTo: Date | null = null,
  distinct: boolean = false,
  offset?: number,
  having?: Operation,
  dialect: DialectName | SqlDialect = 'postgres',
  processingDatetimeTo: Date | null = null,
): string {
  const query = buildQuerySpecification(businessDate, processingDatetime, columns, table, op, orderBy, groupBy, limit, businessDateTo, distinct, offset, having, processingDatetimeTo);
  return querySqlToString(query, dialect);
}

export { buildQuerySpecification };

// --- views ---------------------------------------------------------------------------------------------------------------

/**
 * `CREATE OR REPLACE VIEW` DDL for the view, in Postgres or the dialect given (e.g. 'databricks'). The view's join filters are
 * worked out here, immediately before rendering, and not when the view is built.
 */
/**
 * The statements a runner runs to create the view, in order and in the dialect's spelling: what makes its schema, and the view's own CREATE with its SELECT.
 * `createView` runs these, so what is recorded is what is run.
 */
export function viewStatements(view: View, dialect: DialectName | SqlDialect = 'postgres'): string[] {
  const d = dialectOf(dialect);
  const schema = d.quoteIdentifier(view.schema);
  const select = viewSqlToString(view, d).replace(/^CREATE OR REPLACE VIEW \S+ AS /, '');
  if (view.refresh !== undefined) {
    const { refresh } = view;
    if (d.refreshKinds === undefined || d.refreshKinds.length === 0 || d.createMaterializedView === undefined) throw new Error('This backend does not support materialized views');
    if (refresh.kind !== 'manual' && !d.refreshKinds.includes(refresh.kind)) {
      const when = { every: 'on a schedule', cron: 'on a cron schedule', on_update: 'when its tables change', on_commit: 'when a transaction commits' }[refresh.kind];
      throw new Error(`This backend does not support a materialized view that is refreshed ${when}`);
    }
    return [`CREATE SCHEMA IF NOT EXISTS ${schema}`, ...d.createMaterializedView(`${schema}.${d.quoteIdentifier(view.name)}`, select, refresh)];
  }
  return [`CREATE SCHEMA IF NOT EXISTS ${schema}`, ...d.createView(`${schema}.${d.quoteIdentifier(view.name)}`, select)];
}

export function viewSqlToString(view: View, dialect: DialectName | SqlDialect = 'postgres'): string {
  checkViewJoins(view);
  const joinFilters = joinFiltersOf(requiredJoinNodes([...view.columns, ...view.groupBy, view.filter]), node => buildAsOfJoinCondition(view.table, node));
  const query = new OrderedQuerySpecification(view.columns, view.filter, [], view.groupBy, undefined, view.table, joinFilters);
  return `CREATE OR REPLACE VIEW ${view.qualifiedName} AS ` + querySqlToString(query, dialect);
}


