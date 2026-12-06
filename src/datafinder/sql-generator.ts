import { Attribute, Comparand } from './attribute';
import { RelationalOperationElement, Operation, NoOperation, ConstantOperation, StringConstantOperation, IntegerConstantOperation, FloatConstantOperation, DateConstantOperation, DateTimeConstantOperation, BooleanConstantOperation, DecimalConstantOperation, LogicalOperation, LogicalOperator, ComparisonOperation, ComparisonOperator, IsNullOperation, IsNotNullOperation, InOperation, NotInOperation, NotOperation, AggregateOperation, AggregateOperator, ScalarFunctionOperation, ScalarFunction, VectorValue, VECTOR_METRICS, DateExtractOperation, DateArithmeticOperation, DateDiffOperation, WindowFunction, WindowFunctionOperation, WindowSpecification, Column, ColumnWithJoin, Table, JoinTreeNodeOperation, SortOperation, SortDirection, DatePart, CountAllOperation, Alias, DateOnly, LIKE_ESCAPE, ExistsOperation, NotExistsOperation, QuerySpecification, OrderedQuerySpecification, QueryExpression, RelationExistsOperation, JoinKind, UnionOperation, CaseOperation, ConcatOperation, DateTruncOperation, RecentDayOfWeekOperation, CurrentDateOperation, CurrentTimestampOperation, ArithmeticOperation, IntervalOperation, IntervalConstantOperation, ArithmeticOperator, containsAggregate, containsAggregateOrWindow, Relation, NamedRelation, TableAlias } from '../model/relational';
import { milestoningColumnsOf } from '../model/milestoning';
import { View } from '../model/view';
import { BooleanAttribute } from './typed-attributes';
import { DialectName, POSTGRES, SqlDialect, dialectOf, sortSuffix } from './dialect';
import { TableAliasColumn, RenderedSql, isCondition, embeddedOf, findColumn, walkRefs, requiredJoinNodes, joinFiltersOf, askedWithDates, mapOperation, buildQuerySpecification, reachesToMany, columnType, DISTINCT, taken, unaliased, buildAsOfJoinCondition, checkViewJoins } from './sql-query-builder';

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

/** The OVER clause that follows a function, with a space before it; `fallback` when the function has no window. */
function over(window: WindowSpecification | undefined, d: SqlDialect, fallback = ''): string {
  return window !== undefined ? ' ' + windowSpecToString(window, d) : fallback;
}

/** An extra argument of a function, written as a literal: a string quoted, a number as it is. */
function extraArgSql(arg: unknown, d: SqlDialect): string {
  return typeof arg === 'string' ? d.stringLiteral(arg) : String(arg);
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
    parts.push(...operation.extraArgs.map(arg => extraArgSql(arg, d)));
    const sql = fn + '(' + parts.join(', ') + ')';
    return sql + over(operation.window, d, ' OVER ()');
  }
  if (operation instanceof AggregateOperation && operation.operator === AggregateOperator.COUNT_DISTINCT) {
    return 'COUNT(DISTINCT ' + sqlOperationToString(operation.element, d) + ')';
  }
  if (operation instanceof AggregateOperation && operation.operator === AggregateOperator.STRING_AGG) {
    const sql = d.stringAgg(
      sqlOperationToString(operation.element, d),
      d.stringLiteral(operation.separator ?? ''),
      operation.orderBy.map(s => ({ expression: sqlOperationToString(s.column, d), descending: s.direction === SortDirection.DESC, nullsFirst: s.nullsFirst })),
      operation.window !== undefined,
    );
    return sql + over(operation.window, d);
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
    return fn + '(' + sqlOperationToString(operation.element, d) + ')' + over(operation.window, d);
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
    parts.push(...operation.extraArgs.map(arg => extraArgSql(arg, d)));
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

  private _rewriteOperation<T extends RelationalOperationElement | SortOperation | WindowSpecification>(op: T): T {
    return mapOperation(op, part => this._rewritten(part));
  }

  /** What takes the place of a column, a CASE or a condition in a SELECT or a WHERE; undefined for any other expression, which is rewritten by what it is made of. */
  private _rewritten(op: unknown): RelationalOperationElement | undefined {
    if (op instanceof Attribute || op instanceof ColumnWithJoin) {
      const { column, parent } = this._resolve(op);
      return new TableAliasColumn(column, this._tableAliasForTable(column.ownerRelation, this._joinTargetKey(parent)));
    }
    if (op instanceof Column) return new TableAliasColumn(op, this._tableAliasForTable(op.ownerRelation));
    if (op instanceof CaseOperation) return new RenderedSql(this._caseSql(op));
    if (isCondition(op)) return new RenderedSql(this.buildFilter(op as Operation)); // a condition inside an expression, such as the argument of an aggregate
    return undefined;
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
        col.window ? this._rewriteOperation(col.window) : undefined,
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
      if ([...node.ancestors()].some(isMilestonedStep)) split.add(node);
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
      for (const node of reachedNode.ancestors(true)) steps.add(node);
    }
    const tops = [...steps].filter(node => node.parent === undefined);
    if (tops.length !== 1 || !tops[0].many) {
      throw new Error('An aggregate in a filter has to read through a to-many step from the row being filtered: '
        + 'the first step it follows is to-one, which a subquery of it cannot be correlated to');
    }
    const top = tops[0];
    const depth = (node: JoinTreeNodeOperation): number => [...node.ancestors()].length;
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
      const joins: Join[] = [];
      for (const node of ordered.slice(1)) {
        const target = this._tableAliasForTable(node.join.target, this._correlated.get(node));
        const on = [this.buildFilter(this._sided(node.join.operation, node))];
        if (node.join.filter !== undefined) on.push(this.buildFilter(node.join.filter));
        const filter = this._joinFilters.get(node);
        if (filter !== undefined) on.push(this.buildFilter(filter));
        joins.push(new Join(node.join.kind, target, on.join(' AND ')));
      }
      return `(SELECT ${value} FROM ${this._relationSql(first)} AS ${first.name}${joins.map(j => this._joinSql(j)).join('')} WHERE ${conditions.join(' AND ')})`;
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

  private _joinSql(j: Join): string {
    return ' ' + JOIN_WORDS[j.kind] + ' JOIN ' + this._relationSql(j.target) + ' AS ' + j.target.name +
      ' ON (' + j.condition + (j.filterSql ? ' AND ' + j.filterSql : '') + ')';
  }

  buildQueryString(): string {
    // a query written in FROM is numbered before the ones written in the joins after it
    const from = Array.from(this._from).filter(ta => !this._queryJoinTargets.has(ta)).map(ta => this._relationSql(ta) + ' AS ' + ta.name).join(',');
    const joins = this._join.map(j => this._joinSql(j));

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

