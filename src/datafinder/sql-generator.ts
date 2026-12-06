/** The entry points that write a query or a view as SQL: the query is planned (`sql-planner`), then written (`sql-strings`). */
import { Attribute, Comparand } from './attribute';
import { RelationalOperationElement, Operation, SortOperation, OrderedQuerySpecification, Relation } from '../model/relational';
import { View } from '../model/view';
import { DialectName, POSTGRES, SqlDialect, dialectOf } from './dialect';
import { requiredJoinNodes, joinFiltersOf, buildQuerySpecification, buildAsOfJoinCondition, checkViewJoins } from './sql-query-builder';
import { queryToString } from './sql-strings';
import { planQuery } from './sql-planner';

export function querySqlToString(query: OrderedQuerySpecification, dialect: DialectName | SqlDialect = 'postgres'): string {
  const target = dialectOf(dialect);
  // a dialect that translates is written as Postgres, and then translated
  const sql = queryToString(planQuery(query), target.translate === undefined ? target : POSTGRES);
  return target.translate === undefined ? sql : target.translate(sql);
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
export function viewSqlToString(view: View, dialect: DialectName | SqlDialect = 'postgres'): string {
  checkViewJoins(view);
  const joinFilters = joinFiltersOf(requiredJoinNodes([...view.columns, ...view.groupBy, view.filter]), node => buildAsOfJoinCondition(view.table, node));
  const query = new OrderedQuerySpecification(view.columns, view.filter, [], view.groupBy, undefined, view.table, joinFilters);
  return `CREATE OR REPLACE VIEW ${view.qualifiedName} AS ` + querySqlToString(query, dialect);
}


