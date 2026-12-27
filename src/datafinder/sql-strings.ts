/**
 * The SQL string of a query, written from the class form of `sql-query-builder`: the spelling of operators, literals, dates, intervals and
 * functions, and an expression written out.
 */
import { RelationalOperationElement, ConstantOperation, StringConstantOperation, IntegerConstantOperation, DoubleConstantOperation, DateConstantOperation, DateTimeConstantOperation, BooleanConstantOperation, DecimalConstantOperation, LogicalOperation, LogicalOperator, ComparisonOperator, AggregateOperation, AggregateOperator, ScalarFunctionOperation, ScalarFunction, VectorValue, VECTOR_METRICS, DateExtractOperation, DateArithmeticOperation, DateDiffOperation, WindowFunction, WindowFunctionOperation, WindowSpecification, SortDirection, DatePart, CountAllOperation, Alias, DateOnly, JoinKind, ConcatOperation, DateTruncOperation, RecentDayOfWeekOperation, CurrentDateOperation, CurrentTimestampOperation, ArithmeticOperation, IntervalOperation, IntervalConstantOperation, ArithmeticOperator, DateTimeMicros } from '../model/relational';
import { RelationExistsOperation, Table, QueryExpression, UnionOperation, TableAlias, JoinOperation, SortOperation, OrderedQuerySpecification, QuerySpecification, NoOperation, ComparisonOperation, IsNullOperation, IsNotNullOperation, InOperation, NotInOperation, NotOperation, CaseOperation, LIKE_ESCAPE } from '../model/relational';
import { SqlDialect } from './dialect';
import { TableAliasColumn, isCondition, columnType } from './sql-query-builder';

export const JOIN_WORDS: Record<JoinKind, string> = {
  [JoinKind.INNER]: 'INNER', [JoinKind.LEFT]: 'LEFT OUTER', [JoinKind.RIGHT]: 'RIGHT OUTER', [JoinKind.FULL]: 'FULL OUTER',
};

export function sqlFormatDatetime(value: Date): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  // the fraction only when there is one, so a time of whole seconds is written as it always was
  const micros = value instanceof DateTimeMicros ? value.microOfSecond : value.getUTCMilliseconds() * 1000;
  const fraction = micros ? `.${pad(micros, 6)}` : '';
  return `'${pad(value.getUTCFullYear(), 4)}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())} ${pad(value.getUTCHours())}:${pad(value.getUTCMinutes())}:${pad(value.getUTCSeconds())}${fraction}'`;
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
  [ComparisonOperator.REGEX_SEARCH]: ' REGEX_SEARCH ',   // written by the dialect, see buildFilter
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

/** The arithmetic that is `copy` of `of`, as it says its operands are integers. */
export function withIntegerOperands(copy: ArithmeticOperation, of: ArithmeticOperation): ArithmeticOperation {
  copy.integerOperands = of.integerOperands;
  return copy;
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

/**
 * `INTERVAL '5' DAY` in the units ANSI has (YEAR, MONTH, DAY, HOUR, MINUTE, SECOND): a week is 7 days and a microsecond a millionth of a
 * second.
 */
export function intervalString(n: number, unit: DatePart, d: SqlDialect): string {
  if (unit === DatePart.WEEK) { n *= 7; unit = DatePart.DAY; }
  else if (unit === DatePart.MICROSECOND) {
    const sign = n < 0 ? '-' : '';
    const whole = Math.trunc(Math.abs(n) / 1_000_000);
    return d.intervalLiteral(`${sign}${whole}.${String(Math.abs(n) % 1_000_000).padStart(6, '0')}`, 'SECOND');
  } else if (unit === DatePart.QUARTER || unit === DatePart.ISODOW || unit === DatePart.DOY) {
    throw new Error(`A length of time is not counted in ${unit}`);
  }
  return d.intervalLiteral(String(n), unit);
}

export const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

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

// --- the constructs that more than one kind of node writes: a function that has the same syntax wherever it is used -------------------

function cast(sql: string, sqlType: string): string {
  return `CAST(${sql} AS ${sqlType})`;
}

function extract(part: string, sql: string): string {
  return `EXTRACT(${part} FROM ${sql})`;
}

function dateTrunc(part: string, sql: string): string {
  return `DATE_TRUNC('${part}', ${sql})`;
}

/** `function(argument, ...)`. */
function call(fn: string, ...args: string[]): string {
  return fn + '(' + args.join(', ') + ')';
}

/** `CASE [operand] WHEN <when> THEN <then> ... [ELSE <default>] END`: searched when there is no operand, simple when there is one. */
function caseSql(operand: string | undefined, whens: [string, string][], fallback: string | undefined): string {
  return 'CASE' + (operand !== undefined ? ' ' + operand : '') + whens.map(([when, then]) => ` WHEN ${when} THEN ${then}`).join('')
    + (fallback !== undefined ? ' ELSE ' + fallback : '') + ' END';
}

/** `ORDER BY` and what is ordered by. */
function orderBy(items: string[]): string {
  return 'ORDER BY ' + items.join(', ');
}

/** The OVER clause that follows a function, with a space before it: nothing when it has no window, unless it is `always`, which is over all the rows (`OVER ()`). */
export function over(window: WindowSpecification | undefined, d: SqlDialect, always = false): string {
  const spec = window ?? (always ? new WindowSpecification() : undefined);
  return spec !== undefined ? ' ' + toSqlString(spec, d) : '';
}

// --- a node of a query: one handler for each kind of node, each writing its parts by calling `toSqlString` -------------------------------

type Handler<T> = (node: T, d: SqlDialect, asOperand: boolean) => string;
type Kind = abstract new (...args: never[]) => unknown;
const handlers = new Map<Kind, Handler<never>>();

function handle<T>(kind: abstract new (...args: never[]) => T, handler: Handler<T>): void {
  handlers.set(kind, handler);
}

/**
 * A resolved node of the class form as SQL: the handler of its kind writes it, and writes what it is made of by calling this again, so a
 * condition, an expression and a literal are all written the same way. `asOperand` is for what is compared, combined or chosen between (the
 * operands of a comparison, an arithmetic, a `||`, an IN, a CASE): a date there is a bare quoted literal, where in a select list, in a
 * function's argument or a grouping it is typed (`DATE '2020-01-01'`), as a bare quoted literal would come back as text.
 */
export function toSqlString(node: unknown, d: SqlDialect, asOperand = false): string {
  for (let proto = Object.getPrototypeOf(node) as object | null; proto !== null; proto = Object.getPrototypeOf(proto) as object | null) {
    const handler = handlers.get((proto as { constructor: Kind }).constructor);
    if (handler !== undefined) return handler(node as never, d, asOperand);
  }
  const name = (node as object).constructor.name;
  if (isCondition(node)) throw new TypeError('A condition is written once its columns and joins are resolved: ' + name);
  throw new TypeError('Not something that is written as SQL: ' + name);
}

/** An expression as it is written in a select list: a constant is typed. */
export function sqlOperationToString(operation: RelationalOperationElement, d: SqlDialect): string {
  return toSqlString(operation, d);
}

/** A condition as it is written where it is a filter (a WHERE, a HAVING, a join's ON): a constant in it is bare, as in a comparison. */
export function sqlConditionToString(op: RelationalOperationElement, d: SqlDialect): string {
  return toSqlString(op, d, true);
}

const operand = (node: unknown, d: SqlDialect): string => toSqlString(node, d, true);

/** A side of a comparison, or what a null check is of: a comparison there (a boolean column = a comparison) is in brackets, as `a = b > 2` is not read as `a = (b > 2)`. */
const side = (node: unknown, d: SqlDialect): string => (node instanceof ComparisonOperation ? '(' + toSqlString(node, d) + ')' : operand(node, d));

handle(NoOperation, () => '');
handle(TableAliasColumn, (node, d) => d.identifier(node.tableAlias.name) + '.' + d.columnName(node.column.name));

handle(StringConstantOperation, (node, d) => d.stringLiteral(node.value));
handle(DateConstantOperation, (node, d, asOperand) => (asOperand ? sqlFormatDate(node.value) : d.dateLiteral(sqlFormatDate(node.value))));
handle(DateTimeConstantOperation, (node, d, asOperand) => (asOperand ? sqlFormatDatetime(node.value) : d.timestampLiteral(sqlFormatDatetime(node.value))));
handle(IntegerConstantOperation, node => String(node.value));
// 200.0, so it stays a float
handle(DoubleConstantOperation, node => Number.isInteger(node.value) && Math.abs(node.value) < 1e21 ? node.value.toFixed(1) : String(node.value));
handle(BooleanConstantOperation, node => node.value ? 'TRUE' : 'FALSE');
// a decimal is the DECIMAL it is, from its digits as text; a number is written as it is
handle(DecimalConstantOperation, node => node.decimal === undefined
  ? String(node.value) : cast(`'${node.decimal.text}'`, `DECIMAL(${node.decimal.precision}, ${node.decimal.scale})`));
handle(IntervalConstantOperation, (node, d) => d.intervalLiteral(String(node.value.totalSeconds()), 'SECOND'));
handle(CurrentDateOperation, () => 'CURRENT_DATE');
handle(CurrentTimestampOperation, (_node, d) => d.currentTimestamp);

handle(LogicalOperation, (node, d) => {
  let left = operand(node.left, d);
  let right = operand(node.right, d);
  if (needsParentheses(node, node.left)) left = '(' + left + ')';
  if (needsParentheses(node, node.right)) right = '(' + right + ')';
  return left + LOGICAL_OPERATOR_STR[node.operator] + right;
});
handle(NotOperation, (node, d) => 'NOT (' + operand(node.element, d) + ')');
handle(IsNotNullOperation, (node, d) => side(node.element, d) + ' IS NOT NULL');
handle(IsNullOperation, (node, d) => side(node.element, d) + ' IS NULL');

function inString(node: InOperation | NotInOperation, d: SqlDialect): string {
  let element = operand(node.element, d);
  if (isCondition(node.element) && !(node.element instanceof InOperation || node.element instanceof NotInOperation)) {
    element = '(' + element + ')';   // a comparison and an AND are looser than IN
  }
  const values = '(' + node.values.map(value => operand(value, d)).join(', ') + ')';
  return node instanceof NotInOperation ? d.notIn(element, values) : `${element} IN ${values}`;
}
handle(InOperation, inString);
handle(NotInOperation, inString);

handle(ComparisonOperation, (node, d) => {
  if (node.operator === ComparisonOperator.REGEX_SEARCH) return d.regexSearch(operand(node.left, d), operand(node.right, d));
  let sql = side(node.left, d) + COMPARISON_OPERATOR_STR[node.operator] + side(node.right, d);
  if ((node.operator === ComparisonOperator.LIKE || node.operator === ComparisonOperator.NOT_LIKE)
    && node.right instanceof StringConstantOperation
    && (node.right.value.includes(LIKE_ESCAPE) || node.right.value.includes('\\'))) {
    // the pattern has a literal %, _ or escape character in it, or a backslash, which Postgres and Databricks
    // would otherwise take as LIKE's own escape
    sql += " ESCAPE '" + LIKE_ESCAPE + "'";
  }
  return sql;
});

handle(RelationExistsOperation, (node, d) => {
  if (!(node.relation instanceof TableAlias)) throw new TypeError('An EXISTS is written once the relation it reads is an alias');
  return d.exists(selectString('1', node.relation, [], operand(node.condition, d), false, d));
});

handle(WindowSpecification, (node, d) => {
  const parts: string[] = [];
  if (node.partitionBy.length > 0) parts.push('PARTITION BY ' + node.partitionBy.map(part => toSqlString(part, d)).join(', '));
  if (node.orderBy.length > 0) parts.push(orderBy(node.orderBy.map(sort => toSqlString(sort, d))));
  return 'OVER (' + parts.join(' ') + ')';
});

/** What a sort orders by (a column or an expression, or by its name a column of the select: an `Alias`), and where the missing values go. */
handle(SortOperation, (node, d) => (node.column instanceof Alias ? d.quoteIdentifier(node.column.name) : toSqlString(node.column, d)) + d.sortSuffix(node));

handle(WindowFunctionOperation, (node, d) => {
  const args: string[] = [];
  if (node.element !== null && node.element !== undefined) args.push(toSqlString(node.element, d));
  if (node.secondArg !== undefined) args.push(String(node.secondArg));
  args.push(...node.extraArgs.map(arg => extraArgSql(arg, d)));
  return call(WINDOW_SQL_NAMES[node.func], ...args) + over(node.window, d, true);
});

handle(AggregateOperation, (node, d) => {
  const element = toSqlString(node.element, d);
  if (node.operator === AggregateOperator.COUNT_DISTINCT) return call('COUNT', 'DISTINCT ' + element);
  if (node.operator === AggregateOperator.STRING_AGG) {
    const sql = d.stringAgg(
      element,
      d.stringLiteral(node.separator ?? ''),
      node.orderBy.map(sort => ({ expression: toSqlString(sort.column, d), descending: sort.direction === SortDirection.DESC, nullsFirst: sort.nullsFirst })),
      node.window !== undefined,
    );
    return sql + over(node.window, d);
  }
  if (node.operator === AggregateOperator.PERCENTILE_CONT || node.operator === AggregateOperator.PERCENTILE_DISC) {
    // ANSI's ordered-set aggregate: the fraction is the argument, and the values it is taken from are ordered in the group. A continuous
    // percentile interpolates, so it takes the values as floating point
    const values = node.operator === AggregateOperator.PERCENTILE_CONT ? cast(element, d.doubleType) : element;
    return d.percentile(node.operator, String(node.fraction), values, node.fromLargest);
  }
  const boolean = (node.operator === AggregateOperator.BOOL_AND || node.operator === AggregateOperator.BOOL_OR) && isCondition(node.element);
  const sql = call(d.functionName(AGGREGATE_SQL_NAMES[node.operator] ?? node.operator), boolean ? d.booleanArgument(element) : element) + over(node.window, d);
  if (node.operator === AggregateOperator.BOOL_AND || node.operator === AggregateOperator.BOOL_OR) {
    // all of nothing is true and any of nothing is false, the identities of AND and OR: SQL's BOOL_AND and BOOL_OR leave a missing value out, and give
    // NULL for a group with no other, or no rows
    return call('COALESCE', sql, node.operator === AggregateOperator.BOOL_AND ? 'TRUE' : 'FALSE');
  }
  return sql;
});

/**
 * The modulo as it is defined in mathematics, never negative and less than the divisor (`-7 mod 3` is 2, as Legend's `mod` has it): SQL's MOD takes the sign
 * of the dividend, so the remainder (between minus the divisor and the divisor) is brought into range by adding the divisor and taking the remainder again.
 * The divisor's sign does not matter: the result is the same for 3 and -3.
 */
function euclideanMod(value: string, divisor: number, d: SqlDialect): string {
  return d.mod(d.mod(value, String(divisor)) + ` + ${divisor}`, String(divisor));
}

/**
 * Round to `secondArg` decimal places (none, if omitted), a value halfway between two numbers to the even one (`round(2.5)` is 2 and `round(3.5)` is 4), as
 * Legend and IEEE 754 do. SQL's ROUND takes it away from zero (and PostgreSQL's takes a double to the even one but a decimal away from zero), and what rounds
 * to the even one is not spelled the same in the databases that have it (ROUND_EVEN, BROUND, ROUNDBANKERS), so it is written with FLOOR, which they all
 * have: the value scaled to a whole number of places, `s`, is rounded up, `n = FLOOR(s + 0.5)`, and a tie (`s` a half more than a whole number) whose `n` is
 * odd goes one down instead.
 */
function roundHalfEven(node: ScalarFunctionOperation, d: SqlDialect): string {
  const places = node.secondArg ?? 0;
  const value = operand(node.element, d);
  const kind = (node as { numberKind?: () => string }).numberKind?.();
  // a node with a cast is a float rounded to an integer (`round()` of a double), whose input is not an integer
  const integer = kind === 'integer' && !node.cast, decimal = kind === 'decimal';
  if (integer && places >= 0) return value;   // a whole number has no places after the point to round
  const scale = 10 ** Math.abs(places);
  // a decimal stays a decimal, with decimal literals: some databases read a fraction as a float, and DuckDB divides a decimal to a double
  const literal = (text: string, digits: number) => decimal ? cast(`'${text}'`, `DECIMAL(${digits}, ${digits})`) : text;
  const half = literal('0.5', 1);
  let scaled: string;
  if (integer) scaled = `(${cast(value, d.doubleType)} / ${scale})`;   // the places before the point: through a double, which holds a whole number up to 2^53 exactly, as the integer division would truncate
  else if (places === 0) scaled = value;
  else if (places > 0) scaled = `(${value} * ${scale})`;
  else scaled = decimal ? `(${value} * ${literal('0.' + '0'.repeat(-places - 1) + '1', -places)})` : `(${value} / ${scale})`;
  const up = `FLOOR(${scaled} + ${half})`;
  const even = `(${up} - ${caseSql(undefined, [[`${scaled} - FLOOR(${scaled}) = ${half} AND FLOOR(${up} * ${half}) * 2 <> ${up}`, '1']], '0')})`;
  if (places > 0) return decimal ? `(${even} * ${literal('0.' + '0'.repeat(places - 1) + '1', places)})` : `(${even} / ${scale})`;
  if (places < 0) return integer ? cast(`(${even} * ${scale})`, 'BIGINT') : `(${even} * ${scale})`;
  return even;
}

handle(ScalarFunctionOperation, (node, d) => {
  if (node.func === ScalarFunction.MOD && Number.isInteger(node.secondArg) && node.secondArg !== 0) {
    return euclideanMod(operand(node.element, d), Math.abs(node.secondArg!), d);
  }
  if (node.func === ScalarFunction.ROUND && node.extraArgs.length === 0) {
    const rounded = roundHalfEven(node, d);
    return node.cast ? cast(rounded, node.cast) : rounded;
  }
  const element = toSqlString(node.element, d);
  if (node.func === ScalarFunction.DAY_NAME) {
    // the name of the day is spelled out, as there is no standard function for it
    return caseSql(d.isoDayOfWeek(element), DAY_NAMES.map((name, i) => [String(i + 1), `'${name}'`] as [string, string]), undefined);
  }
  if (VECTOR_METRICS.has(node.func)) {
    const [vector] = node.extraArgs;
    if (!(vector instanceof VectorValue)) throw new Error(`${node.func} compares a vector column with a vector`);
    return d.vectorDistance(node.func, element, vector);
  }
  if (node.func === ScalarFunction.SUBSTRING && node.secondArg === undefined && node.extraArgs.length >= 1) {
    const [start, length] = node.extraArgs.map(arg => extraArgSql(arg, d));
    return d.substring(element, start, length);
  }
  const args = [element];
  if (node.secondArg !== undefined) args.push(String(node.secondArg));
  args.push(...node.extraArgs.map(arg => extraArgSql(arg, d)));
  const sql = node.func === ScalarFunction.MOD && args.length === 2 ? d.mod(args[0], args[1]) : call(d.functionName(SCALAR_SQL_NAMES[node.func]!), ...args);
  return node.cast ? cast(sql, node.cast) : sql;
});

handle(DateExtractOperation, (node, d) => {
  const element = toSqlString(node.element, d);
  if (node.part === DatePart.ISODOW) return d.isoDayOfWeek(element);
  if (node.part === DatePart.SECOND) return d.extractSecond(element);
  if (node.part === DatePart.MICROSECOND) return d.extractMicrosecond(element);
  return extract(d.extractPart(node.part), element);
});
handle(RecentDayOfWeekOperation, (node, d) => {
  const date = cast(toSqlString(node.element, d), 'DATE');
  // the days back to that day of the week: 0 to 6 on or before the date, 1 to 7 before it
  const back = `(${d.mod(`${d.isoDayOfWeek(date)} - ${node.day} + ${node.inclusive ? 7 : 6}`, '7')}${node.inclusive ? '' : ' + 1'})`;
  return `(${date} - ${cast(back, d.integerType)})`;
});
handle(DateTruncOperation, (node, d) => cast(dateTrunc(d.truncPart(node.part), toSqlString(node.element, d)), 'DATE'));
handle(DateArithmeticOperation, (node, d) => {
  const moved = `${toSqlString(node.element, d)} ${node.isAdd ? '+' : '-'} ${intervalString(node.n, node.unit, d)}`;
  // a date moved by days, months or years is a date: DuckDB and Postgres make it a timestamp at midnight
  return columnType(node.element).toUpperCase() === 'DATE' ? cast(moved, 'DATE') : moved;
});
handle(DateDiffOperation, (node, d) => {
  const other = node.other instanceof RelationalOperationElement
    ? toSqlString(node.other, d)
    : node.other instanceof DateOnly ? sqlFormatDate(node.other) : sqlFormatDatetime(node.other);
  return d.dateDiff(node.unit, toSqlString(node.element, d), other);
});
handle(CountAllOperation, () => call('COUNT', '*'));

handle(CaseOperation, (node, d) =>
  caseSql(undefined, [[operand(node.condition, d), operand(node.then, d)]], node.fallback !== undefined ? operand(node.fallback, d) : undefined));
handle(ConcatOperation, (node, d) => node.parts.map(part => operand(part, d)).join(' || '));
// the timestamps are typed, as a select list's constants are
handle(IntervalOperation, (node, d) => toSqlString(node.left, d) + ' - ' + toSqlString(node.right, d));
handle(ArithmeticOperation, (node, d) => {
  let left = operand(node.left, d);
  let right = operand(node.right, d);
  if (arithmeticNeedsParentheses(node, node.left, false)) left = '(' + left + ')';
  if (arithmeticNeedsParentheses(node, node.right, true)) right = '(' + right + ')';
  // a division is a double, but Postgres divides an integer by an integer as integers: 1 / 2 is 0
  if (node.operator === ArithmeticOperator.DIVIDE && node.integerOperands) left = cast(left, d.doubleType);
  return left + ' ' + node.operator + ' ' + right;
});
handle(Alias, (node, d) => toSqlString(node.element, d) + ' AS ' + d.quoteIdentifier(node.name));

// --- a query ------------------------------------------------------------------------------------------------------------------------

handle(Table, (node, d) => node.qualifiedName.split('.').map(part => d.identifier(part)).join('.'));
/** `<relation> AS t1`: what follows FROM or JOIN, or an EXISTS reads. */
handle(TableAlias, (node, d) => toSqlString(node.relation, d) + ' AS ' + d.identifier(node.name));
/** A query in brackets: a derived table, or a scalar subquery when it is a value of one column. */
handle(QuerySpecification, (node, d) => '(' + queryToString(node, d) + ')');
handle(UnionOperation, (node, d) => {
  const union = (relation: UnionOperation): string => side(relation.left) + (relation.all ? ' UNION ALL ' : ' UNION ') + side(relation.right);
  const side = (relation: QueryExpression): string => {
    if (relation instanceof UnionOperation) return union(relation);
    if (!(relation instanceof QuerySpecification)) throw new TypeError('Cannot read ' + relation.constructor.name + ' in a query');
    const sql = queryToString(relation, d);
    // in brackets if it has an ORDER BY, a row limit or an offset, as SQL needs for them to belong to that side and not to the whole union
    return relation instanceof OrderedQuerySpecification && (relation.orderBy.length > 0 || relation.limit !== undefined || relation.offset) ? '(' + sql + ')' : sql;
  };
  return '(' + union(node) + ')';
});

/** `LEFT OUTER JOIN <relation> AS t1 ON (<condition> [AND <filter>])`, for a join whose target is an alias and whose condition is resolved. */
handle(JoinOperation, (node, d) => {
  if (!(node.target instanceof TableAlias)) throw new TypeError('A join is written against the alias of its relation: ' + node.target.constructor.name);
  const condition = node.filter === undefined || node.filter instanceof NoOperation
    ? node.operation : new LogicalOperation(node.operation, LogicalOperator.AND, node.filter);
  return ' ' + JOIN_WORDS[node.kind] + ' JOIN ' + toSqlString(node.target, d) + ' ON (' + operand(condition, d) + ')';
});

/** `SELECT [DISTINCT] <columns> FROM <table> AS t0 [<joins>] [WHERE <where>]`: the part of a query that an EXISTS has too. */
function selectString(columns: string, table: TableAlias | undefined, joins: readonly JoinOperation[], where: string, distinct: boolean, d: SqlDialect): string {
  let sql = 'SELECT ' + (distinct ? 'DISTINCT ' : '') + columns + ' FROM ' + (table !== undefined ? toSqlString(table, d) : '');
  sql += joins.map(join => toSqlString(join, d)).join('');
  return sql + (where ? ' WHERE ' + where : '');
}

/**
 * A query as SQL, not in brackets. The query is resolved: its columns, filter, grouping, having and sorts are expressions whose columns are
 * `TableAliasColumn`s (each read under the alias of its table), its `table` and the targets of its `joins` are aliases, and a relation that is
 * not a table is a query or a union that is resolved the same way. `planQuery` (in `sql-planner`) resolves a query that a finder asked for into
 * such a query.
 */
export function queryToString(query: QuerySpecification, d: SqlDialect): string {
  if (query.table !== undefined && !(query.table instanceof TableAlias)) throw new TypeError('A resolved query reads from an alias');
  let sql = selectString(query.columns.map(column => toSqlString(column, d)).join(d.listSeparator), query.table, query.joins, operand(query.filter, d), query.distinct, d);
  if (query.groupBy.length > 0) sql += ' GROUP BY ' + query.groupBy.map(group => toSqlString(group, d)).join(', ');
  const having = query.having !== undefined ? operand(query.having, d) : '';
  if (having) sql += ' HAVING ' + having;
  if (query instanceof OrderedQuerySpecification) {
    if (query.orderBy.length > 0) {
      // a SELECT DISTINCT is ordered by the names it selects the columns under, where the database needs that
      const shown = new Map<string, string>();
      if (query.distinct && d.distinctOrderedByName) {
        for (const column of query.columns) if (column instanceof Alias) shown.set(toSqlString(column.element, d), d.quoteIdentifier(column.name));
      }
      sql += ' ' + orderBy(query.orderBy.map(sort => {
        const expression = sort.column instanceof Alias ? undefined : toSqlString(sort.column, d);
        return expression !== undefined && shown.has(expression) ? shown.get(expression)! + d.sortSuffix(sort) : toSqlString(sort, d);
      }));
    }
    if (query.limit !== undefined) sql += ' LIMIT ' + query.limit;
    if (query.offset !== undefined) sql += ' OFFSET ' + query.offset;
  }
  return sql;
}

/** An extra argument of a function, written as a literal: a string quoted, a number as it is. */
function extraArgSql(arg: unknown, d: SqlDialect): string {
  if (typeof arg === 'string') return d.stringLiteral(arg);
  if (arg instanceof DateOnly) return d.dateLiteral(sqlFormatDate(arg));   // before Date: a DateOnly is a Date
  if (arg instanceof Date) return d.timestampLiteral(sqlFormatDatetime(arg));
  return typeof arg === 'boolean' ? (arg ? 'TRUE' : 'FALSE') : String(arg);
}

/**
 * A constant as it is written in a comparison: `constantValueString` is `toSqlString` of it as an operand.
 */
export function constantValueString(op: ConstantOperation, d: SqlDialect): string {
  return toSqlString(op, d, true);
}
