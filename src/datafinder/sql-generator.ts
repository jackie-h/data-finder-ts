import { Attribute, Comparand } from './attribute';
import {
  RelationalOperationElement,
  Operation,
  NoOperation,
  ConstantOperation,
  StringConstantOperation,
  IntegerConstantOperation,
  FloatConstantOperation,
  DateConstantOperation,
  DateTimeConstantOperation,
  BooleanConstantOperation,
  Decimal,
  DecimalConstantOperation,
  LogicalOperation,
  LogicalOperator,
  ComparisonOperation,
  ComparisonOperator,
  IsNullOperation,
  IsNotNullOperation,
  InOperation,
  NotInOperation,
  NotOperation,
  AggregateOperation,
  AggregateOperator,
  ScalarFunctionOperation,
  ScalarFunction,
  VectorValue,
  VECTOR_METRICS,
  DateExtractOperation,
  DateArithmeticOperation,
  DateDiffOperation,
  WindowFunction,
  WindowFunctionOperation,
  WindowSpecification,
  Column,
  ColumnWithJoin,
  Table,
  JoinOperation,
  JoinTreeNodeOperation,
  SortOperation,
  SortDirection,
  DatePart,
  CountAllOperation,
  UnaryOperation,
  Alias,
  DateOnly,
  LIKE_ESCAPE,
  ExistsOperation,
  NotExistsOperation,
  QuerySpecification,
  OrderedQuerySpecification,
  QueryExpression,
  RelationExistsOperation,
  JoinKind,
  UnionOperation,
  BinaryOperation,
  CaseOperation,
  ConcatOperation,
  DateTruncOperation,
  RecentDayOfWeekOperation,
  CurrentDateOperation,
  CurrentTimestampOperation,
  ArithmeticOperation,
  IntervalOperation,
  IntervalConstantOperation,
  ArithmeticOperator,
  containsAggregate,
  containsAggregateOrWindow,
  Relation,
  NamedRelation,
  TableAlias,
} from '../model/relational';
import {
  MilestonedTable,
  BiTemporalColumns,
  BusinessDateAndProcessingTemporalColumns,
  BusinessDateRangeColumns,
  type ProcessingRangeColumns,
  MilestoningColumns,
  ProcessingTemporalColumns,
  SingleBusinessDateColumn,
  SingleProcessingDatetimeColumn,
  AsOf,
  hasProcessingRange,
  milestoningColumnsOf,
} from '../model/milestoning';
import { View, ViewDefinitionError } from '../model/view';
import { BooleanAttribute, DateAttribute, DateTimeAttribute } from './typed-attributes';
import { StringFunctionOperation } from './scalar-functions';
import { toSnakeCase } from './naming';
import { DialectName, POSTGRES, SqlDialect, dialectOf, sortSuffix } from './dialect';

class TableAliasColumn extends RelationalOperationElement {
  constructor(readonly column: Column, readonly tableAlias: TableAlias) { super(); }
}

const JOIN_WORDS: Record<JoinKind, string> = {
  [JoinKind.INNER]: 'INNER', [JoinKind.LEFT]: 'LEFT OUTER', [JoinKind.RIGHT]: 'RIGHT OUTER', [JoinKind.FULL]: 'FULL OUTER',
};

/** A join as it is written: its kind, the relation it reads (under its alias), its ON condition, and the filter ANDed to that. */
class Join {
  constructor(
    readonly kind: JoinKind,
    readonly target: TableAlias,
    readonly condition: string,
    readonly filterSql?: string,
  ) {}
}

/** The key of the join that a node has for what the query reads outside its WHERE, where the node is joined twice. */
class ProjectionJoin {
  constructor(readonly node: JoinTreeNodeOperation) {}
}

/** The key of the table that a to-many step has inside the subquery of an aggregate of it, apart from any join the query has of that step. */
class CorrelatedStep {
  constructor(readonly node: JoinTreeNodeOperation) {}
}

/**
 * What a join's table alias is kept under: its node, or, for the second join of a node that is joined twice, that node's projection join, or,
 * in the subquery of an aggregate of a to-many step, the step's own key there.
 */
type JoinKey = JoinTreeNodeOperation | ProjectionJoin | CorrelatedStep;

function sqlFormatDatetime(value: Date): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `'${pad(value.getUTCFullYear(), 4)}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())} ${pad(value.getUTCHours())}:${pad(value.getUTCMinutes())}:${pad(value.getUTCSeconds())}'`;
}

function sqlFormatDate(value: Date): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `'${pad(value.getUTCFullYear(), 4)}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}'`;
}

const LOGICAL_OPERATOR_STR: Record<LogicalOperator, string> = {
  [LogicalOperator.AND]: ' AND ',
  [LogicalOperator.OR]: ' OR ',
};

const COMPARISON_OPERATOR_STR: Record<ComparisonOperator, string> = {
  [ComparisonOperator.EQUAL]: ' = ',
  [ComparisonOperator.NOT_EQUAL]: ' <> ',
  [ComparisonOperator.LESS_THAN]: ' < ',
  [ComparisonOperator.GREATER_THAN]: ' > ',
  [ComparisonOperator.LESS_THAN_OR_EQUAL_TO]: ' <= ',
  [ComparisonOperator.GREATER_THAN_OR_EQUAL_TO]: ' >= ',
  [ComparisonOperator.LIKE]: ' LIKE ',
  [ComparisonOperator.NOT_LIKE]: ' NOT LIKE ',
  [ComparisonOperator.MATCHES]: ' MATCHES ',   // written by the dialect, see buildFilter
};

const AGGREGATE_SQL_NAMES: Partial<Record<AggregateOperator, string>> = {
  [AggregateOperator.AVERAGE]: 'AVG',
};

/**
 * Comparisons that are never true for a missing value. Legend guards these on an optional property with IS NOT NULL;
 * it does not guard `=` (which a missing value never matches either). A `<>` of a column and a value is not guarded but
 * widened: `<> x OR IS NULL`.
 */
const GUARDED_COMPARISONS = new Set<ComparisonOperator>([
  ComparisonOperator.LESS_THAN, ComparisonOperator.GREATER_THAN, ComparisonOperator.LESS_THAN_OR_EQUAL_TO,
  ComparisonOperator.GREATER_THAN_OR_EQUAL_TO, ComparisonOperator.LIKE,
]);

const WINDOW_SQL_NAMES: Record<WindowFunction, string> = {
  [WindowFunction.ROW_NUMBER]: 'ROW_NUMBER',
  [WindowFunction.RANK]: 'RANK',
  [WindowFunction.DENSE_RANK]: 'DENSE_RANK',
  [WindowFunction.NTILE]: 'NTILE',
  [WindowFunction.LAG]: 'LAG',
  [WindowFunction.LEAD]: 'LEAD',
  [WindowFunction.FIRST_VALUE]: 'FIRST_VALUE',
  [WindowFunction.LAST_VALUE]: 'LAST_VALUE',
  [WindowFunction.CUME_DIST]: 'CUME_DIST',
  [WindowFunction.PERCENT_RANK]: 'PERCENT_RANK',
};

/** The SQL name of each scalar function that is one function of the database (the name of a day is spelled out). */
const SCALAR_SQL_NAMES: Partial<Record<ScalarFunction, string>> = {
  [ScalarFunction.ABS]: 'ABS',
  [ScalarFunction.CEILING]: 'CEILING',
  [ScalarFunction.FLOOR]: 'FLOOR',
  [ScalarFunction.MOD]: 'MOD',
  [ScalarFunction.POWER]: 'POWER',
  [ScalarFunction.SQRT]: 'SQRT',
  [ScalarFunction.ROUND]: 'ROUND',
  [ScalarFunction.UPPER]: 'UPPER',
  [ScalarFunction.LOWER]: 'LOWER',
  [ScalarFunction.TRIM]: 'TRIM',
  [ScalarFunction.LTRIM]: 'LTRIM',
  [ScalarFunction.RTRIM]: 'RTRIM',
  [ScalarFunction.LENGTH]: 'LENGTH',
  [ScalarFunction.REVERSE]: 'REVERSE',
  [ScalarFunction.LEFT]: 'LEFT',
  [ScalarFunction.RIGHT]: 'RIGHT',
  [ScalarFunction.REPEAT]: 'REPEAT',
  [ScalarFunction.REPLACE]: 'REPLACE',
  [ScalarFunction.SUBSTRING]: 'SUBSTRING',
  [ScalarFunction.COALESCE]: 'COALESCE',
  [ScalarFunction.SIN]: 'SIN',
  [ScalarFunction.COS]: 'COS',
  [ScalarFunction.TAN]: 'TAN',
  [ScalarFunction.ASIN]: 'ASIN',
  [ScalarFunction.ACOS]: 'ACOS',
  [ScalarFunction.ATAN]: 'ATAN',
  [ScalarFunction.ATAN2]: 'ATAN2',
  [ScalarFunction.EXP]: 'EXP',
  [ScalarFunction.LOG]: 'LN',
};

function constantValueString(op: ConstantOperation, d: SqlDialect): string {
  if (op instanceof StringConstantOperation) return d.stringLiteral(op.value);
  if (op instanceof DateConstantOperation) return sqlFormatDate(op.value);
  if (op instanceof DateTimeConstantOperation) return sqlFormatDatetime(op.value);
  if (op instanceof IntegerConstantOperation) return String(op.value);
  if (op instanceof FloatConstantOperation) return Number.isInteger(op.value) && Math.abs(op.value) < 1e21 ? op.value.toFixed(1) : String(op.value); // 200.0, so it stays a float
  if (op instanceof BooleanConstantOperation) return op.value ? 'TRUE' : 'FALSE';
  // a decimal is the DECIMAL it is, from its digits as text; a number is written as it is
  if (op instanceof DecimalConstantOperation) return op.decimal === undefined ? String(op.value) : `CAST('${op.decimal.text}' AS DECIMAL(${op.decimal.precision}, ${op.decimal.scale}))`;
  if (op instanceof IntervalConstantOperation) return "INTERVAL '" + op.value.totalSeconds() + "' SECOND";
  if (op instanceof CurrentDateOperation) return 'CURRENT_DATE';
  if (op instanceof CurrentTimestampOperation) return 'CURRENT_TIMESTAMP';
  throw new Error('Unknown constant operation');
}

/** A constant in the select list. A bare quoted literal would come back as text, so dates are typed. */
function selectedConstantString(op: ConstantOperation, d: SqlDialect): string {
  if (op instanceof DateTimeConstantOperation) return 'TIMESTAMP ' + constantValueString(op, d);
  if (op instanceof DateConstantOperation) return 'DATE ' + constantValueString(op, d);
  return constantValueString(op, d);
}

/** The arithmetic that is `copy` of `of`, as it says its operands are integers. */
function withIntegerOperands(copy: ArithmeticOperation, of: ArithmeticOperation): ArithmeticOperation {
  copy.integerOperands = of.integerOperands;
  return copy;
}

function windowSpecToString(window: WindowSpecification, d: SqlDialect): string {
  const parts: string[] = [];
  if (window.partitionBy.length > 0) {
    parts.push('PARTITION BY ' + window.partitionBy.map(p => sqlOperationToString(p, d)).join(', '));
  }
  if (window.orderBy.length > 0) {
    parts.push('ORDER BY ' + window.orderBy.map(s =>
      sqlOperationToString(s.column, d) + sortSuffix(s),
    ).join(', '));
  }
  return 'OVER (' + parts.join(' ') + ')';
}

const ARITHMETIC_PRECEDENCE: Record<ArithmeticOperator, number> = {
  [ArithmeticOperator.ADD]: 1,
  [ArithmeticOperator.SUBTRACT]: 1,
  [ArithmeticOperator.MULTIPLY]: 2,
  [ArithmeticOperator.DIVIDE]: 2,
};

/**
 * Whether `child` must be parenthesised as an operand of `parent`: it binds more loosely than the parent, or it
 * is the right operand of a - or / and binds equally (a - (b - c) is not a - b - c).
 */
export function arithmeticNeedsParentheses(parent: ArithmeticOperation, child: RelationalOperationElement, onRight: boolean): boolean {
  if (!(child instanceof ArithmeticOperation)) return false;
  const here = ARITHMETIC_PRECEDENCE[parent.operator];
  const there = ARITHMETIC_PRECEDENCE[child.operator];
  return there < here || (there === here && onRight
    && (parent.operator === ArithmeticOperator.SUBTRACT || parent.operator === ArithmeticOperator.DIVIDE));
}

function operandString(operation: RelationalOperationElement, d: SqlDialect): string {
  return operation instanceof ConstantOperation ? constantValueString(operation, d) : sqlOperationToString(operation, d);
}

/**
 * A condition or CASE already written as SQL, to be selected as a column. It is rendered while the query is being
 * built, where its columns can be resolved to table aliases, not when the text of the select is put together.
 */
class RenderedSql extends RelationalOperationElement {
  constructor(readonly sql: string) { super(); }
}

function isCondition(op: unknown): boolean {
  return op instanceof ComparisonOperation || op instanceof LogicalOperation || op instanceof IsNullOperation
    || op instanceof IsNotNullOperation || op instanceof InOperation || op instanceof NotInOperation
    || op instanceof ExistsOperation || op instanceof NotExistsOperation || op instanceof RelationExistsOperation || op instanceof NotOperation;
}

/**
 * `INTERVAL '5' DAY` in the units ANSI has (YEAR, MONTH, DAY, HOUR, MINUTE, SECOND): a week is 7 days and a microsecond a millionth of a
 * second.
 */
export function intervalString(n: number, unit: DatePart): string {
  if (unit === DatePart.WEEK) { n *= 7; unit = DatePart.DAY; }
  else if (unit === DatePart.MICROSECOND) {
    const sign = n < 0 ? '-' : '';
    const whole = Math.trunc(Math.abs(n) / 1_000_000);
    return `INTERVAL '${sign}${whole}.${String(Math.abs(n) % 1_000_000).padStart(6, '0')}' SECOND`;
  } else if (unit === DatePart.QUARTER || unit === DatePart.ISODOW || unit === DatePart.DOY) {
    throw new Error(`A length of time is not counted in ${unit}`);
  }
  return `INTERVAL '${n}' ${unit}`;
}

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function sqlOperationToString(operation: RelationalOperationElement, d: SqlDialect): string {
  if (operation instanceof TableAliasColumn) {
    return operation.tableAlias.name + '.' + operation.column.name;
  }
  if (operation instanceof WindowFunctionOperation) {
    const fn = WINDOW_SQL_NAMES[operation.func];
    const parts: string[] = [];
    if (operation.element !== null && operation.element !== undefined) {
      parts.push(sqlOperationToString(operation.element, d));
    }
    if (operation.secondArg !== undefined) parts.push(String(operation.secondArg));
    for (const arg of operation.extraArgs) {
      parts.push(typeof arg === 'string' ? d.stringLiteral(arg) : String(arg));
    }
    const sql = fn + '(' + parts.join(', ') + ')';
    return sql + (operation.window !== undefined ? ' ' + windowSpecToString(operation.window, d) : ' OVER ()');
  }
  if (operation instanceof AggregateOperation && operation.operator === AggregateOperator.COUNT_DISTINCT) {
    return 'COUNT(DISTINCT ' + sqlOperationToString(operation.element, d) + ')';
  }
  if (operation instanceof AggregateOperation && operation.operator === AggregateOperator.STRING_AGG) {
    let sql = d.stringAgg(
      sqlOperationToString(operation.element, d),
      d.stringLiteral(operation.separator ?? ''),
      operation.orderBy.map(s => ({ expression: sqlOperationToString(s.column, d), descending: s.direction === SortDirection.DESC, nullsFirst: s.nullsFirst })),
      operation.window !== undefined,
    );
    if (operation.window !== undefined) sql += ' ' + windowSpecToString(operation.window, d);
    return sql;
  }
  if (operation instanceof AggregateOperation
      && (operation.operator === AggregateOperator.PERCENTILE_CONT || operation.operator === AggregateOperator.PERCENTILE_DISC)) {
    // ANSI's ordered-set aggregate: the fraction is the argument, and the values it is taken from are ordered in the group. A continuous
    // percentile interpolates, so it takes the values as floating point
    let values = sqlOperationToString(operation.element, d);
    if (operation.operator === AggregateOperator.PERCENTILE_CONT) values = `CAST(${values} AS ${d.doubleType})`;
    return `${operation.operator}(${operation.fraction}) WITHIN GROUP (ORDER BY ${values}${d.percentileOrdering(operation.fromLargest)})`;
  }
  if (operation instanceof AggregateOperation) {
    const fn = AGGREGATE_SQL_NAMES[operation.operator] ?? operation.operator;
    let sql = fn + '(' + sqlOperationToString(operation.element, d) + ')';
    if (operation.window !== undefined) {
      sql += ' ' + windowSpecToString(operation.window, d);
    }
    return sql;
  }
  if (operation instanceof ScalarFunctionOperation && operation.func === ScalarFunction.DAY_NAME) {
    // the name of the day is spelled out, as there is no standard function for it
    const whens = DAY_NAMES.map((name, i) => `WHEN ${i + 1} THEN '${name}'`).join(' ');
    return `CASE ${d.isoDayOfWeek(sqlOperationToString(operation.element, d))} ${whens} END`;
  }
  if (operation instanceof ScalarFunctionOperation && VECTOR_METRICS.has(operation.func)) {
    const [vector] = operation.extraArgs;
    if (!(vector instanceof VectorValue)) throw new Error(`${operation.func} compares a vector column with a vector`);
    return d.vectorDistance(operation.func, sqlOperationToString(operation.element, d), vector);
  }
  if (operation instanceof ScalarFunctionOperation) {
    const fn = SCALAR_SQL_NAMES[operation.func]!;
    const parts: string[] = [sqlOperationToString(operation.element, d)];
    if (operation.secondArg !== undefined) parts.push(String(operation.secondArg));
    for (const arg of operation.extraArgs) {
      parts.push(typeof arg === 'string' ? d.stringLiteral(arg) : String(arg));
    }
    const sql = fn + '(' + parts.join(', ') + ')';
    return operation.cast ? 'CAST(' + sql + ' AS ' + operation.cast + ')' : sql;
  }
  if (operation instanceof DateExtractOperation) {
    const element = sqlOperationToString(operation.element, d);
    return operation.part === DatePart.ISODOW ? d.isoDayOfWeek(element) : 'EXTRACT(' + operation.part + ' FROM ' + element + ')';
  }
  if (operation instanceof RecentDayOfWeekOperation) {
    const date = 'CAST(' + sqlOperationToString(operation.element, d) + ' AS DATE)';
    // the days back to that day of the week: 0 to 6 on or before the date, 1 to 7 before it
    const back = `((${d.isoDayOfWeek(date)} - ${operation.day} + ${operation.inclusive ? 7 : 6}) % 7${operation.inclusive ? '' : ' + 1'})`;
    return `(${date} - CAST(${back} AS INTEGER))`;
  }
  if (operation instanceof DateTruncOperation) {
    return "CAST(DATE_TRUNC('" + operation.part.toLowerCase() + "', " + sqlOperationToString(operation.element, d) + ') AS DATE)';
  }
  if (operation instanceof DateArithmeticOperation) {
    const op = operation.isAdd ? '+' : '-';
    const moved = `${sqlOperationToString(operation.element, d)} ${op} ${intervalString(operation.n, operation.unit)}`;
    // a date moved by days, months or years is a date: DuckDB and Postgres make it a timestamp at midnight
    return columnType(operation.element).toUpperCase() === 'DATE' ? `CAST(${moved} AS DATE)` : moved;
  }
  if (operation instanceof DateDiffOperation) {
    const other = operation.other instanceof RelationalOperationElement
      ? sqlOperationToString(operation.other, d)
      : operation.other instanceof DateOnly ? sqlFormatDate(operation.other) : sqlFormatDatetime(operation.other);
    return d.dateDiff(operation.unit, sqlOperationToString(operation.element, d), other);
  }
  if (operation instanceof CountAllOperation) return 'COUNT(*)';
  if (operation instanceof ConstantOperation) return selectedConstantString(operation, d);
  if (operation instanceof RenderedSql) return operation.sql;
  if (operation instanceof ConcatOperation) return operation.parts.map(part => operandString(part, d)).join(' || ');
  if (operation instanceof IntervalOperation) { // the timestamps are typed, as a select list's constants are
    return sqlOperationToString(operation.left, d) + ' - ' + sqlOperationToString(operation.right, d);
  }
  if (operation instanceof ArithmeticOperation) {
    let left = operandString(operation.left, d);
    let right = operandString(operation.right, d);
    if (arithmeticNeedsParentheses(operation, operation.left, false)) left = '(' + left + ')';
    if (arithmeticNeedsParentheses(operation, operation.right, true)) right = '(' + right + ')';
    // a division is a double, but Postgres divides an integer by an integer as integers: 1 / 2 is 0
    if (operation.operator === ArithmeticOperator.DIVIDE && operation.integerOperands) left = 'CAST(' + left + ' AS ' + d.doubleType + ')';
    return left + ' ' + operation.operator + ' ' + right;
  }
  if (operation instanceof Alias) {
    return sqlOperationToString(operation.element, d) + ' AS ' + d.quoteIdentifier(operation.name);
  }
  throw new TypeError('Unknown operation in sqlOperationToString: ' + operation.constructor.name);
}

function embeddedOf(ref: Attribute | ColumnWithJoin): Attribute | ColumnWithJoin | undefined {
  return ref instanceof Attribute ? ref.embedded() : ref.embedded;
}

function findColumn(operation: RelationalOperationElement): ColumnWithJoin {
  if (operation instanceof UnaryOperation) return findColumn(operation.element);
  if (operation instanceof ColumnWithJoin) return operation;
  if (operation instanceof Column) return new ColumnWithJoin(operation); // a column of a query a class is mapped to
  throw new TypeError('Cannot find ColumnWithJoin in: ' + operation.constructor.name);
}

function openEndClause(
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
function andAll(ops: (Operation | null)[]): Operation | null {
  const present = ops.filter((op): op is Operation => op !== null);
  if (present.length === 0) return null;
  return present.slice(1).reduce<Operation>((left, right) => new LogicalOperation(left, LogicalOperator.AND, right), present[0]);
}

/** The table's processing range contains the processing time, or its processing snapshot column equals it. */
function processingPredicate(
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

function snapshotAttribute(mc: SingleProcessingDatetimeColumn, joinNode?: JoinTreeNodeOperation): DateTimeAttribute {
  const column = mc.processingDatetimeColumn;
  return new DateTimeAttribute('processing_datetime', column.name, column.type, column.ownerRelation, joinNode);
}

/** The start and the end of the processing range of the table, read through the step. */
function processingInterval(mc: ProcessingRangeColumns, joinNode?: JoinTreeNodeOperation): [DateTimeAttribute, DateTimeAttribute] {
  const { startAtColumn: start, endAtColumn: end } = mc;
  return [new DateTimeAttribute('start_at', start.name, start.type, start.ownerRelation, joinNode),
          new DateTimeAttribute('end_at', end.name, end.type, end.ownerRelation, joinNode)];
}

/** The start and the end of the business range of the table, read through the step. */
function businessInterval(mc: BusinessDateRangeColumns, joinNode?: JoinTreeNodeOperation): [DateAttribute, DateAttribute] {
  const { businessDateFromColumn: start, businessDateToColumn: end } = mc;
  return [new DateAttribute('business_date_from', start.name, start.type, start.ownerRelation, joinNode),
          new DateAttribute('business_date_to', end.name, end.type, end.ownerRelation, joinNode)];
}

/** The business date column of the table, read through the step. */
function businessDateAttribute(mc: SingleBusinessDateColumn | BusinessDateAndProcessingTemporalColumns, joinNode?: JoinTreeNodeOperation): DateAttribute {
  const column = mc.businessDateColumn;
  return new DateAttribute('business_date', column.name, column.type, column.ownerRelation, joinNode);
}

/** The table's processing range overlaps the processing range, or its processing snapshot column is within it. */
function processingRangePredicate(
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
function businessPredicate(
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
function businessRangePredicate(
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
function buildMilestoningFilterOperation(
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
function buildMilestoningFilterOperationForDateRange(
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
function milestoningFilter(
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

type RefVisitor = (ref: Attribute | ColumnWithJoin) => void;

type NodeVisitor = (node: JoinTreeNodeOperation) => void;

/**
 * Call `visit` for every Attribute/ColumnWithJoin referenced anywhere in `op`, and `visitExists` for the
 * join node of every exists()/notExists(). The latter are not attribute references, so they don't count
 * against whether other references to the same node can be satisfied by an embedded alternate.
 */
function walkRefs(
  op: RelationalOperationElement | null | undefined,
  visit: RefVisitor,
  visitExists?: NodeVisitor,
): void {
  if (op === null || op === undefined) return;
  if (op instanceof Attribute || op instanceof ColumnWithJoin) {
    visit(op);
  } else if (op instanceof ExistsOperation || op instanceof NotExistsOperation) {
    visitExists?.(op.node);
  } else if (op instanceof AggregateOperation) {
    walkRefs(op.element, visit, visitExists);
    if (op.window) walkWindowSpec(op.window, visit, visitExists);
    for (const sort of op.orderBy) walkRefs(sort, visit, visitExists);
  } else if (op instanceof WindowFunctionOperation) {
    if (op.element) walkRefs(op.element, visit, visitExists);
    if (op.window) walkWindowSpec(op.window, visit, visitExists);
  } else if (op instanceof DateDiffOperation) {
    walkRefs(op.element, visit, visitExists);
    if (op.other instanceof RelationalOperationElement) walkRefs(op.other, visit, visitExists);
  } else if (op instanceof ScalarFunctionOperation || op instanceof DateExtractOperation || op instanceof DateTruncOperation ||
             op instanceof DateArithmeticOperation ||
             op instanceof IsNullOperation || op instanceof IsNotNullOperation ||
             op instanceof InOperation || op instanceof NotInOperation || op instanceof NotOperation) {
    walkRefs((op as UnaryOperation).element, visit, visitExists);
  } else if (op instanceof Alias) {
    walkRefs(op.element, visit, visitExists);
  } else if (op instanceof ConcatOperation) {
    for (const part of op.parts) walkRefs(part, visit, visitExists);
  } else if (op instanceof ArithmeticOperation || op instanceof IntervalOperation) {
    walkRefs(op.left, visit, visitExists);
    walkRefs(op.right, visit, visitExists);
  } else if (op instanceof CaseOperation) {
    walkRefs(op.condition, visit, visitExists);
    walkRefs(op.then, visit, visitExists);
    walkRefs(op.fallback, visit, visitExists);
  } else if (op instanceof SortOperation) {
    walkRefs(op.column, visit, visitExists);
  } else if (op instanceof LogicalOperation || op instanceof ComparisonOperation) {
    walkRefs((op as any).left, visit, visitExists);
    walkRefs((op as any).right, visit, visitExists);
  }
}

function walkWindowSpec(window: WindowSpecification, visit: RefVisitor, visitExists?: NodeVisitor): void {
  for (const p of window.partitionBy) walkRefs(p, visit, visitExists);
  for (const s of window.orderBy) walkRefs(s.column, visit, visitExists);
}

/**
 * Translate property-equality filters given to a related finder (e.g. `ef.projects({ code: 'ALPHA' })`)
 * into a relational filter on the join node. `columnMap` maps property ids to [column, type, table].
 */
function buildJoinFilterFromProperties(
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
    else if (typeof value === 'number') constant = Number.isInteger(value) ? new IntegerConstantOperation(value) : new FloatConstantOperation(value);
    else if (value instanceof Date) constant = type.toUpperCase() === 'DATE' ? new DateConstantOperation(value) : new DateTimeConstantOperation(value);
    else constant = new StringConstantOperation(String(value));
    ops.push(new ComparisonOperation(col, ComparisonOperator.EQUAL, constant));
  }
  return ops.reduce((acc, op) => new LogicalOperation(acc, LogicalOperator.AND, op));
}

/**
 * The nodes plus every ancestor, each once, ancestors first. The SQL generator joins a node's
 * ancestors whenever it joins the node, so each of them needs its join filter set too, not only the
 * nodes an expression refers to directly.
 */
function withAncestors(nodes: Iterable<JoinTreeNodeOperation>): JoinTreeNodeOperation[] {
  const ordered = new Set<JoinTreeNodeOperation>();
  const add = (node: JoinTreeNodeOperation): void => {
    if (ordered.has(node)) return;
    if (node.parent !== undefined) add(node.parent);
    ordered.add(node);
  };
  for (const node of nodes) add(node);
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
function hasKeys(join: JoinOperation): boolean {
  try { join.keys(); return true; } catch { return false; }
}

function existsOnlyNodes(expressions: (RelationalOperationElement | undefined)[]): JoinTreeNodeOperation[] {
  const required = new Set<JoinTreeNodeOperation>();
  const referenced = new Set<JoinTreeNodeOperation>();
  const collect: RefVisitor = ref => {
    const parent = ref instanceof Attribute ? ref.parent() : ref.parent;
    if (parent !== undefined) { required.add(parent); referenced.add(parent); }
  };
  const collectNode: NodeVisitor = node => required.add(node);
  for (const expression of expressions) walkRefs(expression, collect, collectNode);
  const ancestors = new Set<JoinTreeNodeOperation>();
  for (const node of required) {
    for (let parent = node.parent; parent !== undefined; parent = parent.parent) ancestors.add(parent);
  }
  return [...required].filter(node =>
    node.many && !referenced.has(node) && !ancestors.has(node) && node.join.filter === undefined && hasKeys(node.join));
}

/**
 * The business date, its range end, the processing time and its range end for the table a step reaches.
 *
 * A step uses the dates it was given, else those of the nearest step above it that was given any, else the query's.
 * Each axis is taken separately, and a date given to a step is a point in time, so it ends any range the query asked
 * for on that axis.
 */
function datesForNode(
  node: JoinTreeNodeOperation,
  businessDate: Date | null,
  businessDateTo: Date | null,
  processingDatetime: Date | null,
  processingDatetimeTo: Date | null,
): { businessDate: Date | null; businessDateTo: Date | null; processingDatetime: Date | null; processingDatetimeTo: Date | null } {
  let explicitBusiness: Date | null = null;
  let explicitProcessing: Date | null = null;
  for (let step: JoinTreeNodeOperation | undefined = node; step !== undefined; step = step.parent) {
    if (explicitBusiness === null) explicitBusiness = step.businessDate;
    if (explicitProcessing === null) explicitProcessing = step.processingDatetime;
  }
  if (explicitBusiness !== null) { businessDate = explicitBusiness; businessDateTo = null; }
  if (explicitProcessing !== null) { processingDatetime = explicitProcessing; processingDatetimeTo = null; }
  return { businessDate, businessDateTo, processingDatetime, processingDatetimeTo };
}

/** The joins the expressions read through, each node once. */
function requiredJoinNodes(expressions: (RelationalOperationElement | undefined)[]): Set<JoinTreeNodeOperation> {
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
function joinFiltersOf(
  nodes: Iterable<JoinTreeNodeOperation>,
  milestoning: (node: JoinTreeNodeOperation) => Operation | null,
): Map<JoinTreeNodeOperation, Operation> {
  const joinFilters = new Map<JoinTreeNodeOperation, Operation>();
  for (const node of withAncestors(nodes)) {
    let combined: Operation | undefined;
    if (Object.keys(node.join.filterKwargs).length > 0) {
      combined = buildJoinFilterFromProperties(node, node.join.filterKwargs, node.join.filterColumnMap);
    }
    const milestonedOp = milestoning(node);
    if (milestonedOp !== null) {
      combined = combined === undefined ? milestonedOp : new LogicalOperation(combined, LogicalOperator.AND, milestonedOp);
    }
    if (combined !== undefined) joinFilters.set(node, combined);
  }
  return joinFilters;
}

/**
 * What the joins a query needs add to it, from the columns it reads and the dates it reads them as of: the ON conditions of the joins, and the
 * queries that stand for the steps it only asks the existence of. A step folded into a query can read another join.
 */
function deriveJoins(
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
  for (const node of existsOnlyNodes([...columns, ...groupBy, ...orderBy, op, having])) {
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
function isBelow(step: JoinTreeNodeOperation | undefined, node: JoinTreeNodeOperation): boolean {
  for (let each = step?.parent; each !== undefined; each = each.parent) if (each === node) return true;
  return false;
}

/**
 * The steps whose filter reads through a step below them (the region of a location, in a filter on the locations). The condition cannot
 * be in the ON of the step's join, as the step below is joined from it and so after it.
 */
function filtersReadingThroughSteps(nodes: Iterable<JoinTreeNodeOperation>): JoinTreeNodeOperation[] {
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
function filterSubSelect(
  node: JoinTreeNodeOperation,
  expressions: (RelationalOperationElement | undefined)[],
  joinedNodes: JoinTreeNodeOperation[],
  asOf: AsOf,
): QuerySpecification {
  const table = node.join.table;
  const steps = new Map<JoinTreeNodeOperation, JoinTreeNodeOperation>();
  /** The column of the table itself, as the query that reads the table names it. */
  const own = (column: Column): Column => new Column(column.name, column.type, table, column.primaryKey, column.nullable);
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
  const reroot = (op: RelationalOperationElement): RelationalOperationElement => {
    if (op instanceof Attribute || op instanceof ColumnWithJoin) {
      const column = op instanceof Attribute ? op.column() : op.column;
      const parent = op instanceof Attribute ? op.parent() : op.parent;
      if (parent === node) return own(column);
      if (parent === undefined || !isBelow(parent, node)) {
        throw new Error(`A filter of a step that reads through another step reads only that step and the steps below it, not ${column.name}`);
      }
      return new ColumnWithJoin(column, stepOf(parent));
    }
    if (op instanceof Column || op instanceof Relation) return op;
    const copied = Object.assign(Object.create(Object.getPrototypeOf(op)), op) as Record<string, unknown>;
    for (const [name, value] of Object.entries(op)) {
      if (value instanceof RelationalOperationElement) copied[name] = reroot(value);
      else if (Array.isArray(value)) copied[name] = value.map(each => (each instanceof RelationalOperationElement ? reroot(each) : each));
    }
    return copied as unknown as RelationalOperationElement;
  };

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
    condition = new LogicalOperation(condition as Operation, LogicalOperator.AND, buildJoinFilterFromProperties(undefined, values, node.join.filterColumnMap));
  }
  const dates = datesForNode(node, asOf.businessDate, asOf.businessDateTo, asOf.processingDatetime, asOf.processingDatetimeTo);
  // a step the query only asks the existence of: the columns are the join columns, so a parent with several rows that hold is one row
  return buildQuerySpecification(dates.businessDate, dates.processingDatetime, selected, table, condition,
    [], [], undefined, dates.businessDateTo, !readThrough, undefined, undefined, dates.processingDatetimeTo);
}

/** What was asked of the rows of a query, and what the dates it reads them as of add to that. */
function askedWithDates(query: QuerySpecification): RelationalOperationElement {
  const dates = query.asOf?.filter;
  if (dates === undefined) return query.filter;
  return query.filter instanceof NoOperation ? dates : new LogicalOperation(query.filter, LogicalOperator.AND, dates);
}

const identities = new WeakMap<object, number>();
let identityCount = 0;
/** A number for an object that stands for it, to tell steps and aggregates apart. */
function identityOf(object: object | undefined): number {
  if (object === undefined) return 0;
  const known = identities.get(object);
  if (known !== undefined) return known;
  identities.set(object, ++identityCount);
  return identityCount;
}

/** What an aggregate is, to tell the same one from another: its operator and separator, and what it reads, by step and column. */
function aggregateKey(op: unknown): string {
  if (op instanceof AggregateOperation) {
    return JSON.stringify(['aggregate', op.operator, op.separator, op.orderBy.map(each => aggregateKey(each.column)), aggregateKey(op.element)]);
  }
  if (op instanceof Attribute) return JSON.stringify(['column', identityOf(op.parent()), op.column().name]);
  if (op instanceof ColumnWithJoin) return JSON.stringify(['column', identityOf(op.parent), op.column.name]);
  if (op instanceof Column) return JSON.stringify(['column', 0, op.name]);
  return JSON.stringify(['other', identityOf(op as object)]);
}

const isAggregateOfAggregate = (op: unknown): op is AggregateOperation =>
  op instanceof AggregateOperation && op.element instanceof AggregateOperation && op.window === undefined;

/**
 * Whether `op` is a node that a copy of the tree has to go into: an expression, a sort or the window an expression is over (what it is
 * partitioned and ordered by are expressions too), and not a column, a relation or a value.
 */
const isTreeNode = (op: unknown): op is RelationalOperationElement | SortOperation | WindowSpecification =>
  (op instanceof RelationalOperationElement && !(op instanceof Column || op instanceof Relation || op instanceof Attribute || op instanceof ColumnWithJoin))
  || op instanceof SortOperation || op instanceof WindowSpecification;

/** A copy of `op` with `change` made to each part of it that is a node of the tree (a part that is a list, to each of its nodes). */
function copyOf<T extends RelationalOperationElement | SortOperation | WindowSpecification>(op: T, change: (part: any) => any): T {
  const copied = Object.assign(Object.create(Object.getPrototypeOf(op)), op) as Record<string, unknown>;
  for (const [name, value] of Object.entries(op)) {
    if (isTreeNode(value)) copied[name] = change(value);
    else if (Array.isArray(value)) copied[name] = value.map(each => (isTreeNode(each) ? change(each) : each));
  }
  return copied as unknown as T;
}

/** The aggregates of an aggregate in `op`. */
function aggregatesOfAggregates(op: unknown): AggregateOperation[] {
  if (isAggregateOfAggregate(op)) return [op];
  if (!isTreeNode(op)) return [];
  const found: AggregateOperation[] = [];
  for (const value of Object.values(op)) {
    if (isTreeNode(value)) found.push(...aggregatesOfAggregates(value));
    else if (Array.isArray(value)) for (const each of value) found.push(...aggregatesOfAggregates(each));
  }
  return found;
}

/**
 * The aggregates of aggregates of a query, which are worked out in two steps: the inner aggregate for each row of the root, and the outer one
 * over the groups of the query. `employees().age().sum().average()` is the average, over the groups, of each firm's sum of its employees' ages.
 *
 * The inner aggregates are read from a query of their own, `SELECT <key>, <the aggregates> FROM <the root> <the steps they read> GROUP BY <key>`.
 * The root is joined to it on its key, as it is joined to any relation: the join's target is that query under a name. The outer aggregate then
 * reads a column of the query through that step, so it is not repeated by the steps the query reads another way.
 */
class PerRootAggregates {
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
    if (isAggregateOfAggregate(op)) {
      const inner = op.element as AggregateOperation;
      const copied = Object.assign(Object.create(Object.getPrototypeOf(op)), op) as { element: RelationalOperationElement };
      copied.element = new ColumnWithJoin(this.alias.column(this.names.get(aggregateKey(inner))!, columnType(inner)), this.node);
      return copied as unknown as T;
    }
    if (!isTreeNode(op)) return op;
    return copyOf(op, part => this.rewrite(part)) as unknown as T;
  }
}

/**
 * The query for the rows asked of `table`, as of the dates. The `filter` of the query is the `op` that was asked, and what the dates add to
 * it, by the milestoning of the table, is `asOf.filter`.
 */
function buildQuerySpecification(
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

/**
 * Whether `child` must be parenthesised where it is an operand of `parent`.
 *
 * A logical operation nested in one with a different operator is parenthesised: OR inside AND would
 * otherwise change meaning, and AND inside OR is easier to read. The same operator needs none, since
 * AND and OR are associative, so a AND (b AND c) is a AND b AND c.
 */
export function needsParentheses(parent: LogicalOperation, child: RelationalOperationElement): boolean {
  return child instanceof LogicalOperation && child.operator !== parent.operator;
}

/** Whether a value is read through a to-many association, so it repeats the row it is read for. */
function reachesToMany(op: RelationalOperationElement): boolean {
  if (op instanceof ColumnWithJoin) {
    for (let node = op.parent; node !== undefined; node = node.parent) if (node.many) return true;
    return false;
  }
  if (op instanceof UnaryOperation || op instanceof Alias) return reachesToMany(op.element);
  if (op instanceof BinaryOperation) return reachesToMany(op.left) || reachesToMany(op.right);
  return false;
}

/** The name a column of a result gets in a SELECT when it has not been given one with `alias()`. */
export function displayAlias(col: RelationalOperationElement | Attribute): string {
  if (col instanceof Alias) return col.name;
  if (col instanceof CountAllOperation) return 'Count';
  if (col instanceof ConstantOperation) return 'Constant';
  if (col instanceof Attribute) return col.displayName();
  if (col instanceof Column) return col.name;
  const element = (col as { element?: unknown }).element;
  const ofColumn = () => findColumn(col as RelationalOperationElement).column.name;
  if (col instanceof WindowFunctionOperation) {
    if (col.displayName) return col.displayName;
    if ([WindowFunction.ROW_NUMBER, WindowFunction.RANK, WindowFunction.DENSE_RANK].includes(col.func)) {
      return col.func.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    }
    return col.element ? col.func + ' ' + ofColumn() : col.func;
  }
  if (col instanceof AggregateOperation) {
    return col.displayName ?? (element instanceof ColumnWithJoin ? col.operator + ' ' + ofColumn() : 'Expression');
  }
  if (col instanceof ScalarFunctionOperation) return col.displayName ?? col.func + ' ' + ofColumn();
  if (col instanceof DateDiffOperation || col instanceof DateTruncOperation) return col.displayName ?? ofColumn();
  if (col instanceof DateExtractOperation || col instanceof DateArithmeticOperation) {
    return col.displayName ?? (element instanceof ColumnWithJoin ? ofColumn() : 'Expression');
  }
  if (col instanceof CaseOperation || col instanceof ConcatOperation || col instanceof ArithmeticOperation || col instanceof IntervalOperation) {
    return col.displayName ?? 'Expression';
  }
  return 'Expression';
}

type ConstantClass = abstract new (...args: never[]) => ConstantOperation;
const CONSTANT_TYPES: [ConstantClass, string][] = [
  [IntegerConstantOperation, 'BIGINT'], [FloatConstantOperation, 'DOUBLE'], [StringConstantOperation, 'VARCHAR'],
  [DateConstantOperation, 'DATE'], [DateTimeConstantOperation, 'TIMESTAMP'], [DecimalConstantOperation, 'DECIMAL'],
  [BooleanConstantOperation, 'BOOLEAN'], [IntervalConstantOperation, 'INTERVAL'],
  [CurrentDateOperation, 'DATE'], [CurrentTimestampOperation, 'TIMESTAMP'],
];
const NUMBER_TYPES: Record<string, string> = { integer: 'BIGINT', double: 'DOUBLE', decimal: 'DECIMAL' };

/** The name a column of a result has for the step after it: the name it was given, or its display name in snake_case (as a view names its columns). */
export function columnName(element: RelationalOperationElement | Attribute): string {
  if (element instanceof Alias) return element.name;
  if (element instanceof Attribute && element.column().owner instanceof TableAlias) return element.column().name;   // a column that a result already named: it keeps that name
  return toSnakeCase(displayAlias(element));
}

/** The database type of what a result column holds, so a query over the result can compare it as that type. */
export function columnType(element: RelationalOperationElement | Attribute): string {
  if (element instanceof Alias) return columnType(element.element);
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
let nextRelationNumber = 1;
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
const DISTINCT = 1, SORT = 2, DROP = 3, TAKE = 4;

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
  const { joinFilters, subSelects } = deriveJoins(columns as (Attribute | RelationalOperationElement)[], groupBy, orderBy, filter, having, asOf);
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

/** The sorts, which are of the columns `query` shows, as a SELECT over it reads them: the columns of `alias`. */
function ownSorts(query: OrderedQuerySpecification, alias: TableAlias, sorts: readonly SortOperation[]): SortOperation[] {
  return sorts.map(sort => {
    const ref = columnOf(sort.column);
    const found = query.columns.find(shown => {
      const element = shown instanceof Alias ? shown.element : shown;
      return shown === sort.column || element === sort.column || (ref !== undefined && columnOf(element) === ref);
    });
    if (found === undefined) {
      throw new Error(`The rows after a limit or an offset are ordered by the columns of the result: ${JSON.stringify(query.columns.map(columnName))} (result.column('name').ascending())`);
    }
    return new SortOperation(new ColumnWithJoin(alias.column(columnName(found), columnType(found)), undefined), sort.direction, sort.nullsFirst);
  });
}

/** Whether every sort of the query is of a column it shows, as SELECT DISTINCT ... ORDER BY needs. */
function ordersByWhatItShows(query: OrderedQuerySpecification): boolean {
  return query.orderBy.every(sort => {
    const ref = columnOf(sort.column);
    return query.columns.some(shown => {
      const element = shown instanceof Alias ? shown.element : shown;
      return element === sort.column || (ref !== undefined && columnOf(element) === ref);
    });
  });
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
const expressionIds = new WeakMap<object, number>();
let nextExpressionId = 1;
function sortTarget(sort: SortOperation): string {
  const column = sort.column;
  if (column instanceof Alias) return JSON.stringify(['alias', column.name]);   // a column of the select, by the name it is shown under
  if (!(column instanceof ColumnWithJoin)) {
    if (!expressionIds.has(column)) expressionIds.set(column, nextExpressionId++);
    return JSON.stringify(['expression', expressionIds.get(column)]);
  }
  const joins: string[] = [];
  for (let node = column.parent; node !== undefined; node = node.parent) joins.push(node.join.name);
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
function unaliased(op: unknown): unknown {
  return op instanceof Alias ? unaliased(op.element) : op;
}

class SQLQueryGenerator {
  constructor(private readonly _dialect: SqlDialect, firstAlias: number = 0) {
    this._tableAliasIncr = firstAlias;
  }

  private _select: Alias[] = [];
  private _from: Set<TableAlias> = new Set();
  private _join: Join[] = [];
  private _groupByParts: string[] = [];
  private _having = '';
  private _orderByParts: { expression: string; suffix: string }[] = [];
  private _where = '';
  private _limit?: number;
  private _distinct = false;
  private _offset?: number;
  private _tableAliasIncr: number;
  private _tableAliasesByTable = new Map<unknown, TableAlias>();
  private _addedJoinIds = new Set<JoinKey>();
  private _splitNodes = new Set<JoinTreeNodeOperation>();   // nodes joined once for the WHERE and once for everything else
  private _projectionKeys = new Map<JoinTreeNodeOperation, ProjectionJoin>();
  private _readingWhere = false;
  private _correlated = new Map<JoinTreeNodeOperation, CorrelatedStep>();   // a step -> its key, while an aggregate of it is written as a subquery
  private _rootTable?: Relation;
  private _elidableNodes = new Set<JoinTreeNodeOperation>();
  private _joinFilters: ReadonlyMap<JoinTreeNodeOperation, Operation> = new Map();
  private _subSelects: ReadonlyMap<JoinTreeNodeOperation, QuerySpecification> = new Map();
  private _queryJoinTargets = new Set<TableAlias>();

  generate(query: QuerySpecification): void {
    // a query that is only stored has no order, limit or offset
    const ordered = query instanceof OrderedQuerySpecification ? query : undefined;
    this._rootTable = query.table;
    this._elidableNodes = this._computeElidableNodes(query);
    this._joinFilters = query.joinFilters;
    this._subSelects = query.subSelects;
    if (this._rootTable !== undefined) {
      this._from.add(this._tableAliasForTable(this._rootTable));
    }
    // the query's own joins, always written: the relations are named in the order they are joined
    for (const join of query.joins) {
      const target = this._tableAliasForTable(join.target);
      this._queryJoinTargets.add(target);
      this._join.push(new Join(join.kind, target, this.buildFilter(join.operation)));
    }
    const asked = askedWithDates(query);
    this._splitNodes = new Set(this._splitMilestonedJoins(query, asked));
    this._readingWhere = true;   // the joins of the WHERE come first, as the query's filter is read before its columns
    try {
      for (const node of this._splitNodes) this._addJoin(node);
    } finally { this._readingWhere = false; }
    this.processSelect([...query.columns]);
    this._readingWhere = true;
    try {
      this._where = this.buildFilter(this._guarded(asked));
    } finally { this._readingWhere = false; }
    const groupByJoins = new Map<JoinTreeNodeOperation, JoinTreeNodeOperation>();
    for (const expr of query.groupBy) {
      this._collectRequiredJoins(expr, groupByJoins);
    }
    for (const node of groupByJoins.values()) {
      this._addJoin(node);
    }
    this._groupByParts = this._groupByPartsFor(query);
    this._having = '';
    if (query.having !== undefined) {
      const havingJoins = new Map<JoinTreeNodeOperation, JoinTreeNodeOperation>();
      this._collectRequiredJoins(query.having, havingJoins);
      for (const node of havingJoins.values()) this._addJoin(node);
      // HAVING filters the grouped result, which Legend does not guard: it is a filter on projected columns
      this._having = this.buildFilter(this._guarded(query.having, false));
    }
    this._orderByParts = (ordered?.orderBy ?? []).map(s => ({ expression: this._sortExpression(s.column), suffix: sortSuffix(s) }));
    this._limit = ordered?.limit;
    this._distinct = query.distinct;
    this._offset = ordered?.offset;
  }

  /**
   * The GROUP BY of a query: the grouping it was given, else the grouping its columns imply.
   *
   * Columns that are not aggregated are what the aggregates are computed for, so a query that selects both is
   * grouped by those columns (as a DataFrame's `groupby(columns).agg(...)` does). An aggregate read through a
   * to-many association is computed for each row of the root table, as Legend does, so the root's primary key
   * is grouped by too. A query that selects only aggregates over the root's own columns is not grouped: the
   * aggregate covers every row. A constant needs no grouping: a bare
   * `GROUP BY 7` would be a column position.
   */
  private _groupByPartsFor(query: QuerySpecification): string[] {
    if (query.groupBy.length > 0) {
      return query.groupBy.map(g => g instanceof Attribute || g instanceof ColumnWithJoin
        ? this._attrToColString(g as Attribute)
        : sqlOperationToString(this._rewriteOperation(g), this._dialect));   // an expression, as a year of a date
    }
    const aggregates = query.columns.filter(containsAggregate);
    if (aggregates.length === 0) return [];
    const perRoot = query.table instanceof Table && aggregates.some(reachesToMany);
    const keys = perRoot ? (query.table as Table).columns.filter(c => c.primaryKey).map(c => this._columnToString(c)) : [];
    const grouped = query.columns
      .map((column, i) => ({ column, shown: this._select[i] }))
      .filter(({ column }) => !containsAggregateOrWindow(column) && !(unaliased(column) instanceof ConstantOperation))
      .map(({ shown }) => sqlOperationToString(shown.element, this._dialect));
    return [...new Set([...keys, ...grouped])];
  }

  /** What a sort orders by: a column, or an expression such as an aggregate. */
  private _sortExpression(expression: RelationalOperationElement): string {
    if (expression instanceof Alias) return this._dialect.quoteIdentifier(expression.name);   // a column of the select, by the name it is given there
    if (expression instanceof Attribute) return this.buildFilter(expression.cwj());
    if (expression instanceof ColumnWithJoin) return this.buildFilter(expression);
    return sqlOperationToString(this._rewriteOperation(expression), this._dialect);
  }

  private _columnToString(column: Column): string {
    return this._tableAliasForTable(column.ownerRelation).name + '.' + column.name;
  }

  private _attrToColString(attr: Attribute): string {
    const { column, parent } = this._resolve(attr);
    const ta = this._tableAliasForTable(column.ownerRelation, this._joinTargetKey(parent));
    return ta.name + '.' + column.name;
  }

  private _collectRequiredJoins(op: RelationalOperationElement | null | undefined, out: Map<JoinTreeNodeOperation, JoinTreeNodeOperation>): void {
    walkRefs(op, ref => {
      const { parent } = this._resolve(ref);
      if (parent !== undefined) out.set(parent, parent);
    });
  }

  /**
   * Determine upfront which join nodes can be satisfied entirely by embedded (join-less) alternates:
   * a node is elidable when every reference to it has an embedded alternate. A reference without one
   * (e.g. a milestoning column) keeps the join for every reference to that node.
   */
  private _computeElidableNodes(query: QuerySpecification): Set<JoinTreeNodeOperation> {
    const refsByNode = new Map<JoinTreeNodeOperation, (Attribute | ColumnWithJoin)[]>();
    const record = (ref: Attribute | ColumnWithJoin) => {
      const parent = ref instanceof Attribute ? ref.parent() : ref.parent;
      if (parent === undefined) return;
      const refs = refsByNode.get(parent);
      if (refs) refs.push(ref); else refsByNode.set(parent, [ref]);
    };
    for (const col of query.columns) walkRefs(col, record);
    for (const expr of query.groupBy) walkRefs(expr, record);
    for (const sort of query instanceof OrderedQuerySpecification ? query.orderBy : []) walkRefs(sort, record);
    walkRefs(askedWithDates(query), record);

    const elidable = new Set<JoinTreeNodeOperation>();
    for (const [node, refs] of refsByNode) {
      if (refs.every(ref => embeddedOf(ref) !== undefined)) elidable.add(node);
    }
    return elidable;
  }

  /** The (column, parent) a reference should resolve to, substituting its embedded alternate when its join is elided. */
  private _resolve(ref: Attribute | ColumnWithJoin): { column: Column; parent?: JoinTreeNodeOperation } {
    const column = ref instanceof Attribute ? ref.column() : ref.column;
    const parent = ref instanceof Attribute ? ref.parent() : ref.parent;
    if (parent !== undefined && this._elidableNodes.has(parent)) {
      const embedded = embeddedOf(ref);
      if (embedded !== undefined) return this._resolve(embedded);
    }
    return { column, parent };
  }

  /**
   * The condition with an explicit `IS NOT NULL` before each ordering or pattern comparison on a value that can be
   * missing, as Legend writes it for what a query asks of a class. The guard changes no row. A `<>` of a column and a value
   * also matches a missing value, for any column or expression: `<> x OR IS NULL`, and one of two columns that is missing matches the
   * other that is not. An `=` of two columns that can be missing also matches when both are. It is not added to a join's own filter
   * (its milestoning dates and property values), which is not that, so it is never passed through here. HAVING gets the `<>`
   * alternative only (`guard` false): its own ordering comparisons are left as written.
   */
  private _guarded(op: RelationalOperationElement, guard = true): RelationalOperationElement {
    if (op instanceof LogicalOperation) {
      return new LogicalOperation(this._guarded(op.left, guard), op.operator, this._guarded(op.right, guard));
    }
    if (op instanceof NotOperation) {
      const negated = this._negated(op.element);
      return negated === null ? op : this._guarded(negated, guard);
    }
    if (guard && op instanceof ComparisonOperation && GUARDED_COMPARISONS.has(op.operator) && op.left instanceof ColumnWithJoin
      && this._resolveOptional(op.left)) {
      return new LogicalOperation(new IsNotNullOperation(op.left), LogicalOperator.AND, op);
    }
    if (op instanceof ComparisonOperation && op.operator === ComparisonOperator.NOT_EQUAL
      && !(op.left instanceof ConstantOperation) && op.right instanceof ConstantOperation) {
      // a missing value is different from any value, as Legend writes it: <> x OR is null, for a column and for a function or other
      // expression of one, whose value is missing when a column it reads is
      return new LogicalOperation(op, LogicalOperator.OR, new IsNullOperation(op.left));
    }
    if (op instanceof ComparisonOperation && op.operator === ComparisonOperator.NOT_EQUAL
      && !(op.left instanceof ConstantOperation) && !(op.right instanceof ConstantOperation)) {
      // two values are different when one is missing and the other is not, as well as when they differ
      const oneMissing = new LogicalOperation(
        new LogicalOperation(new IsNullOperation(op.left), LogicalOperator.AND, new IsNotNullOperation(op.right)),
        LogicalOperator.OR,
        new LogicalOperation(new IsNotNullOperation(op.left), LogicalOperator.AND, new IsNullOperation(op.right)));
      return new LogicalOperation(op, LogicalOperator.OR, oneMissing);
    }
    if (op instanceof ComparisonOperation && op.operator === ComparisonOperator.EQUAL
      && !(op.left instanceof ConstantOperation) && !(op.right instanceof ConstantOperation)
      && this._mayBeMissing(op.left) && this._mayBeMissing(op.right)) {
      // two missing values are the same: a = b OR both are missing, as IS NOT DISTINCT FROM is
      return new LogicalOperation(op, LogicalOperator.OR, new LogicalOperation(new IsNullOperation(op.left), LogicalOperator.AND, new IsNullOperation(op.right)));
    }
    return op;
  }

  /**
   * `NOT op` as a condition with no NOT, when it can be, or null. `NOT (a = b)` is `a <> b`, so that a missing value is different, as the
   * `<>` says; `NOT (a <> b)` is `a = b`, and a NOT over AND or OR is pushed in to what they join. A NOT over an ordering or a pattern is
   * left as it is: a missing value is not less than anything, and not greater either.
   */
  private _negated(op: RelationalOperationElement): RelationalOperationElement | null {
    if (op instanceof ComparisonOperation && (op.operator === ComparisonOperator.EQUAL || op.operator === ComparisonOperator.NOT_EQUAL)) {
      return new ComparisonOperation(op.left, op.operator === ComparisonOperator.EQUAL ? ComparisonOperator.NOT_EQUAL : ComparisonOperator.EQUAL, op.right);
    }
    if (op instanceof NotOperation) return op.element;
    if (op instanceof LogicalOperation) {
      const left = this._negated(op.left);
      const right = this._negated(op.right);
      if (left === null && right === null) return null;
      return new LogicalOperation(left ?? new NotOperation(op.left), op.operator === LogicalOperator.AND ? LogicalOperator.OR : LogicalOperator.AND,
        right ?? new NotOperation(op.right));
    }
    return null;
  }

  /** Whether `op` can be missing: a column that is nullable, or read through a join that can leave it out, can; a count cannot; anything else is taken to. */
  private _mayBeMissing(op: RelationalOperationElement): boolean {
    if (op instanceof CountAllOperation
      || (op instanceof AggregateOperation && (op.operator === AggregateOperator.COUNT || op.operator === AggregateOperator.COUNT_DISTINCT))) {
      return false;
    }
    return op instanceof ColumnWithJoin ? this._resolve(op).column.nullable || this._resolveOptional(op) : true;
  }

  /** Whether the value `op` reads can be missing, in the join or embedded form that is used for it. */
  private _resolveOptional(op: ColumnWithJoin): boolean {
    if (op.parent !== undefined && this._elidableNodes.has(op.parent) && op.embedded !== undefined) {
      return this._resolveOptional(op.embedded);
    }
    return op.optional;
  }

  private _rewriteWindowSpec(window: WindowSpecification): WindowSpecification {
    const partitionBy = window.partitionBy.map(p => this._rewriteOperation(p));
    const orderBy = window.orderBy.map(s => new SortOperation(this._rewriteOperation(s.column) as ColumnWithJoin, s.direction, s.nullsFirst));
    return new WindowSpecification(partitionBy, orderBy);
  }

  private _rewriteOperation(op: RelationalOperationElement): RelationalOperationElement {
    if (op instanceof Attribute || op instanceof ColumnWithJoin) {
      const { column, parent } = this._resolve(op);
      return new TableAliasColumn(column, this._tableAliasForTable(column.ownerRelation, this._joinTargetKey(parent)));
    }
    if (op instanceof Column) {
      const ta = this._tableAliasForTable(op.ownerRelation);
      return new TableAliasColumn(op, ta);
    }
    if (op instanceof AggregateOperation) {
      return new AggregateOperation(
        this._rewriteOperation(op.element), op.operator, op.displayName,
        op.window ? this._rewriteWindowSpec(op.window) : undefined,
        op.separator, op.orderBy.map(s => new SortOperation(this._rewriteOperation(s.column), s.direction, s.nullsFirst)),
        op.fraction, op.fromLargest,
      );
    }
    if (op instanceof CaseOperation) return new RenderedSql(this._caseSql(op));
    if (isCondition(op)) return new RenderedSql(this.buildFilter(op as Operation)); // a condition inside an expression, such as the argument of an aggregate
    if (op instanceof ConcatOperation) return new ConcatOperation(op.parts.map(part => this._rewriteOperation(part)), op.displayName);
    if (op instanceof IntervalOperation) {
      return new IntervalOperation(this._rewriteOperation(op.left), this._rewriteOperation(op.right), op.displayName);
    }
    if (op instanceof ArithmeticOperation) {
      return withIntegerOperands(new ArithmeticOperation(this._rewriteOperation(op.left), op.operator, this._rewriteOperation(op.right), op.displayName), op);
    }
    if (op instanceof WindowFunctionOperation) {
      const el = op.element ? this._rewriteOperation(op.element) : null;
      return new WindowFunctionOperation(el, op.func, op.displayName, op.secondArg, [...op.extraArgs],
        op.window ? this._rewriteWindowSpec(op.window) : undefined);
    }
    if (op instanceof ScalarFunctionOperation) {
      return new ScalarFunctionOperation(this._rewriteOperation(op.element), op.func, op.displayName, op.secondArg, op.extraArgs, op.cast);
    }
    if (op instanceof DateExtractOperation) {
      return new DateExtractOperation(this._rewriteOperation(op.element), op.part, op.displayName);
    }
    if (op instanceof RecentDayOfWeekOperation) {
      return new RecentDayOfWeekOperation(this._rewriteOperation(op.element), op.day, op.inclusive, op.displayName);
    }
    if (op instanceof DateTruncOperation) {
      return new DateTruncOperation(this._rewriteOperation(op.element), op.part, op.displayName);
    }
    if (op instanceof DateArithmeticOperation) {
      return new DateArithmeticOperation(this._rewriteOperation(op.element), op.n, op.unit, op.isAdd, op.displayName);
    }
    if (op instanceof DateDiffOperation) {
      const other = op.other instanceof RelationalOperationElement ? this._rewriteOperation(op.other) : op.other;
      return new DateDiffOperation(this._rewriteOperation(op.element), other, op.unit, op.displayName);
    }
    return op;
  }

  /** The CASE written out now: its condition can only be rendered while the query is being built. */
  private _caseSql(op: CaseOperation): string {
    const branch = (value: RelationalOperationElement): string =>
      value instanceof ConstantOperation ? constantValueString(value, this._dialect) : sqlOperationToString(this._rewriteOperation(value), this._dialect);
    let sql = 'CASE WHEN ' + this.buildFilter(this._guarded(op.condition)) + ' THEN ' + branch(op.then);
    if (op.fallback !== undefined) sql += ' ELSE ' + branch(op.fallback);
    return sql + ' END';
  }

  private processSelect(cols: (Attribute | RelationalOperationElement)[]): void {
    const requiredJoins = new Map<JoinTreeNodeOperation, JoinTreeNodeOperation>();

    // each column is read before any join is added, so the table a column is read from is named before the tables
    // the join to it passes through
    for (const col of cols) {
      this._collectRequiredJoins(col, requiredJoins);
      this._selectColumn(col);
    }
    for (const node of requiredJoins.values()) {
      this._addJoin(node);
    }
  }

  /** Add one column to the select list. An alias reads the column it wraps, then names the entry. */
  private _selectColumn(col: Attribute | RelationalOperationElement): void {
    if (col instanceof Alias) {
      this._selectColumn(col.element);
      const read = this._select.pop()!;
      this._select.push(new Alias(read.element, col.name));
    } else if (col instanceof Attribute) {
      const { column, parent: node } = this._resolve(col);
      let ta: TableAlias;
      if (node !== undefined) {
        ta = this._tableAliasForTable(column.ownerRelation, this._joinTargetKey(node));
      } else {
        ta = this._tableAliasForTable(column.ownerRelation);
        this._from.add(ta);
      }
      this._select.push(new Alias(new TableAliasColumn(column, ta), col.displayName()));
    } else if (col instanceof WindowFunctionOperation) {
      const rewritten = this._rewriteOperation(col) as WindowFunctionOperation;
      let alias: string;
      if (col.displayName) {
        alias = col.displayName;
      } else if ([WindowFunction.ROW_NUMBER, WindowFunction.RANK, WindowFunction.DENSE_RANK].includes(col.func)) {
        alias = col.func.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
      } else if (col.element) {
        alias = col.func + ' ' + findColumn(col).column.name;
      } else {
        alias = col.func;
      }
      this._select.push(new Alias(rewritten, alias));
    } else if (col instanceof AggregateOperation && !(col.element instanceof ColumnWithJoin)) {
      // an aggregate of an expression: rewritten as a whole, so every column in it is resolved
      this._select.push(new Alias(this._rewriteOperation(col), col.displayName ?? 'Expression'));
    } else if (col instanceof AggregateOperation) {
      const colNested = this._resolve(findColumn(col));
      const node = colNested.parent;
      let ta: TableAlias;
      if (node !== undefined) {
        ta = this._tableAliasForTable(colNested.column.ownerRelation, this._joinTargetKey(node));
      } else {
        ta = this._tableAliasForTable(colNested.column.ownerRelation);
        this._from.add(ta);
      }
      const alias = col.displayName ?? col.operator + ' ' + findColumn(col).column.name;
      const rewrittenAgg = new AggregateOperation(
        new TableAliasColumn(colNested.column, ta), col.operator, undefined,
        col.window ? this._rewriteWindowSpec(col.window) : undefined,
        col.separator, col.orderBy.map(s => new SortOperation(this._rewriteOperation(s.column), s.direction, s.nullsFirst)),
        col.fraction, col.fromLargest,
      );
      this._select.push(new Alias(rewrittenAgg, alias));
    } else if (col instanceof ScalarFunctionOperation) {
      // rewritten as a whole, so a function of a function keeps every step
      this._select.push(new Alias(this._rewriteOperation(col), col.displayName ?? col.func + ' ' + findColumn(col).column.name));
    } else if (col instanceof DateDiffOperation) {
      // rewritten as a whole: either side may be a column or an expression
      this._select.push(new Alias(this._rewriteOperation(col), col.displayName ?? findColumn(col).column.name));
    } else if (col instanceof Column) {
      const ta = this._tableAliasForTable(col.ownerRelation);
      this._from.add(ta);
      this._select.push(new Alias(new TableAliasColumn(col, ta), col.name));
    } else if ((col instanceof DateExtractOperation || col instanceof DateArithmeticOperation) && !(col.element instanceof ColumnWithJoin)) {
      // a function of a constant or of an expression: rewritten as a whole
      this._select.push(new Alias(this._rewriteOperation(col), col.displayName ?? 'Expression'));
    } else if (col instanceof DateExtractOperation || col instanceof DateArithmeticOperation) {
      const colNested = this._resolve(findColumn(col as RelationalOperationElement));
      const node = colNested.parent;
      let ta: TableAlias;
      if (node !== undefined) {
        ta = this._tableAliasForTable(colNested.column.ownerRelation, this._joinTargetKey(node));
      } else {
        ta = this._tableAliasForTable(colNested.column.ownerRelation);
        this._from.add(ta);
      }
      const alias = (col as DateExtractOperation).displayName ?? findColumn(col as RelationalOperationElement).column.name;
      let aliasedOp: RelationalOperationElement;
      if (col instanceof DateExtractOperation) {
        aliasedOp = new DateExtractOperation(new TableAliasColumn(colNested.column, ta), col.part);
      } else if (col instanceof DateArithmeticOperation) {
        aliasedOp = new DateArithmeticOperation(new TableAliasColumn(colNested.column, ta), col.n, col.unit, col.isAdd);
      } else {
        throw new Error('unreachable');
      }
      this._select.push(new Alias(aliasedOp, alias));
    } else if (col instanceof CaseOperation) {
      this._select.push(new Alias(this._rewriteOperation(col), col.displayName ?? 'Expression'));
    } else if (col instanceof ConcatOperation) {
      this._select.push(new Alias(this._rewriteOperation(col), col.displayName ?? 'Expression'));
    } else if (col instanceof ArithmeticOperation || col instanceof IntervalOperation) {
      this._select.push(new Alias(this._rewriteOperation(col), col.displayName ?? 'Expression'));
    } else if (col instanceof DateTruncOperation) {
      this._select.push(new Alias(this._rewriteOperation(col), col.displayName ?? findColumn(col).column.name));
    } else if (isCondition(col)) {
      this._select.push(new Alias(new RenderedSql(this.buildFilter(this._guarded(col))), 'Expression'));
    } else if (col instanceof ConstantOperation) {
      this._select.push(new Alias(col, 'Constant'));
    } else if (col instanceof CountAllOperation) {
      if (col.table !== '') this._from.add(this._tableAliasForTable(new Table(col.table, [])));
      this._select.push(new Alias(col, 'Count'));
    }
  }

  /**
   * The key a node's table alias is kept under: always the node, so the alias in the select matches the alias registered in `_addJoin`. A
   * node that is joined twice is keyed by itself where the WHERE reads it, and by another where anything else does.
   */
  private _joinTargetKey(node: JoinTreeNodeOperation): JoinKey;
  private _joinTargetKey(node: JoinTreeNodeOperation | undefined): JoinKey | undefined;
  private _joinTargetKey(node: JoinTreeNodeOperation | undefined): JoinKey | undefined {
    if (node !== undefined && this._correlated.has(node)) return this._correlated.get(node);
    if (node !== undefined && this._splitNodes.has(node) && !this._readingWhere) {
      let key = this._projectionKeys.get(node);
      if (key === undefined) { key = new ProjectionJoin(node); this._projectionKeys.set(node, key); }
      return key;
    }
    return node;
  }

  /**
   * The steps that are joined once for the WHERE and once for the rest of the query, as Legend joins them.
   *
   * A to-one milestoned step reached through another milestoned step, whose columns the WHERE reads and the select (or a group by, an
   * order or a having) reads too, is two independent joins: the filter holds for one row of the table and the column is read from another.
   * Where the table has several rows for the key, as the sets of a union do, the rows of the query are each of the one multiplied by each
   * of the other. The step it is reached through, and any step that is to-many, not milestoned, or reached through none, stays one join that
   * both read: for a to-many step the filter and the values read are of the same row, as a query over its rows means.
   */
  private _splitMilestonedJoins(query: QuerySpecification, asked: RelationalOperationElement): JoinTreeNodeOperation[] {
    const nodesOf = (...expressions: (RelationalOperationElement | undefined)[]): Set<JoinTreeNodeOperation> => {
      const nodes = new Set<JoinTreeNodeOperation>();
      for (const expression of expressions) {
        walkRefs(expression, ref => { const parent = ref instanceof Attribute ? ref.parent() : ref.parent; if (parent !== undefined) nodes.add(parent); });
      }
      return nodes;
    };
    const inWhere = nodesOf(asked);
    if (inWhere.size === 0) return [];
    const ordered = query instanceof OrderedQuerySpecification ? query : undefined;
    const read = nodesOf(...query.columns, ...query.groupBy, ...(ordered?.orderBy ?? []).map(sort => sort.column), query.having);
    const isMilestonedStep = (node: JoinTreeNodeOperation): boolean => milestoningColumnsOf(node.join.table) !== undefined;
    const split = new Set<JoinTreeNodeOperation>();
    for (const node of inWhere) {
      if (!read.has(node) || this._elidableNodes.has(node) || node.many || !isMilestonedStep(node)) continue;
      let ancestor = node.parent;
      while (ancestor !== undefined && !isMilestonedStep(ancestor)) ancestor = ancestor.parent;
      if (ancestor !== undefined) split.add(node);
    }
    // a step that is read through a step that is joined twice is joined with that one
    for (let grew = true; grew;) {
      grew = false;
      for (const node of read) {
        if (!split.has(node) && node.parent !== undefined && split.has(node.parent) && !this._elidableNodes.has(node)) { split.add(node); grew = true; }
      }
    }
    return [...split];
  }

  private _addJoin(node: JoinTreeNodeOperation): void {
    const key = this._joinTargetKey(node);
    if (this._addedJoinIds.has(key)) return;
    if (node.parent !== undefined) this._addJoin(node.parent);
    this._addedJoinIds.add(key);

    const join = node.join;
    if (node.parent === undefined) {
      const source = join.columns().find(c => !join.isTarget(c));
      if (source === undefined) throw new Error(`Join '${join.name}' reads nothing of what it is joined from`);
      this._from.add(this._tableAliasForTable(source.ownerRelation));
    }
    const targetAlias = this._tableAliasForTable(join.target, key);
    // a sub-select carries the step's filter itself, so it is not repeated in the ON clause
    const queryFilter = targetAlias.relation instanceof OrderedQuerySpecification ? undefined : this._joinFilters.get(node);
    const filterOp = this._subSelects.has(node) ? undefined
      : join.filter !== undefined && queryFilter !== undefined
        ? new LogicalOperation(join.filter as Operation, LogicalOperator.AND, queryFilter)
        : join.filter ?? queryFilter;
    const condition = this.buildFilter(this._sided(join.operation, node));
    this._join.push(new Join(join.kind, targetAlias, condition, filterOp === undefined ? undefined : this.buildFilter(filterOp)));
  }

  /**
   * A join's condition with each column under the alias of its side: the joined table's under the step's, any other under the one
   * it is joined from. An equality of two columns has the key first, as Legend writes a join defined as key = foreign key.
   */
  private _sided(op: RelationalOperationElement, node: JoinTreeNodeOperation): RelationalOperationElement {
    const aliasOf = (column: Column): TableAliasColumn =>
      new TableAliasColumn(column, this._tableAliasForTable(column.ownerRelation, this._joinTargetKey(node.join.isTarget(column) ? node : node.parent)));
    const side = (o: RelationalOperationElement): RelationalOperationElement => {
      if (o instanceof Column) return aliasOf(o);
      if (o instanceof ComparisonOperation) return new ComparisonOperation(side(o.left), o.operator, side(o.right));
      if (o instanceof LogicalOperation) return new LogicalOperation(side(o.left), o.operator, side(o.right));
      if (o instanceof NotOperation || o instanceof IsNullOperation || o instanceof IsNotNullOperation) {
        return new (o.constructor as new (e: RelationalOperationElement) => RelationalOperationElement)(side(o.element));
      }
      return o;
    };
    if (op instanceof ComparisonOperation && op.operator === ComparisonOperator.EQUAL && op.left instanceof Column
      && op.right instanceof Column && op.right.primaryKey && !op.left.primaryKey) {
      op = new ComparisonOperation(op.right, op.operator, op.left);
    }
    return side(op);
  }

  buildFilter(op: RelationalOperationElement): string {
    if (op instanceof NoOperation) return '';
    if (op instanceof ExistsOperation) {
      const col = op.node.join.keys()[1];
      return this.buildFilter(new ColumnWithJoin(col, op.node)) + ' IS NOT NULL';
    }
    if (op instanceof RelationExistsOperation) {
      const inner = this._tableAliasForTable(op.relation);
      return 'EXISTS (SELECT 1 FROM ' + this._relationSql(inner) + ' AS ' + inner.name + ' WHERE ' + this.buildFilter(op.condition) + ')';
    }
    if (op instanceof NotExistsOperation) {
      const col = op.node.join.keys()[1];
      return this.buildFilter(new ColumnWithJoin(col, op.node)) + ' IS NULL';
    }
    if (op instanceof InOperation) {
      return this._inOperand(op.element) + ' IN (' + op.values.map(value => constantValueString(value, this._dialect)).join(', ') + ')';
    }
    if (op instanceof NotInOperation) {
      const column = this._inOperand(op.element);
      const sql = column + ' NOT IN (' + op.values.map(value => constantValueString(value, this._dialect)).join(', ') + ')';
      // NULL NOT IN (...) is not true in SQL, so a nullable column has to match its NULLs explicitly
      if (this._matchesNulls(op)) return sql + ' OR ' + column + ' IS NULL';
      return sql;
    }
    if (op instanceof NotOperation) return 'NOT (' + this.buildFilter(op.element) + ')';
    if (op instanceof IsNotNullOperation) return this.buildFilter(op.element) + ' IS NOT NULL';
    if (op instanceof IsNullOperation) return this.buildFilter(op.element) + ' IS NULL';
    if (op instanceof LogicalOperation) {
      let left = this.buildFilter(op.left);
      let right = this.buildFilter(op.right);
      // a NOT IN that matches the NULLs is an OR, which an AND brackets
      const anded = op.operator === LogicalOperator.AND;
      const ored = (child: RelationalOperationElement): boolean => anded && child instanceof NotInOperation && this._matchesNulls(child);
      if (needsParentheses(op, op.left) || ored(op.left)) left = '(' + left + ')';
      if (needsParentheses(op, op.right) || ored(op.right)) right = '(' + right + ')';
      return left + LOGICAL_OPERATOR_STR[op.operator] + right;
    }
    if (op instanceof ComparisonOperation && op.operator === ComparisonOperator.MATCHES) {
      return this._dialect.regexMatches(this.buildFilter(op.left), this.buildFilter(op.right));
    }
    if (op instanceof ComparisonOperation) {
      let sql = this.buildFilter(op.left) + COMPARISON_OPERATOR_STR[op.operator] + this.buildFilter(op.right);
      if ((op.operator === ComparisonOperator.LIKE || op.operator === ComparisonOperator.NOT_LIKE)
        && op.right instanceof StringConstantOperation
        && (op.right.value.includes(LIKE_ESCAPE) || op.right.value.includes('\\'))) {
        // the pattern has a literal %, _ or escape character in it, or a backslash, which Postgres and Databricks
        // would otherwise take as LIKE's own escape
        sql += " ESCAPE '" + LIKE_ESCAPE + "'";
      }
      return sql;
    }
    if (op instanceof BooleanAttribute) return this.buildFilter(op.isTrue());   // a boolean column alone is the condition: the same as .eq(true)
    if (op instanceof ConstantOperation) return constantValueString(op, this._dialect);
    if (op instanceof ScalarFunctionOperation || op instanceof ArithmeticOperation || op instanceof IntervalOperation
        || op instanceof ConcatOperation || op instanceof DateTruncOperation || op instanceof DateExtractOperation || op instanceof DateArithmeticOperation
        || op instanceof DateDiffOperation || op instanceof AggregateOperation || op instanceof CountAllOperation || op instanceof CaseOperation) {
      // an expression compared in a filter, or a conditional that is the filter, needs its columns' joins, then is written as in a select list
      // (an aggregate of a to-many step is a subquery: a WHERE cannot hold one, and a join would repeat the row)
      if (this._readingWhere) op = this._correlateAggregates(op);
      const required = new Map<JoinTreeNodeOperation, JoinTreeNodeOperation>();
      this._collectRequiredJoins(op, required);
      for (const node of required.values()) this._addJoin(node);
      return sqlOperationToString(this._rewriteOperation(op), this._dialect);
    }
    if (op instanceof ColumnWithJoin) {
      const { column, parent: node } = this._resolve(op);
      let ta: TableAlias;
      if (node !== undefined) {
        ta = this._tableAliasForTable(column.ownerRelation, this._joinTargetKey(node));
        this._addJoin(node);
      } else {
        ta = this._tableAliasForTable(column.ownerRelation);
      }
      return ta.name + '.' + column.name;
    }
    if (op instanceof TableAliasColumn) return op.tableAlias.name + '.' + op.column.name;
    if (op instanceof Column) {
      const ta = this._tableAliasForTable(op.ownerRelation);
      return ta.name + '.' + op.name;
    }
    throw new Error('Unknown operation in buildFilter: ' + op.constructor.name);
  }

  /**
   * The expression with each aggregate of a to-many step written as the scalar subquery that is its value for the row: it is no join of the
   * step, so the row is not repeated, and no WHERE holds an aggregate.
   */
  private _correlateAggregates(op: RelationalOperationElement): RelationalOperationElement {
    if (op instanceof AggregateOperation && op.window === undefined) {
      const steps = new Map<JoinTreeNodeOperation, JoinTreeNodeOperation>();
      this._collectRequiredJoins(op, steps);
      if ([...steps.values()].some(step => step.many)) return new RenderedSql(this._correlatedSubquery(op, [...steps.values()]));
      return op;
    }
    if (op instanceof ArithmeticOperation) {
      return withIntegerOperands(new ArithmeticOperation(this._correlateAggregates(op.left), op.operator, this._correlateAggregates(op.right), op.displayName), op);
    }
    if (op instanceof ScalarFunctionOperation && op.element instanceof RelationalOperationElement) {
      return new ScalarFunctionOperation(this._correlateAggregates(op.element), op.func, op.displayName, op.secondArg, op.extraArgs, op.cast);
    }
    return op;
  }

  /**
   * `(SELECT <aggregate> FROM <the to-many step> WHERE <its join to the row> AND <its filter and dates>)`: the steps the aggregate reads
   * below the first are joined in the subquery, each as it is joined in the query.
   */
  private _correlatedSubquery(aggregate: AggregateOperation, reached: JoinTreeNodeOperation[]): string {
    const steps = new Set<JoinTreeNodeOperation>();
    for (const reachedNode of reached) {
      for (let node: JoinTreeNodeOperation | undefined = reachedNode; node !== undefined; node = node.parent) steps.add(node);
    }
    const tops = [...steps].filter(node => node.parent === undefined);
    if (tops.length !== 1 || !tops[0].many) {
      throw new Error('An aggregate in a filter has to read through a to-many step from the row being filtered: '
        + 'the first step it follows is to-one, which a subquery of it cannot be correlated to');
    }
    const top = tops[0];
    const depth = (node: JoinTreeNodeOperation): number => { let n = 0; for (let p = node.parent; p !== undefined; p = p.parent) n++; return n; };
    const ordered = [...steps].sort((a, b) => depth(a) - depth(b));
    const outer = this._correlated;
    this._correlated = new Map([...outer, ...ordered.map(node => [node, new CorrelatedStep(node)] as const)]);
    try {
      const value = sqlOperationToString(this._rewriteOperation(aggregate), this._dialect);
      const first = this._tableAliasForTable(top.join.target, this._correlated.get(top));
      const conditions = [this.buildFilter(this._sided(top.join.operation, top))];
      if (top.join.filter !== undefined) conditions.push(this.buildFilter(top.join.filter));   // what the step was filtered by
      const topFilter = this._joinFilters.get(top);
      if (topFilter !== undefined) conditions.push(this.buildFilter(topFilter));
      let joins = '';
      for (const node of ordered.slice(1)) {
        const target = this._tableAliasForTable(node.join.target, this._correlated.get(node));
        const on = [this.buildFilter(this._sided(node.join.operation, node))];
        if (node.join.filter !== undefined) on.push(this.buildFilter(node.join.filter));
        const filter = this._joinFilters.get(node);
        if (filter !== undefined) on.push(this.buildFilter(filter));
        joins += ` ${JOIN_WORDS[node.join.kind]} JOIN ${this._relationSql(target)} AS ${target.name} ON (${on.join(' AND ')})`;
      }
      return `(SELECT ${value} FROM ${this._relationSql(first)} AS ${first.name}${joins} WHERE ${conditions.join(' AND ')})`;
    } finally {
      this._correlated = outer;
    }
  }

  /** The alias a relation is read under: one per join node, and one per table (by its qualified name) outside a join. */
  private _tableAliasForTable(table: Relation, key?: JoinKey): TableAlias {
    if (!(table instanceof NamedRelation)) throw new TypeError('A relation read by name needs a name: ' + table.constructor.name);
    const cacheKey = key ?? table.qualifiedName;
    if (this._tableAliasesByTable.has(cacheKey)) {
      return this._tableAliasesByTable.get(cacheKey)!;
    }
    const subSelect = key instanceof JoinTreeNodeOperation ? this._subSelects.get(key) : key instanceof ProjectionJoin ? this._subSelects.get(key.node) : undefined;
    // a relation read under a name (a result used as a table): the relation itself is what is written
    const ta = new TableAlias(subSelect ?? (table instanceof TableAlias ? table.relation : table), 't' + this._tableAliasIncr++);
    this._tableAliasesByTable.set(cacheKey, ta);
    return ta;
  }

  /** Whether a NOT IN also matches the rows with no value: a nullable column, as NULL NOT IN (...) is not true in SQL. */
  private _matchesNulls(op: NotInOperation): boolean {
    return op.element instanceof ColumnWithJoin && this._resolve(op.element).column.nullable;
  }

  /** What IN is of: a condition is bracketed, as a comparison and an AND are looser than IN. */
  private _inOperand(element: RelationalOperationElement): string {
    const sql = this.buildFilter(element);
    return isCondition(element) && !(element instanceof InOperation || element instanceof NotInOperation) ? '(' + sql + ')' : sql;
  }

  /** What follows FROM or JOIN: the table's name, or the query in parentheses, written by a generator of its own that numbers its aliases after this one's. */
  private _relationSql(alias: TableAlias): string {
    const relation = alias.relation;
    if (relation instanceof Table) return relation.qualifiedName;
    if (!(relation instanceof QueryExpression)) throw new TypeError('Cannot read ' + relation.constructor.name + ' in a query');
    return '(' + this._querySql(relation) + ')';
  }

  /** A query written by a generator of its own that numbers its aliases after this one's; a union is its two queries. */
  private _querySql(relation: QueryExpression): string {
    if (relation instanceof UnionOperation) {
      return this._unionSideSql(relation.left) + (relation.all ? ' UNION ALL ' : ' UNION ') + this._unionSideSql(relation.right);
    }
    if (!(relation instanceof QuerySpecification)) throw new TypeError('Cannot read ' + relation.constructor.name + ' in a query');
    const nested = new SQLQueryGenerator(this._dialect, this._tableAliasIncr);
    nested.generate(relation);
    const sql = nested.buildQueryString(); // it names its own relations as it is written, so read its count after
    this._tableAliasIncr = nested._tableAliasIncr;
    return sql;
  }

  /**
   * One side of a union: in brackets if it has an ORDER BY, a row limit or an offset, as SQL needs for them to belong to
   * that side and not to the whole union.
   */
  private _unionSideSql(side: QueryExpression): string {
    const sql = this._querySql(side);
    return side instanceof OrderedQuerySpecification && (side.orderBy.length > 0 || side.limit !== undefined || side.offset)
      ? '(' + sql + ')' : sql;
  }

  buildQueryString(): string {
    // a query written in FROM is numbered before the ones written in the joins after it
    const from = Array.from(this._from).filter(ta => !this._queryJoinTargets.has(ta)).map(ta => this._relationSql(ta) + ' AS ' + ta.name).join(',');
    const joins = this._join.map(j =>
      ' ' + JOIN_WORDS[j.kind] + ' JOIN ' + this._relationSql(j.target) + ' AS ' + j.target.name +
      ' ON (' + j.condition + (j.filterSql ? ' AND ' + j.filterSql : '') + ')',
    );

    return (this._distinct ? 'SELECT DISTINCT ' : 'SELECT ') + this._select.map(ca => sqlOperationToString(ca, this._dialect)).join(',') +
      // a relation joined on a condition is written in its JOIN, not listed in FROM because a column of it was read
      ' FROM ' + from +
      joins.join('') +
      this._buildWhere() +
      this._buildGroupBy() +
      this._buildHaving() +
      this._buildOrderBy() +
      this._buildLimit() +
      this._buildOffset();
  }

  private _buildWhere(): string {
    return this._where.length > 0 ? ' WHERE ' + this._where : '';
  }
  private _buildGroupBy(): string {
    return this._groupByParts.length > 0 ? ' GROUP BY ' + this._groupByParts.join(', ') : '';
  }
  private _buildHaving(): string {
    return this._having.length > 0 ? ' HAVING ' + this._having : '';
  }
  private _buildOrderBy(): string {
    if (this._orderByParts.length === 0) return '';
    // a SELECT DISTINCT is ordered by the names it selects the columns under, where the database needs that
    const shown = new Map<string, string>();
    if (this._distinct && this._dialect.distinctOrderedByName) {
      for (const ca of this._select) if (ca instanceof Alias) shown.set(sqlOperationToString(ca.element, this._dialect), this._dialect.quoteIdentifier(ca.name));
    }
    return ' ORDER BY ' + this._orderByParts.map(part => (shown.get(part.expression) ?? part.expression) + part.suffix).join(', ');
  }
  private _buildOffset(): string {
    return this._offset !== undefined ? ' OFFSET ' + this._offset : '';
  }

  private _buildLimit(): string {
    return this._limit !== undefined ? ' LIMIT ' + this._limit : '';
  }
}

export function querySqlToString(query: OrderedQuerySpecification, dialect: DialectName | SqlDialect = 'postgres'): string {
  const target = dialectOf(dialect);
  // a dialect that translates is written as Postgres, and then translated
  const qg = new SQLQueryGenerator(target.translate === undefined ? target : POSTGRES);
  qg.generate(query);
  const sql = qg.buildQueryString();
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

/** The joined table's column, read through the join. */
function asOfColumn(column: Column, node: JoinTreeNodeOperation): ColumnWithJoin {
  return new ColumnWithJoin(new Column(column.name, column.type, column.ownerRelation), node);
}

/** The root table's column: it is read directly, with no join. */
function asOfRootColumn(column: Column): Column {
  return new Column(column.name, column.type, column.ownerRelation);
}

function asOfAnd(ops: Operation[]): Operation {
  return ops.reduce((result, op) => new LogicalOperation(result, LogicalOperator.AND, op));
}

/** `start <= point AND end > point` (or `end IS NULL` when open ends are NULL). */
function asOfIntervalContains(start: Column, end: Column, point: Column, infiniteDatetime: string | undefined, node: JoinTreeNodeOperation): Operation {
  const afterStart = new ComparisonOperation(asOfColumn(start, node), ComparisonOperator.LESS_THAN_OR_EQUAL_TO, point);
  let beforeEnd: Operation = new ComparisonOperation(asOfColumn(end, node), ComparisonOperator.GREATER_THAN, point);
  if (infiniteDatetime === undefined) beforeEnd = new LogicalOperation(beforeEnd, LogicalOperator.OR, new IsNullOperation(asOfColumn(end, node)));
  return new LogicalOperation(afterStart, LogicalOperator.AND, beforeEnd);
}

/** The root row's point on the business-date axis: its date, or the start of its interval. */
function asOfBusinessPoint(root: MilestoningColumns | undefined): Column | undefined {
  if (root instanceof SingleBusinessDateColumn || root instanceof BusinessDateAndProcessingTemporalColumns) return root.businessDateColumn;
  if (root instanceof BusinessDateRangeColumns) return root.businessDateFromColumn;
  return undefined;
}

/** The root row's point on the processing axis: its snapshot time, or the start of its interval. */
function asOfProcessingPoint(root: MilestoningColumns | undefined): Column | undefined {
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
  return conditions.length > 0 ? asOfAnd(conditions) : null;
}

/** The joins a view needs, ancestors first. */
function viewJoinNodes(view: View): JoinTreeNodeOperation[] {
  return withAncestors(requiredJoinNodes([...view.columns, ...view.groupBy, view.filter]));
}

/** Throws ViewDefinitionError unless every joined milestoned table can be pinned to the root row's point in time. */
export function checkViewJoins(view: View): void {
  for (const node of viewJoinNodes(view)) {
    for (let step: JoinTreeNodeOperation | undefined = node; step !== undefined; step = step.parent) {
      if (step.businessDate !== null || step.processingDatetime !== null) {
        throw new ViewDefinitionError(
          `'${step.join.name}' was given a date, but a view has no dates: each joined table is pinned to the point in time of the row it is joined from`);
      }
    }
    buildAsOfJoinCondition(view.table, node);
  }
}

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
