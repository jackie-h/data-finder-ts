/**
 * The SQL string of a query, written from the class form of `sql-query-builder`: the spelling of operators, literals, dates, intervals and
 * functions, and an expression written out.
 */
import { RelationalOperationElement, ConstantOperation, StringConstantOperation, IntegerConstantOperation, FloatConstantOperation, DateConstantOperation, DateTimeConstantOperation, BooleanConstantOperation, DecimalConstantOperation, LogicalOperation, LogicalOperator, ComparisonOperator, AggregateOperation, AggregateOperator, ScalarFunctionOperation, ScalarFunction, VectorValue, VECTOR_METRICS, DateExtractOperation, DateArithmeticOperation, DateDiffOperation, WindowFunction, WindowFunctionOperation, WindowSpecification, SortDirection, DatePart, CountAllOperation, Alias, DateOnly, JoinKind, ConcatOperation, DateTruncOperation, RecentDayOfWeekOperation, CurrentDateOperation, CurrentTimestampOperation, ArithmeticOperation, IntervalOperation, IntervalConstantOperation, ArithmeticOperator } from '../model/relational';
import { RelationExistsOperation, Table, QueryExpression, UnionOperation, TableAlias, JoinOperation, SortOperation, OrderedQuerySpecification, QuerySpecification, NoOperation, ComparisonOperation, IsNullOperation, IsNotNullOperation, InOperation, NotInOperation, NotOperation, CaseOperation, LIKE_ESCAPE } from '../model/relational';
import { SqlDialect, sortSuffix } from './dialect';
import { TableAliasColumn, isCondition, columnType, DISTINCT, taken } from './sql-query-builder';

export const JOIN_WORDS: Record<JoinKind, string> = {
  [JoinKind.INNER]: 'INNER', [JoinKind.LEFT]: 'LEFT OUTER', [JoinKind.RIGHT]: 'RIGHT OUTER', [JoinKind.FULL]: 'FULL OUTER',
};

export function sqlFormatDatetime(value: Date): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `'${pad(value.getUTCFullYear(), 4)}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())} ${pad(value.getUTCHours())}:${pad(value.getUTCMinutes())}:${pad(value.getUTCSeconds())}'`;
}

export function sqlFormatDate(value: Date): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `'${pad(value.getUTCFullYear(), 4)}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}'`;
}

export const LOGICAL_OPERATOR_STR: Record<LogicalOperator, string> = {
  [LogicalOperator.AND]: ' AND ',
  [LogicalOperator.OR]: ' OR ',
};

export const COMPARISON_OPERATOR_STR: Record<ComparisonOperator, string> = {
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

export const AGGREGATE_SQL_NAMES: Partial<Record<AggregateOperator, string>> = {
  [AggregateOperator.AVERAGE]: 'AVG',
};

/**
 * Comparisons that are never true for a missing value. Legend guards these on an optional property with IS NOT NULL;
 * it does not guard `=` (which a missing value never matches either). A `<>` of a column and a value is not guarded but
 * widened: `<> x OR IS NULL`.
 */
export const GUARDED_COMPARISONS = new Set<ComparisonOperator>([
  ComparisonOperator.LESS_THAN, ComparisonOperator.GREATER_THAN, ComparisonOperator.LESS_THAN_OR_EQUAL_TO,
  ComparisonOperator.GREATER_THAN_OR_EQUAL_TO, ComparisonOperator.LIKE,
]);

export const WINDOW_SQL_NAMES: Record<WindowFunction, string> = {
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
export const SCALAR_SQL_NAMES: Partial<Record<ScalarFunction, string>> = {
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

export function constantValueString(op: ConstantOperation, d: SqlDialect): string {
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
export function selectedConstantString(op: ConstantOperation, d: SqlDialect): string {
  if (op instanceof DateTimeConstantOperation) return 'TIMESTAMP ' + constantValueString(op, d);
  if (op instanceof DateConstantOperation) return 'DATE ' + constantValueString(op, d);
  return constantValueString(op, d);
}

/** The arithmetic that is `copy` of `of`, as it says its operands are integers. */
export function withIntegerOperands(copy: ArithmeticOperation, of: ArithmeticOperation): ArithmeticOperation {
  copy.integerOperands = of.integerOperands;
  return copy;
}

export function windowSpecToString(window: WindowSpecification, d: SqlDialect): string {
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
export function over(window: WindowSpecification | undefined, d: SqlDialect, fallback = ''): string {
  return window !== undefined ? ' ' + windowSpecToString(window, d) : fallback;
}

/** An extra argument of a function, written as a literal: a string quoted, a number as it is. */
export function extraArgSql(arg: unknown, d: SqlDialect): string {
  return typeof arg === 'string' ? d.stringLiteral(arg) : String(arg);
}

export const ARITHMETIC_PRECEDENCE: Record<ArithmeticOperator, number> = {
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

export function operandString(operation: RelationalOperationElement, d: SqlDialect): string {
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

export const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** What IN is of: a condition is bracketed, as a comparison and an AND are looser than IN. */
function inOperandString(element: RelationalOperationElement, d: SqlDialect): string {
  const sql = sqlConditionToString(element, d);
  return isCondition(element) && !(element instanceof InOperation || element instanceof NotInOperation) ? '(' + sql + ')' : sql;
}

/**
 * A condition written as SQL, where it is a filter: a WHERE, a HAVING, a join's ON, a CASE's WHEN or a selected condition. Each column in it is
 * a `TableAliasColumn`, as the generator resolves them, and a constant is written as it is in a comparison, not typed as in a select list.
 */
export function sqlConditionToString(op: RelationalOperationElement, d: SqlDialect): string {
  if (op instanceof NoOperation) return '';
  if (op instanceof InOperation) {
    return inOperandString(op.element, d) + ' IN (' + op.values.map(value => constantValueString(value, d)).join(', ') + ')';
  }
  if (op instanceof NotInOperation) {
    return inOperandString(op.element, d) + ' NOT IN (' + op.values.map(value => constantValueString(value, d)).join(', ') + ')';
  }
  if (op instanceof NotOperation) return 'NOT (' + sqlConditionToString(op.element, d) + ')';
  if (op instanceof IsNotNullOperation) return sqlConditionToString(op.element, d) + ' IS NOT NULL';
  if (op instanceof IsNullOperation) return sqlConditionToString(op.element, d) + ' IS NULL';
  if (op instanceof LogicalOperation) {
    let left = sqlConditionToString(op.left, d);
    let right = sqlConditionToString(op.right, d);
    if (needsParentheses(op, op.left)) left = '(' + left + ')';
    if (needsParentheses(op, op.right)) right = '(' + right + ')';
    return left + LOGICAL_OPERATOR_STR[op.operator] + right;
  }
  if (op instanceof ComparisonOperation && op.operator === ComparisonOperator.MATCHES) {
    return d.regexMatches(sqlConditionToString(op.left, d), sqlConditionToString(op.right, d));
  }
  if (op instanceof ComparisonOperation) {
    let sql = sqlConditionToString(op.left, d) + COMPARISON_OPERATOR_STR[op.operator] + sqlConditionToString(op.right, d);
    if ((op.operator === ComparisonOperator.LIKE || op.operator === ComparisonOperator.NOT_LIKE)
      && op.right instanceof StringConstantOperation
      && (op.right.value.includes(LIKE_ESCAPE) || op.right.value.includes('\\'))) {
      // the pattern has a literal %, _ or escape character in it, or a backslash, which Postgres and Databricks
      // would otherwise take as LIKE's own escape
      sql += " ESCAPE '" + LIKE_ESCAPE + "'";
    }
    return sql;
  }
  if (op instanceof ConstantOperation) return constantValueString(op, d);
  if (op instanceof RelationExistsOperation) {
    if (!(op.relation instanceof TableAlias)) throw new TypeError('An EXISTS is written once the relation it reads is an alias');
    return 'EXISTS (SELECT 1 FROM ' + relationString(op.relation, d) + ' AS ' + op.relation.name + ' WHERE ' + sqlConditionToString(op.condition, d) + ')';
  }
  if (isCondition(op)) throw new TypeError('A condition is written once its columns and joins are resolved: ' + op.constructor.name);
  return sqlOperationToString(op, d);   // a column or an expression: written as in a select list
}

/** The CASE, its condition resolved: constants in its branches are written as they are in a comparison. */
function caseString(op: CaseOperation, d: SqlDialect): string {
  const branch = (value: RelationalOperationElement): string =>
    value instanceof ConstantOperation ? constantValueString(value, d) : sqlOperationToString(value, d);
  let sql = 'CASE WHEN ' + sqlConditionToString(op.condition, d) + ' THEN ' + branch(op.then);
  if (op.fallback !== undefined) sql += ' ELSE ' + branch(op.fallback);
  return sql + ' END';
}

export function sqlOperationToString(operation: RelationalOperationElement, d: SqlDialect): string {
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
  if ((operation as unknown) instanceof QuerySpecification) {   // a query of one column is a value: the scalar subquery of an aggregate
    const query = operation as unknown as QuerySpecification;
    if (query.columns.length !== 1) throw new Error('A query is a value when it has one column');
    return '(' + queryToString(query, d) + ')';
  }
  if (operation instanceof CaseOperation) return caseString(operation, d);
  if (isCondition(operation)) return sqlConditionToString(operation, d);   // a condition in an expression, or selected as a column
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


// --- a query ------------------------------------------------------------------------------------------------------------------------

/** What follows FROM or JOIN: the name of a table, or the query (or the union of two queries) that the alias is of, in brackets. */
export function relationString(alias: TableAlias, d: SqlDialect): string {
  const relation = alias.relation;
  if (relation instanceof Table) return relation.qualifiedName;
  if (!(relation instanceof QueryExpression)) throw new TypeError('Cannot read ' + relation.constructor.name + ' in a query');
  return '(' + queryExpressionString(relation, d) + ')';
}

/** A query as SQL, or a union: its two sides. */
function queryExpressionString(relation: QueryExpression, d: SqlDialect): string {
  if (relation instanceof UnionOperation) return unionSideString(relation.left, d) + (relation.all ? ' UNION ALL ' : ' UNION ') + unionSideString(relation.right, d);
  if (!(relation instanceof QuerySpecification)) throw new TypeError('Cannot read ' + relation.constructor.name + ' in a query');
  return queryToString(relation, d);
}

/**
 * One side of a union: in brackets if it has an ORDER BY, a row limit or an offset, as SQL needs for them to belong to that side and not to
 * the whole union.
 */
function unionSideString(side: QueryExpression, d: SqlDialect): string {
  const sql = queryExpressionString(side, d);
  return side instanceof OrderedQuerySpecification && (side.orderBy.length > 0 || side.limit !== undefined || side.offset) ? '(' + sql + ')' : sql;
}

/** `LEFT OUTER JOIN <relation> AS t1 ON (<condition> [AND <filter>])`, for a join whose target is an alias and whose condition is resolved. */
export function joinString(join: JoinOperation, d: SqlDialect): string {
  if (!(join.target instanceof TableAlias)) throw new TypeError('A join is written against the alias of its relation: ' + join.target.constructor.name);
  const onFilter = join.filter !== undefined ? sqlConditionToString(join.filter, d) : '';
  return ' ' + JOIN_WORDS[join.kind] + ' JOIN ' + relationString(join.target, d) + ' AS ' + join.target.name +
    ' ON (' + sqlConditionToString(join.operation, d) + (onFilter ? ' AND ' + onFilter : '') + ')';
}

/**
 * A query as SQL. The query is resolved: its columns, filter, grouping, having and sorts are expressions whose columns are `TableAliasColumn`s
 * (each read under the alias of its table), its `table` and the targets of its `joins` are aliases, and a relation that is not a table has been
 * planned the same way. `planQuery` (in `sql-planner`) resolves a query that a finder asked for into such a query.
 */
export function queryToString(query: QuerySpecification, d: SqlDialect): string {
  if (query.table !== undefined && !(query.table instanceof TableAlias)) throw new TypeError('A resolved query reads from an alias');
  let sql = (query.distinct ? 'SELECT DISTINCT ' : 'SELECT ') + query.columns.map(column => sqlOperationToString(column, d)).join(',');
  sql += ' FROM ' + (query.table !== undefined ? relationString(query.table, d) + ' AS ' + query.table.name : '');
  sql += query.joins.map(join => joinString(join, d)).join('');
  const where = sqlConditionToString(query.filter, d);
  if (where) sql += ' WHERE ' + where;
  if (query.groupBy.length > 0) sql += ' GROUP BY ' + query.groupBy.map(group => sqlOperationToString(group, d)).join(', ');
  const having = query.having !== undefined ? sqlConditionToString(query.having, d) : '';
  if (having) sql += ' HAVING ' + having;
  if (query instanceof OrderedQuerySpecification) {
    if (query.orderBy.length > 0) {
      // a SELECT DISTINCT is ordered by the names it selects the columns under, where the database needs that
      const shown = new Map<string, string>();
      if (query.distinct && d.distinctOrderedByName) {
        for (const column of query.columns) if (column instanceof Alias) shown.set(sqlOperationToString(column.element, d), d.quoteIdentifier(column.name));
      }
      sql += ' ORDER BY ' + query.orderBy.map(sort => sortString(sort, d, shown)).join(', ');
    }
    if (query.limit !== undefined) sql += ' LIMIT ' + query.limit;
    if (query.offset !== undefined) sql += ' OFFSET ' + query.offset;
  }
  return sql;
}

/** What a sort orders by: a column or an expression, or by its name a column of the select (an `Alias`), and where the missing values go. */
function sortString(sort: SortOperation, d: SqlDialect, shown: ReadonlyMap<string, string>): string {
  if (sort.column instanceof Alias) return d.quoteIdentifier(sort.column.name) + sortSuffix(sort);
  const expression = sqlOperationToString(sort.column, d);
  return (shown.get(expression) ?? expression) + sortSuffix(sort);
}
