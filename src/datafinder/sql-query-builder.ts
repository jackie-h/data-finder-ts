/**
 * The query as a class form: a `QuerySpecification` of the relational operations of `model/relational`, built from what a finder asked.
 *
 * It holds what the query reads and how: the milestoning predicates of each table, the joins and the steps of the join tree, the filters on a join, the
 * sub-selects, and the stages of distinct, sort, limit and offset. It writes no SQL: `sql-generator` turns the query into the string.
 */
import { Attribute, Comparand } from './attribute';
import { pyList, RelationalOperationElement, Operation, NoOperation, ConstantOperation, StringConstantOperation, IntegerConstantOperation, DoubleConstantOperation, DateConstantOperation, DateTimeConstantOperation, BooleanConstantOperation, Decimal, DecimalConstantOperation, LogicalOperation, LogicalOperator, ComparisonOperation, ComparisonOperator, IsNullOperation, IsNotNullOperation, InOperation, NotInOperation, NotOperation, AggregateOperation, AggregateOperator, ScalarFunctionOperation, DateExtractOperation, DateArithmeticOperation, DateDiffOperation, WindowFunction, WindowFunctionOperation, WindowSpecification, Column, ColumnWithJoin, Table, JoinOperation, JoinTreeNodeOperation, SortOperation, CountAllOperation, UnaryOperation, Alias, ExistsOperation, NotExistsOperation, QuerySpecification, OrderedQuerySpecification, RelationExistsOperation, JoinKind, BinaryOperation, CaseOperation, ConcatOperation, DateTruncOperation, CurrentDateOperation, CurrentTimestampOperation, ArithmeticOperation, IntervalOperation, IntervalConstantOperation, Relation, TableAlias, QueryExpression, UnionOperation, storesOf } from '../model/relational';
import { BusinessDateAndProcessingTemporalColumns, BusinessDateRangeColumns, type ProcessingRangeColumns, MilestoningColumns, SingleBusinessDateColumn, SingleProcessingDatetimeColumn, AsOf, hasProcessingRange, milestoningColumnsOf } from '../model/milestoning';
import { View, ViewDefinitionError } from '../model/view';
import { DateAttribute, DateTimeAttribute } from './typed-attributes';
import { StringFunctionOperation } from './scalar-functions';
import { toSnakeCase } from './naming';

export class TableAliasColumn extends RelationalOperationElement {
  constructor(readonly column: Column, readonly tableAlias: TableAlias) { super(); }
}

export function isCondition(op: unknown): boolean {
  return op instanceof ComparisonOperation || op instanceof LogicalOperation || op instanceof IsNullOperation
    || op instanceof IsNotNullOperation || op instanceof InOperation || op instanceof NotInOperation
    || op instanceof ExistsOperation || op instanceof NotExistsOperation || op instanceof RelationExistsOperation || op instanceof NotOperation;
}

export function embeddedOf(ref: Attribute | ColumnWithJoin): Attribute | ColumnWithJoin | undefined {
  return ref instanceof Attribute ? ref.embedded() : ref.embedded;
}

export function findColumn(operation: RelationalOperationElement): ColumnWithJoin {
  if (operation instanceof UnaryOperation) return findColumn(operation.element);
  if (operation instanceof ColumnWithJoin) return operation;
  if (operation instanceof Column) return new ColumnWithJoin(operation); // a column of a query a class is mapped to
  throw new TypeError('Cannot find ColumnWithJoin in: ' + operation.constructor.name);
}

export function openEndClause(
  endAttr: DateTimeAttribute | DateAttribute,
  value: Date,
  infiniteDatetime?: string,
): Operation {
  const gtOp = endAttr instanceof DateTimeAttribute ? endAttr.gt(value) : endAttr.gt(value);
  if (infiniteDatetime === undefined) {
    const colRef = new ColumnWithJoin(endAttr.column(), endAttr.parent());
    return new LogicalOperation(gtOp, LogicalOperator.OR, new IsNullOperation(colRef));
  }
  return gtOp;
}

/** The operations ANDed together left to right, ignoring the missing ones; null if there are none. */
export function andAll(ops: (Operation | null)[]): Operation | null {
  const present = ops.filter((op): op is Operation => op !== null);
  if (present.length === 0) return null;
  return present.slice(1).reduce<Operation>((left, right) => new LogicalOperation(left, LogicalOperator.AND, right), present[0]);
}

/** The table's processing range contains the processing time, or its processing snapshot column equals it. */
export function processingPredicate(
  mc: MilestoningColumns,
  processingDatetime: Date | null,
  joinNode?: JoinTreeNodeOperation,
): Operation | null {
  if (processingDatetime === null) return null;
  if (mc instanceof SingleProcessingDatetimeColumn) {
    return snapshotAttribute(mc, joinNode).eq(processingDatetime);
  }
  if (!hasProcessingRange(mc)) return null;
  const [startAt, endAt] = processingInterval(mc, joinNode);
  return new LogicalOperation(startAt.lte(processingDatetime), LogicalOperator.AND, openEndClause(endAt, processingDatetime, mc.processingInfiniteDatetime));
}

export function snapshotAttribute(mc: SingleProcessingDatetimeColumn, joinNode?: JoinTreeNodeOperation): DateTimeAttribute {
  const column = mc.processingDatetimeColumn;
  return new DateTimeAttribute('processing_datetime', column.name, column.type, column.ownerRelation, joinNode);
}

/** The start and the end of the processing range of the table, read through the step. */
export function processingInterval(mc: ProcessingRangeColumns, joinNode?: JoinTreeNodeOperation): [DateTimeAttribute, DateTimeAttribute] {
  const { startAtColumn: start, endAtColumn: end } = mc;
  return [new DateTimeAttribute('start_at', start.name, start.type, start.ownerRelation, joinNode),
          new DateTimeAttribute('end_at', end.name, end.type, end.ownerRelation, joinNode)];
}

/** The start and the end of the business range of the table, read through the step. */
export function businessInterval(mc: BusinessDateRangeColumns, joinNode?: JoinTreeNodeOperation): [DateAttribute, DateAttribute] {
  const { businessDateFromColumn: start, businessDateToColumn: end } = mc;
  return [new DateAttribute('business_date_from', start.name, start.type, start.ownerRelation, joinNode),
          new DateAttribute('business_date_to', end.name, end.type, end.ownerRelation, joinNode)];
}

/** The business date column of the table, read through the step. */
export function businessDateAttribute(mc: SingleBusinessDateColumn | BusinessDateAndProcessingTemporalColumns, joinNode?: JoinTreeNodeOperation): DateAttribute {
  const column = mc.businessDateColumn;
  return new DateAttribute('business_date', column.name, column.type, column.ownerRelation, joinNode);
}

/** The table's processing range overlaps the processing range, or its processing snapshot column is within it. */
export function processingRangePredicate(
  mc: MilestoningColumns,
  processingFrom: Date,
  processingTo: Date,
  joinNode?: JoinTreeNodeOperation,
): Operation | null {
  if (mc instanceof SingleProcessingDatetimeColumn) {
    const snapshot = snapshotAttribute(mc, joinNode);
    return new LogicalOperation(snapshot.gte(processingFrom), LogicalOperator.AND, snapshot.lte(processingTo));
  }
  if (!hasProcessingRange(mc)) return null;
  const [startAt, endAt] = processingInterval(mc, joinNode);
  return new LogicalOperation(startAt.lte(processingTo), LogicalOperator.AND, openEndClause(endAt, processingFrom, mc.processingInfiniteDatetime));
}

/** The table's business range contains the business date, or its business date column equals it. */
export function businessPredicate(
  mc: MilestoningColumns,
  businessDate: Date | null,
  joinNode?: JoinTreeNodeOperation,
): Operation | null {
  if (businessDate === null) return null;
  if (mc instanceof BusinessDateRangeColumns) {
    const [dateFrom, dateTo] = businessInterval(mc, joinNode);
    return new LogicalOperation(dateFrom.lte(businessDate), LogicalOperator.AND, openEndClause(dateTo, businessDate, mc.businessInfiniteDatetime));
  }
  if (mc instanceof BusinessDateAndProcessingTemporalColumns || mc instanceof SingleBusinessDateColumn) {
    const businessAtt = businessDateAttribute(mc, joinNode);
    return businessAtt.eq(businessDate);
  }
  return null;
}

/** The table's business range overlaps the business date range, or its business date column is within it. */
export function businessRangePredicate(
  mc: MilestoningColumns,
  businessDateFrom: Date | null,
  businessDateTo: Date | null,
  joinNode?: JoinTreeNodeOperation,
): Operation | null {
  if (businessDateFrom === null || businessDateTo === null) return null;
  if (mc instanceof BusinessDateRangeColumns) {
    const [dateFrom, dateTo] = businessInterval(mc, joinNode);
    return new LogicalOperation(dateFrom.lte(businessDateTo), LogicalOperator.AND, openEndClause(dateTo, businessDateFrom, mc.businessInfiniteDatetime));
  }
  if (mc instanceof BusinessDateAndProcessingTemporalColumns || mc instanceof SingleBusinessDateColumn) {
    const businessAtt = businessDateAttribute(mc, joinNode);
    return new LogicalOperation(businessAtt.gte(businessDateFrom), LogicalOperator.AND, businessAtt.lte(businessDateTo));
  }
  return null;
}

/** The milestoning filter for a point in time: the processing range, then the business range, ANDed together. */
export function buildMilestoningFilterOperation(
  businessDate: Date | null,
  processingDatetime: Date | null,
  table: Table | TableAlias,
  joinNode?: JoinTreeNodeOperation,
): Operation | null {
  const mc = milestoningColumnsOf(table);
  if (mc === undefined) throw new Error(`${table.name} is not milestoned`);
  return andAll([processingPredicate(mc, processingDatetime, joinNode), businessPredicate(mc, businessDate, joinNode)]);
}

/**
 * Like buildMilestoningFilterOperation but applies a business-date range filter.
 *
 * Bitemporal tables use interval overlap:
 *   business_date_from_col <= businessDateTo AND business_date_to_col > businessDateFrom
 * Single-date tables:
 *   business_date >= businessDateFrom AND business_date <= businessDateTo
 * Processing-date filtering is point-in-time, as in the normal path, unless `processingDatetimeTo` is given: then
 * `processingDatetime` to `processingDatetimeTo` is a range, which a processing range overlaps and a processing
 * snapshot column is within.
 */
export function buildMilestoningFilterOperationForDateRange(
  businessDateFrom: Date | null,
  businessDateTo: Date | null,
  processingDatetime: Date | null,
  table: Table | TableAlias,
  joinNode?: JoinTreeNodeOperation,
  processingDatetimeTo: Date | null = null,
): Operation | null {
  const mc = milestoningColumnsOf(table);
  if (mc === undefined) throw new Error(`${table.name} is not milestoned`);
  const processing = processingDatetime !== null && processingDatetimeTo !== null
    ? processingRangePredicate(mc, processingDatetime, processingDatetimeTo, joinNode)
    : processingPredicate(mc, processingDatetime, joinNode);
  return andAll([
    processing,
    businessRangePredicate(mc, businessDateFrom, businessDateTo, joinNode),
  ]);
}

/** The milestoning filter of the table for the dates: a point in time on each axis, or a range on the axis given an end. */
export function milestoningFilter(
  table: Table | TableAlias,
  businessDate: Date | null,
  businessDateTo: Date | null,
  processingDatetime: Date | null,
  processingDatetimeTo: Date | null,
  joinNode?: JoinTreeNodeOperation,
): Operation | null {
  return businessDateTo !== null || processingDatetimeTo !== null
    ? buildMilestoningFilterOperationForDateRange(businessDate, businessDateTo, processingDatetime, table, joinNode, processingDatetimeTo)
    : buildMilestoningFilterOperation(businessDate, processingDatetime, table, joinNode);
}

export type RefVisitor = (ref: Attribute | ColumnWithJoin) => void;

export type NodeVisitor = (node: JoinTreeNodeOperation) => void;

/**
 * Call `visit` for every Attribute/ColumnWithJoin referenced anywhere in `op`, and `visitExists` for the
 * join node of every exists()/notExists(). The latter are not attribute references, so they don't count
 * against whether other references to the same node can be satisfied by an embedded alternate.
 */
export function walkRefs(
  op: RelationalOperationElement | SortOperation | WindowSpecification | null | undefined,
  visit: RefVisitor,
  visitExists?: NodeVisitor,
): void {
  if (op === null || op === undefined) return;
  if (op instanceof Attribute || op instanceof ColumnWithJoin) {
    visit(op);
  } else if (op instanceof ExistsOperation || op instanceof NotExistsOperation) {
    visitExists?.(op.node);
  } else if (!(op instanceof RelationExistsOperation)) {   // that one reads its own relation: what it reads of the row is written inside it
    for (const part of operationParts(op)) walkRefs(part, visit, visitExists);
  }
}

/**
 * Translate property-equality filters given to a related finder (e.g. `ef.projects({ code: 'ALPHA' })`)
 * into a relational filter on the join node. `columnMap` maps property ids to [column, type, table].
 */
export function buildJoinFilterFromProperties(
  node: JoinTreeNodeOperation | undefined,
  filter: Record<string, unknown>,
  columnMap: Record<string, [string, string, Relation]>,
): Operation {
  const ops: Operation[] = [];
  for (const [key, value] of Object.entries(filter)) {
    const entry = columnMap[key];
    if (entry === undefined) {
      throw new Error(`Unknown property '${key}' — valid properties are: ${Object.keys(columnMap).sort().join(', ')}`);
    }
    const [name, type, table] = entry;
    const col = new ColumnWithJoin(new Column(name, type, table), node);
    let constant: ConstantOperation;
    if (typeof value === 'boolean') constant = new BooleanConstantOperation(value);
    else if (value instanceof Decimal) constant = new DecimalConstantOperation(value);
    else if (value instanceof ConstantOperation) constant = value;   // `float(100)`, which JavaScript cannot tell from the integer 100
    else if (typeof value === 'number') constant = Number.isInteger(value) ? new IntegerConstantOperation(value) : new DoubleConstantOperation(value);
    else if (value instanceof Date) constant = type.toUpperCase() === 'DATE' ? new DateConstantOperation(value) : new DateTimeConstantOperation(value);
    else constant = new StringConstantOperation(String(value));
    ops.push(new ComparisonOperation(col, ComparisonOperator.EQUAL, constant));
  }
  return andAll(ops)!;
}

/**
 * The nodes plus every ancestor, each once, ancestors first. The SQL generator joins a node's
 * ancestors whenever it joins the node, so each of them needs its join filter set too, not only the
 * nodes an expression refers to directly.
 */
export function withAncestors(nodes: Iterable<JoinTreeNodeOperation>): JoinTreeNodeOperation[] {
  const ordered = new Set<JoinTreeNodeOperation>();
  for (const node of nodes) {
    for (const step of [...node.ancestors(true)].reverse()) ordered.add(step);
  }
  return [...ordered];
}

/**
 * The steps the query reaches only to ask whether a row exists (`exists` or `notExists`).
 *
 * Joining such a step repeats the parent once per matching row. A step the query also reads a value through is left
 * as a join: those values are one row per child, and the existence then holds for a child with those values. Nor can
 * a step stand for a query when a step below it is reached through it, or when its join has a filter object of its
 * own, whose columns are not known to be the table's. A step given property values, as in `product({ id: 2 })`, can:
 * they are conditions on the table. A to-one step cannot repeat a row, so it stays a join.
 */
/** Whether a join is one column equal to another, so a step that only asks if a row exists can read its key. */
export function hasKeys(join: JoinOperation): boolean {
  try { join.keys(); return true; } catch { return false; }
}

/** The steps the expressions read through (a column's, or the node of an exists), and those of them a column is read through. */
function requiredAndReferenced(expressions: (RelationalOperationElement | undefined)[]):
  { required: Set<JoinTreeNodeOperation>; referenced: Set<JoinTreeNodeOperation> } {
  const required = new Set<JoinTreeNodeOperation>();
  const referenced = new Set<JoinTreeNodeOperation>();
  const collect: RefVisitor = ref => {
    const parent = ref instanceof Attribute ? ref.parent() : ref.parent;
    if (parent !== undefined) { required.add(parent); referenced.add(parent); }
  };
  const collectNode: NodeVisitor = node => required.add(node);
  for (const expression of expressions) walkRefs(expression, collect, collectNode);
  return { required, referenced };
}

export function existsOnlyNodes(expressions: (RelationalOperationElement | undefined)[]): JoinTreeNodeOperation[] {
  const { required, referenced } = requiredAndReferenced(expressions);
  const ancestors = new Set<JoinTreeNodeOperation>();
  for (const node of required) {
    for (const above of node.ancestors()) ancestors.add(above);
  }
  return [...required].filter(node =>
    node.many && !referenced.has(node) && !ancestors.has(node) && node.join.filter === undefined && hasKeys(node.join));
}

/**
 * The step whose query is the existence of `node`, which is `node` itself unless it is reached through tables on the way.
 *
 * A path through tables that no class is mapped to has a step with no name for each of them, and the step that reaches the class has one. Asking only
 * whether the class has a row repeats the parent once for each row of the first table on the way, so the existence is asked of that table, the steps
 * below it moving into its query, as a join tree that is pruned at an `exists` has its children in the subquery. The steps on the way are left in the
 * query when something else reads through them, or one has a filter of its own.
 */
export function stepThatStandsForThePath(
  node: JoinTreeNodeOperation,
  required: ReadonlySet<JoinTreeNodeOperation>,
  referenced: ReadonlySet<JoinTreeNodeOperation>,
): JoinTreeNodeOperation {
  let first = node;
  for (const above of node.ancestors()) {
    if (above.join.name !== '' || above.join.filter !== undefined || Object.keys(above.join.filterKwargs).length > 0 || referenced.has(above)) break;
    if ([...required].some(other => other !== node && [...other.ancestors()].includes(above))) break;
    first = above;
  }
  return first;
}

/**
 * `SELECT DISTINCT <the join column of the first table on the way> FROM <that table> <the steps below it> WHERE <the class has a row>`: the query of the
 * existence of `node` when it is reached through tables on the way. The steps below the first are the root's, as in `filterSubSelect`.
 */
export function pathSubSelect(first: JoinTreeNodeOperation, node: JoinTreeNodeOperation, asOf: AsOf): QuerySpecification {
  const rerooted = new Map<JoinTreeNodeOperation, JoinTreeNodeOperation>();
  const below = (old: JoinTreeNodeOperation): JoinTreeNodeOperation => {
    let step = rerooted.get(old);
    if (step === undefined) {
      step = new JoinTreeNodeOperation(old.join, old.parent === first ? undefined : below(old.parent!), old.many, old.optional, old.businessDate,
        old.processingDatetime);
      rerooted.set(old, step);
    }
    return step;
  };
  const key = first.join.keys()[1];
  const right = new Column(key.name, key.type, first.join.table, key.primaryKey);   // of the table, not of an alias of it
  const condition = new IsNotNullOperation(new ColumnWithJoin(node.join.keys()[1], below(node)));   // the values it was given are in the ON of its join
  const dates = datesForNode(first, asOf.businessDate, asOf.businessDateTo, asOf.processingDatetime, asOf.processingDatetimeTo);
  return buildQuerySpecification(dates.businessDate, dates.processingDatetime, [new Alias(right, right.name)], first.join.table, condition,
    [], [], undefined, dates.businessDateTo, true, undefined, undefined, dates.processingDatetimeTo);
}

/**
 * The business date, its range end, the processing time and its range end for the table a step reaches.
 *
 * A step uses the dates it was given, else those of the nearest step above it that was given any, else the query's.
 * Each axis is taken separately, and a date given to a step is a point in time, so it ends any range the query asked
 * for on that axis.
 */
export function datesForNode(
  node: JoinTreeNodeOperation,
  businessDate: Date | null,
  businessDateTo: Date | null,
  processingDatetime: Date | null,
  processingDatetimeTo: Date | null,
): { businessDate: Date | null; businessDateTo: Date | null; processingDatetime: Date | null; processingDatetimeTo: Date | null } {
  let explicitBusiness: Date | null = null;
  let explicitProcessing: Date | null = null;
  for (const step of node.ancestors(true)) {
    if (explicitBusiness === null) explicitBusiness = step.businessDate;
    if (explicitProcessing === null) explicitProcessing = step.processingDatetime;
  }
  if (explicitBusiness !== null) { businessDate = explicitBusiness; businessDateTo = null; }
  if (explicitProcessing !== null) { processingDatetime = explicitProcessing; processingDatetimeTo = null; }
  return { businessDate, businessDateTo, processingDatetime, processingDatetimeTo };
}

/** The joins the expressions read through, each node once. */
export function requiredJoinNodes(expressions: (RelationalOperationElement | undefined)[]): Set<JoinTreeNodeOperation> {
  const requiredJoins = new Set<JoinTreeNodeOperation>();
  const collect: RefVisitor = ref => {
    const parent = ref instanceof Attribute ? ref.parent() : ref.parent;
    if (parent !== undefined) requiredJoins.add(parent);
  };
  const collectNode: NodeVisitor = node => requiredJoins.add(node);
  for (const expression of expressions) walkRefs(expression, collect, collectNode);
  return requiredJoins;
}

/**
 * Each joined node's ON-clause condition: the property values the join was given, ANDed with `milestoning(node)`, the condition
 * that picks the version of a milestoned table. The conditions are kept by the query and the join is not modified, as joins are
 * shared between queries.
 */
export function joinFiltersOf(
  nodes: Iterable<JoinTreeNodeOperation>,
  milestoning: (node: JoinTreeNodeOperation) => Operation | null,
): Map<JoinTreeNodeOperation, Operation> {
  const joinFilters = new Map<JoinTreeNodeOperation, Operation>();
  for (const node of withAncestors(nodes)) {
    const combined = andAll([
      Object.keys(node.join.filterKwargs).length > 0
        ? buildJoinFilterFromProperties(node, node.join.filterKwargs, node.join.filterColumnMap) : null,
      milestoning(node),
    ]);
    if (combined !== null) joinFilters.set(node, combined);
  }
  return joinFilters;
}

/**
 * What the joins a query needs add to it, from the columns it reads and the dates it reads them as of: the ON conditions of the joins, and the
 * queries that stand for the steps it only asks the existence of. A step folded into a query can read another join.
 */
export function deriveJoins(
  columns: readonly (Attribute | RelationalOperationElement)[],
  groupBy: readonly RelationalOperationElement[],
  orderBy: readonly SortOperation[],
  op: RelationalOperationElement,
  having: Operation | undefined,
  asOf: AsOf,
): { joinFilters: Map<JoinTreeNodeOperation, Operation>; subSelects: Map<JoinTreeNodeOperation, QuerySpecification> } {
  const { businessDate, businessDateTo, processingDatetime, processingDatetimeTo } = asOf;
  const milestoningFor = (t: Table | TableAlias, node: JoinTreeNodeOperation) => {
    const dates = datesForNode(node, businessDate, businessDateTo, processingDatetime, processingDatetimeTo);
    return milestoningFilter(t, dates.businessDate, dates.businessDateTo, dates.processingDatetime, dates.processingDatetimeTo, node);
  };
  const joinFilters = joinFiltersOf(requiredJoinNodes([...columns, ...groupBy, ...orderBy, op]),
    node => milestoningColumnsOf(node.join.table) === undefined ? null : milestoningFor(node.join.table, node));

  // for each step only asked the existence of: `SELECT DISTINCT <join column> FROM <its table>`, with the table's
  // milestoning at the dates the step uses. Distinct on the join column makes it at most one row for a parent, however
  // many rows of the table match. Property values the step was given are conditions of the query, on the table's own columns.
  const subSelects = new Map<JoinTreeNodeOperation, QuerySpecification>();
  const existsExpressions = [...columns, ...groupBy, ...orderBy, op, having];
  const { required, referenced } = requiredAndReferenced(existsExpressions);
  for (const node of existsOnlyNodes(existsExpressions)) {
    const first = stepThatStandsForThePath(node, required, referenced);
    if (first !== node) {   // reached through tables on the way: the existence is asked of the first of them
      subSelects.set(first, pathSubSelect(first, node, asOf));
      continue;
    }
    const key = node.join.keys()[1];
    const right = new Column(key.name, key.type, node.join.table, key.primaryKey); // of the table, not of an alias of it
    const dates = datesForNode(node, businessDate, businessDateTo, processingDatetime, processingDatetimeTo);
    const values = node.join.filterKwargs;
    const condition = Object.keys(values).length > 0
      ? buildJoinFilterFromProperties(undefined, values, node.join.filterColumnMap)
      : new NoOperation();
    subSelects.set(node, buildQuerySpecification(
      dates.businessDate, dates.processingDatetime, [new Alias(right, right.name)], node.join.table, condition,
      [], [], undefined, dates.businessDateTo, true, undefined, undefined, dates.processingDatetimeTo));
  }
  // a step whose filter reads through a step below it is read from a query of its own, in which the steps below it are joined and the
  // filter is the WHERE: the step below is joined from it, so after it, and its condition cannot be in the ON of the join to it
  const expressions = [...columns, ...groupBy, ...orderBy, op, having];
  for (const node of filtersReadingThroughSteps(withAncestors(requiredJoinNodes(expressions)))) {
    subSelects.set(node, filterSubSelect(node, expressions, [...joinFilters.keys()], asOf));
  }
  return { joinFilters, subSelects };
}

/** Whether `step` is one of the steps below `node`, the one it is joined from or one joined from that. */
export function isBelow(step: JoinTreeNodeOperation | undefined, node: JoinTreeNodeOperation): boolean {
  return step !== undefined && [...step.ancestors()].some(above => above === node);
}

/**
 * The steps whose filter reads through a step below them (the region of a location, in a filter on the locations). The condition cannot
 * be in the ON of the step's join, as the step below is joined from it and so after it.
 */
export function filtersReadingThroughSteps(nodes: Iterable<JoinTreeNodeOperation>): JoinTreeNodeOperation[] {
  const found: JoinTreeNodeOperation[] = [];
  for (const node of nodes) {
    if (node.join.filter === undefined) continue;
    if ([...requiredJoinNodes([node.join.filter])].some(below => isBelow(below, node))) found.push(node);
  }
  return found;
}

/**
 * `SELECT [DISTINCT] <the columns the query reads of the step> FROM <its table> <the steps its filter reads through> WHERE <its filter>`.
 *
 * The columns are the ones the join to it is made on, the ones the query reads through it, and the ones the steps below it are joined on.
 * In the query the step reads its filter from, the step is the root and the steps below it have no step above them.
 */
export function filterSubSelect(
  node: JoinTreeNodeOperation,
  expressions: (RelationalOperationElement | undefined)[],
  joinedNodes: JoinTreeNodeOperation[],
  asOf: AsOf,
): QuerySpecification {
  const table = node.join.table;
  const steps = new Map<JoinTreeNodeOperation, JoinTreeNodeOperation>();
  /** The column of the table itself, as the query that reads the table names it. */
  const own = (column: Column): Column => new Column(column.name, column.type, table, column.primaryKey, column.nullable, column.description);
  const stepOf = (old: JoinTreeNodeOperation): JoinTreeNodeOperation => {
    let step = steps.get(old);
    if (step === undefined) {
      if (old.parent === undefined) throw new Error('A step below the step has a step above it');
      step = new JoinTreeNodeOperation(old.join, old.parent === node ? undefined : stepOf(old.parent), old.many, old.optional,
        old.businessDate, old.processingDatetime);
      steps.set(old, step);
    }
    return step;
  };
  const rerootColumn = (op: unknown): unknown => {
    if (!(op instanceof Attribute || op instanceof ColumnWithJoin)) return undefined;
    const column = op instanceof Attribute ? op.column() : op.column;
    const parent = op instanceof Attribute ? op.parent() : op.parent;
    if (parent === node) return own(column);
    if (parent === undefined || !isBelow(parent, node)) {
      throw new Error(`A filter of a step that reads through another step reads only that step and the steps below it, not ${column.name}`);
    }
    return new ColumnWithJoin(column, stepOf(parent));
  };
  const reroot = (op: RelationalOperationElement): RelationalOperationElement => mapOperation(op, rerootColumn);

  // what the query reads of the other steps' filters, as well as of its own columns, is read through this step too
  const read = [...expressions, ...joinedNodes.filter(other => other !== node).map(other => other.join.filter)];
  const columns = new Map<string, Column>();
  for (const column of node.join.columns()) if (node.join.isTarget(column) && !columns.has(column.name)) columns.set(column.name, column);
  let readThrough = false;   // whether the query reads a column through the step, or a step below it
  const refs: RefVisitor = ref => {
    if ((ref instanceof Attribute ? ref.parent() : ref.parent) !== node) return;
    readThrough = true;
    const column = ref instanceof Attribute ? ref.column() : ref.column;
    if (!columns.has(column.name)) columns.set(column.name, column);
  };
  for (const expression of read) walkRefs(expression, refs);
  for (const below of withAncestors(requiredJoinNodes(read))) {
    if (below.parent !== node) continue;
    readThrough = true;
    for (const column of below.join.columns()) if (!below.join.isTarget(column) && !columns.has(column.name)) columns.set(column.name, column);
  }
  const selected = [...columns.values()].map(column => new Alias(own(column), column.name));
  const values = node.join.filterKwargs;
  let condition: RelationalOperationElement = reroot(node.join.filter!);
  if (Object.keys(values).length > 0) {
    condition = new LogicalOperation(condition, LogicalOperator.AND, buildJoinFilterFromProperties(undefined, values, node.join.filterColumnMap));
  }
  const dates = datesForNode(node, asOf.businessDate, asOf.businessDateTo, asOf.processingDatetime, asOf.processingDatetimeTo);
  // a step the query only asks the existence of: the columns are the join columns, so a parent with several rows that hold is one row
  return buildQuerySpecification(dates.businessDate, dates.processingDatetime, selected, table, condition,
    [], [], undefined, dates.businessDateTo, !readThrough, undefined, undefined, dates.processingDatetimeTo);
}

/** What was asked of the rows of a query, and what the dates it reads them as of add to that. */
export function askedWithDates(query: QuerySpecification): RelationalOperationElement {
  const dates = query.asOf?.filter;
  if (dates === undefined) return query.filter;
  return query.filter instanceof NoOperation ? dates : new LogicalOperation(query.filter, LogicalOperator.AND, dates);
}

export const identities = new WeakMap<object, number>();
export let identityCount = 0;
/** A number for an object that stands for it, to tell steps and aggregates apart. */
export function identityOf(object: object | undefined): number {
  if (object === undefined) return 0;
  const known = identities.get(object);
  if (known !== undefined) return known;
  identities.set(object, ++identityCount);
  return identityCount;
}

/** What an aggregate is, to tell the same one from another: its operator and separator, and what it reads, by step and column. */
export function aggregateKey(op: unknown): string {
  if (op instanceof AggregateOperation) {
    return JSON.stringify(['aggregate', op.operator, op.separator, op.orderBy.map(each => aggregateKey(each.column)), aggregateKey(op.element)]);
  }
  if (op instanceof Attribute) return JSON.stringify(['column', identityOf(op.parent()), op.column().name]);
  if (op instanceof ColumnWithJoin) return JSON.stringify(['column', identityOf(op.parent), op.column.name]);
  if (op instanceof Column) return JSON.stringify(['column', 0, op.name]);
  return JSON.stringify(['other', identityOf(op as object)]);
}

export const isAggregateOfAggregate = (op: unknown): op is AggregateOperation =>
  op instanceof AggregateOperation && op.element instanceof AggregateOperation && op.window === undefined;

/**
 * Whether `op` is a node that a copy of the tree has to go into: an expression, a sort or the window an expression is over (what it is
 * partitioned and ordered by are expressions too), and not a column, a relation or a value.
 */
export const isTreeNode = (op: unknown): op is RelationalOperationElement | SortOperation | WindowSpecification =>
  (op instanceof RelationalOperationElement
    && !(op instanceof Column || op instanceof Relation || op instanceof Attribute || op instanceof ColumnWithJoin
      || op instanceof TableAliasColumn))
  || op instanceof SortOperation || op instanceof WindowSpecification;

/** Whether `op` is a part an expression can be made of: an expression (a column too), a sort, or a window. */
export const isOperationPart = (op: unknown): op is RelationalOperationElement | SortOperation | WindowSpecification =>
  op instanceof RelationalOperationElement || op instanceof Attribute || op instanceof SortOperation || op instanceof WindowSpecification;

/** The expressions an expression is made of: its operands, its sorts, and the partition and order of its window; none for a column, a relation or a constant. */
export function* operationParts(op: unknown): Generator<RelationalOperationElement | SortOperation | WindowSpecification> {
  if (!isTreeNode(op)) return;
  for (const value of Object.values(op)) {
    if (isOperationPart(value)) yield value;
    else if (Array.isArray(value)) for (const each of value) if (isOperationPart(each)) yield each;
  }
}

/**
 * `op` with each expression in it replaced as `replace` says: it returns the expression that takes the place of the one it is given, or
 * undefined to keep that one and look at what it is made of. An expression none of whose parts changed is returned as it is.
 */
export function mapOperation<T>(op: T, replace: (op: never) => unknown): T {
  const replaced = replace(op as never);
  if (replaced !== undefined) return replaced as T;
  if (!isTreeNode(op)) return op;
  let copied: Record<string, unknown> | undefined;
  for (const [name, value] of Object.entries(op)) {
    let changed: unknown = value;
    if (isOperationPart(value)) {
      changed = mapOperation(value, replace);
    } else if (Array.isArray(value)) {
      const items = (value as unknown[]).map(each => (isOperationPart(each) ? mapOperation(each, replace) : each));
      if (items.some((item, k) => item !== (value as unknown[])[k])) changed = items;
    }
    if (changed !== value) {
      copied ??= Object.assign(Object.create(Object.getPrototypeOf(op) as object | null) as object, op) as Record<string, unknown>;
      copied[name] = changed;
    }
  }
  return (copied ?? op) as T;
}

/** The aggregates in `op` of an aggregate. */
export function aggregatesOfAggregates(op: unknown): AggregateOperation[] {
  if (isAggregateOfAggregate(op)) return [op];
  return [...operationParts(op)].flatMap(part => aggregatesOfAggregates(part));
}

/**
 * The aggregates of aggregates of a query, which are worked out in two steps: the inner aggregate for each row of the root, and the outer one
 * over the groups of the query. `employees().age().sum().average()` is the average, over the groups, of each firm's sum of its employees' ages.
 *
 * The inner aggregates are read from a query of their own, `SELECT <key>, <the aggregates> FROM <the root> <the steps they read> GROUP BY <key>`.
 * The root is joined to it on its key, as it is joined to any relation: the join's target is that query under a name. The outer aggregate then
 * reads a column of the query through that step, so it is not repeated by the steps the query reads another way.
 */
export class PerRootAggregates {
  private alias?: TableAlias;
  private node?: JoinTreeNodeOperation;
  private readonly names = new Map<string, string>();   // the name each inner aggregate has in the query that reads it, by what the aggregate is

  constructor(table: Relation, expressions: unknown[], asOf: [Date | null, Date | null, Date | null, Date | null]) {
    const inner = new Map<string, AggregateOperation>();
    for (const expression of expressions) {
      for (const aggregate of aggregatesOfAggregates(expression)) {
        const key = aggregateKey(aggregate.element);
        if (!inner.has(key)) inner.set(key, aggregate.element as AggregateOperation);
      }
    }
    if (inner.size === 0) return;
    const keys = table instanceof Table ? table.columns.filter((c): c is Column => c instanceof Column && c.primaryKey) : [];
    if (keys.length !== 1) throw new Error('An aggregate of an aggregate is read for each row of a table with one primary key column');
    const [key] = keys;
    [...inner.keys()].forEach((each, i) => this.names.set(each, i === 0 ? 'aggCol' : `aggCol_${i}`));
    const selected = [new Alias(key, key.name), ...[...inner].map(([each, aggregate]) => new Alias(aggregate, this.names.get(each)!))];
    const [businessDate, businessDateTo, processingDatetime, processingDatetimeTo] = asOf;
    const query = buildQuerySpecification(businessDate, processingDatetime, selected, table, new NoOperation(), [], [key], undefined,
      businessDateTo, false, undefined, undefined, processingDatetimeTo);
    const columns = [new Column(key.name, key.type), ...[...inner].map(([each, aggregate]) => new Column(this.names.get(each)!, columnType(aggregate)))];
    this.alias = new TableAlias(query, 'per_root', columns);
    const join = new JoinOperation('per_root', this.alias,
      new ComparisonOperation(key, ComparisonOperator.EQUAL, this.alias.column(key.name, key.type)), JoinKind.LEFT);
    this.node = new JoinTreeNodeOperation(join, undefined, false, true);
  }

  /** `op` with each aggregate of an aggregate reading the inner one as a column of the step to its query. */
  rewrite<T>(op: T): T {
    if (this.alias === undefined) return op;
    return mapOperation(op, part => this.readInner(part));
  }

  private readInner(op: unknown): unknown {
    if (!isAggregateOfAggregate(op)) return undefined;
    const inner = op.element as AggregateOperation;
    const copied = Object.assign(Object.create(Object.getPrototypeOf(op) as object | null) as object, op) as { element: RelationalOperationElement };
    copied.element = new ColumnWithJoin(this.alias!.column(this.names.get(aggregateKey(inner))!, columnType(inner)), this.node);
    return copied;
  }
}

/**
 * The query for the rows asked of `table`, as of the dates. The `filter` of the query is the `op` that was asked, and what the dates add to
 * it, by the milestoning of the table, is `asOf.filter`.
 */
export function buildQuerySpecification(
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
  processingDatetimeTo: Date | null = null,
): OrderedQuerySpecification {
  let milestoned: Operation | undefined;
  if (milestoningColumnsOf(table) !== undefined) {
    const found = milestoningFilter(table as Table | TableAlias, businessDate, businessDateTo, processingDatetime, processingDatetimeTo);
    if (found !== null) milestoned = found;
  }
  const asOf = new AsOf(businessDate, businessDateTo, processingDatetime, processingDatetimeTo, milestoned);
  // an aggregate of an aggregate reads the inner one from a query of its own, which the root is joined to
  const perRoot = new PerRootAggregates(table, [...columns, ...(having !== undefined ? [having] : []), ...orderBy],
    [businessDate, businessDateTo, processingDatetime, processingDatetimeTo]);
  columns = columns.map(column => perRoot.rewrite(column));
  having = having !== undefined ? perRoot.rewrite(having) : undefined;
  orderBy = orderBy.map(each => perRoot.rewrite(each));
  const { joinFilters, subSelects } = deriveJoins(columns, groupBy, orderBy, op, having, asOf);
  const query = new OrderedQuerySpecification(columns, op, orderBy, groupBy, limit, table, joinFilters, distinct, offset, having, subSelects);
  query.asOf = asOf;
  return query;
}

/** Whether a value is read through a to-many association, so it repeats the row it is read for. */
export function reachesToMany(op: RelationalOperationElement): boolean {
  if (op instanceof ColumnWithJoin) {
    return op.parent !== undefined && [...op.parent.ancestors(true)].some(step => step.many);
  }
  if (op instanceof UnaryOperation || op instanceof Alias) return reachesToMany(op.element);
  if (op instanceof BinaryOperation) return reachesToMany(op.left) || reachesToMany(op.right);
  return false;
}

/** The name a column of a result gets in a SELECT when it has not been given one with `alias()`. */
/** The expressions a query can give a name of its own. */
export type Nameable = ArithmeticOperation | ConcatOperation | AggregateOperation | ScalarFunctionOperation | DateExtractOperation | DateTruncOperation
  | DateArithmeticOperation | DateDiffOperation | WindowFunctionOperation;

export function isNameable(col: unknown): col is Nameable {
  return col instanceof ArithmeticOperation || col instanceof ConcatOperation || col instanceof AggregateOperation
    || col instanceof ScalarFunctionOperation || col instanceof DateExtractOperation || col instanceof DateTruncOperation
    || col instanceof DateArithmeticOperation || col instanceof DateDiffOperation || col instanceof WindowFunctionOperation;
}

export function displayAlias(col: RelationalOperationElement | Attribute): string {
  if (col instanceof Alias) return col.name;
  if (col instanceof CountAllOperation) return 'Count';
  if (col instanceof ConstantOperation) return 'Constant';
  if (col instanceof Attribute) return col.displayName();
  if (col instanceof Column) return col.name;
  if (isNameable(col) && col.displayName) return col.displayName;   // a name the query gave it
  const element = (col as { element?: unknown }).element;
  const ofColumn = () => findColumn(col).column.name;
  if (col instanceof WindowFunctionOperation) {
    if ([WindowFunction.ROW_NUMBER, WindowFunction.RANK, WindowFunction.DENSE_RANK].includes(col.func)) {
      return col.func.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    }
    return col.element ? col.func + ' ' + ofColumn() : col.func;
  }
  if (col instanceof AggregateOperation) {
    return element instanceof ColumnWithJoin ? col.operator + ' ' + ofColumn() : 'Expression';
  }
  if (col instanceof ScalarFunctionOperation) return col.func + ' ' + ofColumn();
  if (col instanceof DateDiffOperation || col instanceof DateTruncOperation) return ofColumn();
  if (col instanceof DateExtractOperation || col instanceof DateArithmeticOperation) {
    return element instanceof ColumnWithJoin ? ofColumn() : 'Expression';
  }
  if (col instanceof CaseOperation || col instanceof ConcatOperation || col instanceof ArithmeticOperation || col instanceof IntervalOperation) {
    return 'Expression';
  }
  return 'Expression';
}

export type ConstantClass = abstract new (...args: never[]) => ConstantOperation;
export const CONSTANT_TYPES: [ConstantClass, string][] = [
  [IntegerConstantOperation, 'BIGINT'], [DoubleConstantOperation, 'DOUBLE'], [StringConstantOperation, 'VARCHAR'],
  [DateConstantOperation, 'DATE'], [DateTimeConstantOperation, 'TIMESTAMP'], [DecimalConstantOperation, 'DECIMAL'],
  [BooleanConstantOperation, 'BOOLEAN'], [IntervalConstantOperation, 'INTERVAL'],
  [CurrentDateOperation, 'DATE'], [CurrentTimestampOperation, 'TIMESTAMP'],
];
export const NUMBER_TYPES: Record<string, string> = { integer: 'BIGINT', double: 'DOUBLE', decimal: 'DECIMAL' };

/** The name a column of a result has for the step after it: the name it was given, or its display name in snake_case (as a view names its columns). */
export function columnName(element: RelationalOperationElement | Attribute): string {
  if (element instanceof Alias) return element.name;
  if (element instanceof Attribute && element.column().owner instanceof TableAlias) return element.column().name;   // a column that a result already named: it keeps that name
  return toSnakeCase(displayAlias(element));
}

/** The database type of what a result column holds, so a query over the result can compare it as that type. */
export function columnType(element: RelationalOperationElement | Attribute): string {
  if (element instanceof Alias) return columnType(element.element);
  if (element instanceof QuerySpecification) { // a query that is a value has one column, and is of its type
    if (element.columns.length !== 1) throw new Error('A query is a value when it has one column');
    return columnType(element.columns[0]);
  }
  if (element instanceof Attribute) return element.column().type;
  if (element instanceof ColumnWithJoin) return element.column.type;
  if (element instanceof TableAliasColumn) return element.column.type; // a column of a query being written: the type of the column it is
  if (element instanceof Column) return element.type;
  if (element instanceof CountAllOperation) return 'BIGINT';
  if (element instanceof IntervalOperation) return 'INTERVAL'; // before the number kinds: it is not a number
  const kind = (element as { numberKind?: () => string }).numberKind?.();
  if (kind !== undefined && kind in NUMBER_TYPES) return NUMBER_TYPES[kind];
  if (element instanceof AggregateOperation) {
    if (element.operator === AggregateOperator.COUNT || element.operator === AggregateOperator.COUNT_DISTINCT) return 'BIGINT';
    if (element.operator === AggregateOperator.STRING_AGG) return 'VARCHAR';
    if ([AggregateOperator.MIN, AggregateOperator.MAX, AggregateOperator.SUM, AggregateOperator.PERCENTILE_DISC].includes(element.operator)) return columnType(element.element);
    if (element.operator === AggregateOperator.BOOL_AND || element.operator === AggregateOperator.BOOL_OR) return 'BOOLEAN';
    return 'DOUBLE';
  }
  if (element instanceof WindowFunctionOperation) {
    if (element.func === WindowFunction.CUME_DIST || element.func === WindowFunction.PERCENT_RANK) return 'DOUBLE';   // a relative rank
    return element.element ? columnType(element.element) : 'BIGINT';
  }
  if (element instanceof ConstantOperation) return CONSTANT_TYPES.find(([kind]) => element instanceof kind)?.[1] ?? 'VARCHAR';
  if (element instanceof CaseOperation) return columnType(element.then);
  if (element instanceof ConcatOperation || element instanceof StringFunctionOperation) return 'VARCHAR';
  if (element instanceof DateExtractOperation || element instanceof DateDiffOperation) return 'BIGINT';
  if (element instanceof DateTruncOperation) return 'DATE';   // written as CAST(DATE_TRUNC(...) AS DATE): a date, of a date or a timestamp
  if (element instanceof DateArithmeticOperation) return columnType(element.element);
  if (element instanceof ScalarFunctionOperation) return columnType(element.element); // an untyped one, such as orElse: what it is applied to
  if (element instanceof ArithmeticOperation) return 'DOUBLE'; // one of unknown kind
  if (element instanceof Operation || element instanceof ExistsOperation || element instanceof NotExistsOperation) return 'BOOLEAN'; // a condition shown as a column
  return 'VARCHAR';
}

// --- the steps written after a query, folded into SELECTs -------------------------------------------------------------------------

/** The columns of a query that something reads from, each under the name that reads it. */
export function displayColumns(columns: readonly (Attribute | RelationalOperationElement)[]): Alias[] {
  return columns.map(c => (c instanceof Alias ? c : c instanceof Attribute ? c.alias(columnName(c)) : new Alias(c, columnName(c))));
}

/** The query as something reads from it: its columns under the names that read them. */
export function labelled(query: OrderedQuerySpecification): OrderedQuerySpecification {
  return withClauses(query, { columns: displayColumns(query.columns) });
}

/** The numbers of the relations a result is read under, so each result's has a name of its own. */
export let nextRelationNumber = 1;
export function relationNumber(): number { return nextRelationNumber++; }

/** The column an attribute, or a column reached through joins, reads; none for any other expression. */
export function columnOf(element: unknown): Column | undefined {
  if (element instanceof Attribute) return element.column();
  if (element instanceof ColumnWithJoin) return element.column;
  return undefined;
}

// A SELECT applies DISTINCT, then the order, then the offset, then the limit, in that order only. A step that comes next, or again, is folded
// into the SELECT it is written after; one that comes earlier than the last clause applied is a SELECT over the rows that SELECT gives, as
// every other step is. The last clause a SELECT applies is read from the SELECT.
export const DISTINCT = 1, SORT = 2, DROP = 3, TAKE = 4;

/** The last clause the query applies: 0 for none, else `DISTINCT`, `SORT`, `DROP` or `TAKE`. */
export function stage(query: QuerySpecification): number {
  if (!(query instanceof OrderedQuerySpecification)) return query.distinct ? DISTINCT : 0;
  if (query.limit !== undefined) return TAKE;
  if (query.offset !== undefined) return DROP;
  return query.orderBy.length > 0 ? SORT : (query.distinct ? DISTINCT : 0);
}

/** Whether group by and having can still be applied: nothing that comes after them (distinct, an order, an offset, a limit) has been applied yet. */
export function acceptsGroupBy(query: QuerySpecification): boolean {
  return stage(query) === 0;
}

export interface ClauseChanges {
  columns?: readonly RelationalOperationElement[];
  filter?: RelationalOperationElement;
  orderBy?: SortOperation[];
  groupBy?: RelationalOperationElement[];
  limit?: number;
  offset?: number;
  distinct?: boolean;
  having?: Operation;
}

/**
 * The query with some of its clauses changed. A sort can read a join the query did not, so what the joins add is worked out again.
 * (A clause given as `undefined` is kept: use the clause it is not.)
 */
export function withClauses(query: OrderedQuerySpecification, changes: ClauseChanges): OrderedQuerySpecification {
  const columns = changes.columns ?? query.columns;
  const filter = changes.filter ?? query.filter;
  const orderBy = changes.orderBy ?? query.orderBy;
  const groupBy = changes.groupBy ?? query.groupBy;
  const having = changes.having ?? query.having;
  const asOf = query.asOf ?? new AsOf();
  const { joinFilters, subSelects } = deriveJoins(columns, groupBy, orderBy, filter, having, asOf);
  const result = new OrderedQuerySpecification(
    columns, filter, orderBy, groupBy, changes.limit ?? query.limit, query.table, joinFilters, changes.distinct ?? query.distinct,
    changes.offset ?? query.offset, having, subSelects, query.joins);
  result.asOf = query.asOf;
  return result;
}

/** A SELECT of every column of `query`, which it reads under a name of its own. */
export function selectOver(query: OrderedQuerySpecification): { query: OrderedQuerySpecification; alias: TableAlias } {
  const alias = new TableAlias(labelled(query), `relation${relationNumber()}`);
  const columns = query.columns.map(c => new Alias(alias.column(columnName(c), columnType(c)), columnName(c)));
  return { query: buildQuerySpecification(null, null, columns, alias, new NoOperation()), alias };
}

/** The column of `query`'s select list that `column` is, or undefined if the query does not show it. */
export function shownColumn(query: OrderedQuerySpecification, column: RelationalOperationElement): RelationalOperationElement | undefined {
  const ref = columnOf(column);
  return query.columns.find(shown => {
    const element = shown instanceof Alias ? shown.element : shown;
    return shown === column || element === column || (ref !== undefined && columnOf(element) === ref);
  });
}

/** The sorts, which are of the columns `query` shows, as a SELECT over it reads them: the columns of `alias`. */
export function ownSorts(query: OrderedQuerySpecification, alias: TableAlias, sorts: readonly SortOperation[]): SortOperation[] {
  return sorts.map(sort => {
    const found = shownColumn(query, sort.column);
    if (found === undefined) {
      throw new Error(`The rows after a limit or an offset are ordered by the columns of the result: ${pyList(query.columns.map(columnName))} (result["name"].ascending())`);
    }
    return new SortOperation(new ColumnWithJoin(alias.column(columnName(found), columnType(found)), undefined), sort.direction, sort.nullsFirst);
  });
}

/** Whether every sort of the query is of a column it shows, as SELECT DISTINCT ... ORDER BY needs. */
export function ordersByWhatItShows(query: OrderedQuerySpecification): boolean {
  return query.orderBy.every(sort => shownColumn(query, sort.column) !== undefined);
}

/**
 * Each distinct row of the query once. A SELECT is distinct and ordered at once, so a query that is only ordered, by columns it shows, is
 * distinct in its own select.
 */
export function madeDistinct(query: OrderedQuerySpecification): OrderedQuerySpecification {
  if (stage(query) > DISTINCT && !(stage(query) === SORT && ordersByWhatItShows(query))) query = selectOver(query).query;
  return withClauses(query, { distinct: true });
}

/**
 * What a sort orders by: a column and the joins to reach it. Any other expression, such as an aggregate, is its own target, so sorting by an
 * expression again adds a sort.
 */
export const expressionIds = new WeakMap<object, number>();
export let nextExpressionId = 1;
export function sortTarget(sort: SortOperation): string {
  const column = sort.column;
  if (column instanceof Alias) return JSON.stringify(['alias', column.name]);   // a column of the select, by the name it is shown under
  if (!(column instanceof ColumnWithJoin)) {
    if (!expressionIds.has(column)) expressionIds.set(column, nextExpressionId++);
    return JSON.stringify(['expression', expressionIds.get(column)]);
  }
  const joins = column.parent === undefined ? [] : [...column.parent.ancestors(true)].map(step => step.join.name);
  return JSON.stringify([column.column.ownerName, column.column.name, joins]);
}

/**
 * The rows of the query in the order of `sorts`, which are of the columns it shows. A column sorted again is ordered as the later sort asks,
 * and the earlier sorts order the rows it leaves tied.
 */
export function sortedBy(query: OrderedQuerySpecification, given: readonly SortOperation[]): OrderedQuerySpecification {
  let sorts = [...given];
  if (stage(query) > SORT) {
    const inner = query;
    const over = selectOver(inner);
    query = over.query;
    sorts = ownSorts(inner, over.alias, sorts);
  }
  const resorted = new Set(sorts.map(sortTarget));
  return withClauses(query, { orderBy: [...sorts, ...query.orderBy.filter(s => !resorted.has(sortTarget(s)))] });
}

/** The rows of the query after the first `count` of them. */
export function dropped(query: OrderedQuerySpecification, count: number): OrderedQuerySpecification {
  if (stage(query) >= TAKE) query = selectOver(query).query;
  return withClauses(query, { offset: query.offset === undefined ? count : query.offset + count });
}

/** The first `count` rows of the query. */
export function taken(query: OrderedQuerySpecification, count: number): OrderedQuerySpecification {
  return withClauses(query, { limit: query.limit === undefined ? count : Math.min(query.limit, count) });
}

/** A column with any alias around it taken off. */
export function unaliased(op: unknown): unknown {
  return op instanceof Alias ? unaliased(op.element) : op;
}

/** The joined table's column, read through the join. */
export function asOfColumn(column: Column, node: JoinTreeNodeOperation): ColumnWithJoin {
  return new ColumnWithJoin(new Column(column.name, column.type, column.ownerRelation), node);
}

/** The root table's column: it is read directly, with no join. */
export function asOfRootColumn(column: Column): Column {
  return new Column(column.name, column.type, column.ownerRelation);
}

/** `start <= point AND end > point` (or `end IS NULL` when open ends are NULL). */
export function asOfIntervalContains(start: Column, end: Column, point: Column, infiniteDatetime: string | undefined, node: JoinTreeNodeOperation): Operation {
  const afterStart = new ComparisonOperation(asOfColumn(start, node), ComparisonOperator.LESS_THAN_OR_EQUAL_TO, point);
  let beforeEnd: Operation = new ComparisonOperation(asOfColumn(end, node), ComparisonOperator.GREATER_THAN, point);
  if (infiniteDatetime === undefined) beforeEnd = new LogicalOperation(beforeEnd, LogicalOperator.OR, new IsNullOperation(asOfColumn(end, node)));
  return new LogicalOperation(afterStart, LogicalOperator.AND, beforeEnd);
}

/** The root row's point on the business-date axis: its date, or the start of its interval. */
export function asOfBusinessPoint(root: MilestoningColumns | undefined): Column | undefined {
  if (root instanceof SingleBusinessDateColumn || root instanceof BusinessDateAndProcessingTemporalColumns) return root.businessDateColumn;
  if (root instanceof BusinessDateRangeColumns) return root.businessDateFromColumn;
  return undefined;
}

/** The root row's point on the processing axis: its snapshot time, or the start of its interval. */
export function asOfProcessingPoint(root: MilestoningColumns | undefined): Column | undefined {
  if (root instanceof SingleProcessingDatetimeColumn) return root.processingDatetimeColumn;
  if (root !== undefined && hasProcessingRange(root)) return root.startAtColumn;
  return undefined;
}

/**
 * Join condition pinning a joined milestoned table to the root row's own point in time.
 *
 * The child version chosen is the one that applied when the root row was recorded (processing axis) and for the root row's
 * business date (business axis), so later changes to the child never alter rows already in the view. Throws
 * ViewDefinitionError when the root has no corresponding axis.
 */
export function buildAsOfJoinCondition(rootTable: Table, node: JoinTreeNodeOperation): Operation | null {
  const childTable = node.join.table;
  const child = milestoningColumnsOf(childTable);
  if (child === undefined) return null;
  const root = milestoningColumnsOf(rootTable);
  const where = `'${node.join.name}' (${childTable.name}) joined from ${rootTable.name}`;
  const conditions: Operation[] = [];

  if (child instanceof SingleProcessingDatetimeColumn || hasProcessingRange(child)) {
    const point = asOfProcessingPoint(root);
    if (point === undefined) throw new ViewDefinitionError(`${where} is processing-temporal, but ${rootTable.name} has no processing time to anchor it to`);
    if (child instanceof SingleProcessingDatetimeColumn) {
      conditions.push(new ComparisonOperation(asOfColumn(child.processingDatetimeColumn, node), ComparisonOperator.EQUAL, asOfRootColumn(point)));
    } else {
      conditions.push(asOfIntervalContains(child.startAtColumn, child.endAtColumn, asOfRootColumn(point), child.processingInfiniteDatetime, node));
    }
  }

  if (child instanceof SingleBusinessDateColumn || child instanceof BusinessDateAndProcessingTemporalColumns || child instanceof BusinessDateRangeColumns) {
    const point = asOfBusinessPoint(root);
    if (point === undefined) throw new ViewDefinitionError(`${where} has a business date, but ${rootTable.name} has no business date to anchor it to`);
    if (child instanceof BusinessDateRangeColumns) {
      conditions.push(asOfIntervalContains(child.businessDateFromColumn, child.businessDateToColumn, asOfRootColumn(point), child.businessInfiniteDatetime, node));
    } else {
      conditions.push(new ComparisonOperation(asOfColumn(child.businessDateColumn, node), ComparisonOperator.EQUAL, asOfRootColumn(point)));
    }
  }
  return andAll(conditions);
}

/** The joins a view needs, ancestors first. */
export function viewJoinNodes(view: View): JoinTreeNodeOperation[] {
  return withAncestors(requiredJoinNodes([...view.columns, ...view.groupBy, view.filter]));
}

/** Throws ViewDefinitionError unless every joined milestoned table can be pinned to the root row's point in time. */
export function checkViewJoins(view: View): void {
  for (const node of viewJoinNodes(view)) {
    for (const step of node.ancestors(true)) {
      if (step.businessDate !== null || step.processingDatetime !== null) {
        throw new ViewDefinitionError(
          `'${step.join.name}' was given a date, but a view has no dates: each joined table is pinned to the point in time of the row it is joined from`);
      }
    }
    buildAsOfJoinCondition(view.table, node);
  }
}


/**
 * The names of the data stores of the tables a query reads, in the order they are first met: its table, the relations it joins, and those its expressions
 * read through (the steps of a navigation, and the queries that stand for the steps it only asks the existence of). A table made by hand, outside a
 * mapping, has none.
 */
export function storesRead(query: QueryExpression): string[] {
  const found: string[] = [];
  const add = (stores: string[]): void => { for (const store of stores) if (!found.includes(store)) found.push(store); };
  if (query instanceof UnionOperation) {
    add(storesRead(query.left));
    add(storesRead(query.right));
    return found;
  }
  if (!(query instanceof QuerySpecification)) return found;
  const sorts = query instanceof OrderedQuerySpecification ? query.orderBy.map(s => s.column) : [];
  const nodes = withAncestors(requiredJoinNodes([...query.columns, query.filter, ...query.groupBy, query.having, ...sorts]));
  for (const relation of [query.table, ...query.joins.map(j => j.target), ...nodes.map(node => node.join.target)]) {
    add(storesOf(relation));
    // a query read as a relation (a step of a result, a join of two) reads the stores of the query itself
    if (relation instanceof TableAlias && relation.relation instanceof QueryExpression && relation.reads.length === 0) add(storesRead(relation.relation));
  }
  for (const sub of query.subSelects.values()) add(storesRead(sub));
  return found;
}
