import { parseDateParts, parseDateTimeParts } from './iso-dates';

export enum ComparisonOperator {
  EQUAL = 'EQUAL',
  NOT_EQUAL = 'NOT_EQUAL',
  LESS_THAN = 'LESS_THAN',
  GREATER_THAN = 'GREATER_THAN',
  LESS_THAN_OR_EQUAL_TO = 'LESS_THAN_OR_EQUAL_TO',
  GREATER_THAN_OR_EQUAL_TO = 'GREATER_THAN_OR_EQUAL_TO',
  LIKE = 'LIKE',
  NOT_LIKE = 'NOT_LIKE',
  /** A regular expression searched anywhere in the text. */
  REGEX_SEARCH = 'REGEX_SEARCH',
}

/** The character that makes the next one literal in a LIKE pattern built from a value (`contains`, `startsWith`, ...). */
export const LIKE_ESCAPE = '!';

/**
 * `value` as part of a LIKE pattern that matches it literally: `%`, `_` and the escape character itself
 * would otherwise be wildcards.
 */
export function escapeLike(value: string): string {
  return value.replaceAll(LIKE_ESCAPE, LIKE_ESCAPE + LIKE_ESCAPE).replaceAll('%', LIKE_ESCAPE + '%').replaceAll('_', LIKE_ESCAPE + '_');
}

export enum LogicalOperator {
  AND = 'AND',
  OR = 'OR',
}

export enum AggregateOperator {
  COUNT = 'COUNT',
  SUM = 'SUM',
  MIN = 'MIN',
  MAX = 'MAX',
  AVERAGE = 'AVERAGE',
  STRING_AGG = 'STRING_AGG',
  COUNT_DISTINCT = 'COUNT_DISTINCT',
  STDDEV_SAMP = 'STDDEV_SAMP',
  STDDEV_POP = 'STDDEV_POP',
  VAR_SAMP = 'VAR_SAMP',
  VAR_POP = 'VAR_POP',
  BOOL_AND = 'BOOL_AND',
  BOOL_OR = 'BOOL_OR',
  PERCENTILE_CONT = 'PERCENTILE_CONT',
  PERCENTILE_DISC = 'PERCENTILE_DISC',
}

export enum ScalarFunction {
  DAY_NAME = 'DAY_NAME',
  ABS = 'ABS',
  CEILING = 'CEILING',
  FLOOR = 'FLOOR',
  MOD = 'MOD',
  POWER = 'POWER',
  SQRT = 'SQRT',
  ROUND = 'ROUND',
  UPPER = 'UPPER',
  LOWER = 'LOWER',
  TRIM = 'TRIM',
  LTRIM = 'LTRIM',
  RTRIM = 'RTRIM',
  LENGTH = 'LENGTH',
  REVERSE = 'REVERSE',
  LEFT = 'LEFT',
  RIGHT = 'RIGHT',
  REPEAT = 'REPEAT',
  REPLACE = 'REPLACE',
  SUBSTRING = 'SUBSTRING',
  COALESCE = 'COALESCE',
  SIN = 'SIN',
  COS = 'COS',
  TAN = 'TAN',
  ASIN = 'ASIN',
  ACOS = 'ACOS',
  ATAN = 'ATAN',
  ATAN2 = 'ATAN2',
  EXP = 'EXP',
  LOG = 'LOG',
  COSINE_DISTANCE = 'COSINE_DISTANCE',
  L2_DISTANCE = 'L2_DISTANCE',
  INNER_PRODUCT = 'INNER_PRODUCT',
}

export enum DatePart {
  YEAR = 'YEAR',
  MONTH = 'MONTH',
  DAY = 'DAY',
  HOUR = 'HOUR',
  MINUTE = 'MINUTE',
  SECOND = 'SECOND',
  QUARTER = 'QUARTER',
  WEEK = 'WEEK',
  ISODOW = 'ISODOW',
  DOY = 'DOY',
  MICROSECOND = 'MICROSECOND',
}

/** A day of the week, numbered as ISO does: Monday is 1 and Sunday is 7. */
export enum DayOfWeek {
  MONDAY = 1,
  TUESDAY = 2,
  WEDNESDAY = 3,
  THURSDAY = 4,
  FRIDAY = 5,
  SATURDAY = 6,
  SUNDAY = 7,
}

export enum SortDirection {
  ASC = 'ASC',
  DESC = 'DESC',
}

import type { AsOf, MilestoningColumns } from './milestoning';

export abstract class RelationalOperationElement {}

/**
 * Something that can be a column of the result, so can be given a name there:
 * `f.price().sum().alias('Total')`. The name is held by an `Alias` that wraps the column.
 */
export interface Aliasable {
  alias(name: string, description?: string): Alias;
}

/** Something the result can be ordered by: `f.id().count().ascending()`. */
export interface Sortable {
  /** Sort by this expression, smallest first. */
  ascending(): SortOperation;
  /** Sort by this expression, largest first. */
  descending(): SortOperation;
}

/** What is a condition as it stands, though it is not an `Operation`: a boolean column, which holds where it is true. */
export interface ReadsAsCondition {
  asCondition(): Operation;
}

/**
 * The condition that something is, where a filter, a `having`, a join, an `exists` or a `when` takes it in: a boolean column on its own
 * is `.isTrue()`, as in Python, so that nothing after this needs to know that a column can be a condition.
 */
export function conditionOf<T extends RelationalOperationElement>(condition: T | ReadsAsCondition): T | Operation {
  // anything else is not a condition, and what takes it in says so
  return condition !== null && typeof condition === 'object' && 'asCondition' in condition ? condition.asCondition() : condition;
}

export abstract class Operation extends RelationalOperationElement implements Aliasable {
  /** Name this column in the result: `f.price().sum().alias('Total')`, `f.age().gt(30).alias('Adult')`. */
  alias(name: string, description?: string): Alias { return new Alias(this, name, description); }

  and(other: RelationalOperationElement | ReadsAsCondition): Operation {
    return new LogicalOperation(this, LogicalOperator.AND, conditionOf(other));
  }

  /** The condition does not hold: `f.name().startsWith('Acme').not()`. */
  not(): Operation { return new NotOperation(this); }

  /** Combine with `other` using OR. A chain reads left to right: `a.or(b).and(c)` is `(a OR b) AND c`. */
  or(other: RelationalOperationElement | ReadsAsCondition): Operation {
    return new LogicalOperation(this, LogicalOperator.OR, conditionOf(other));
  }
}

export class NoOperation extends Operation {
  and(other: RelationalOperationElement | ReadsAsCondition): Operation {
    return conditionOf(other) as Operation;
  }

  /** No filter matches every row, so there is nothing to negate. */
  not(): Operation { throw new Error('No condition to negate: a query with no filter matches every row'); }

  /** No filter matches every row, so OR-ing anything with it still matches every row. */
  or(_other: RelationalOperationElement | ReadsAsCondition): Operation {
    return this;
  }
}

export abstract class ConstantOperation extends RelationalOperationElement implements Aliasable, Sortable {
  /** Name this column in the result. */
  alias(name: string, description?: string): Alias { return new Alias(this, name, description); }

  /** Sort by this expression, smallest first. */
  ascending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.ASC, nullsFirst(SortDirection.ASC, options?.nulls)); }

  /** Sort by this expression, largest first. */
  descending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.DESC, nullsFirst(SortDirection.DESC, options?.nulls)); }

  /** @internal The expression a function of this constant applies to: the constant itself. */
  functionInput(): RelationalOperationElement { return this; }

  /** @internal What a function of this constant is labelled after: its value, as text. */
  functionLabel(): string {
    const value = (this as unknown as { value: unknown }).value;
    if (value instanceof DateOnly) return value.toISOString().slice(0, 10);
    if (value instanceof Date) return value.toISOString().slice(0, 19).replace('T', ' ');
    return String(value);
  }
}

/** A constant that is a number, so it can be an operand of arithmetic: `constant(100).minus(f.price())`. */
export abstract class NumericConstantOperation extends ConstantOperation {
  abstract readonly value: number;

  arithmeticOperand(): RelationalOperationElement { return this; }
  comparisonOperand(): RelationalOperationElement { return this; }
}

export class IntegerConstantOperation extends NumericConstantOperation {
  constructor(readonly value: number) { super(); }
  numberKind(): 'integer' { return 'integer'; }
  aggregateKind(): AggregateConstructor<IntegerAggregateOperation> { return IntegerAggregateOperation; }
}

export class DoubleConstantOperation extends NumericConstantOperation {
  constructor(readonly value: number) { super(); }
  numberKind(): 'double' { return 'double'; }
  aggregateKind(): AggregateConstructor<DoubleAggregateOperation> { return DoubleAggregateOperation; }
}

export class StringConstantOperation extends ConstantOperation {
  constructor(readonly value: string) { super(); }
  comparisonOperand(): RelationalOperationElement { return this; }
}

/** Matches a zone-less calendar date such as `2024-06-01`. */
export const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A calendar date, held as UTC midnight. JavaScript has no date-only type, so this marks a `Date`
 * that was given as a date rather than a timestamp, and is rendered as a date literal (`'2024-06-01'`)
 * instead of a timestamp literal (`'2024-06-01 00:00:00'`).
 */
export class DateOnly extends Date {
  /** Only for the types: a plain `Date` is not a `DateOnly`, so `constant(date)` can tell a date from a timestamp. */
  declare readonly dateOnly: true;
}

/**
 * A point in time held to the microsecond, as Python's `datetime` is: a JavaScript `Date` stops at the millisecond. `microOfSecond` is the
 * whole fraction of the second (0 to 999999); the `Date` itself holds the milliseconds of it.
 */
export class DateTimeMicros extends Date {
  constructor(milliseconds: number, readonly microOfSecond: number) { super(milliseconds); }
}

/** A date written as text, `YYYY-MM-DD`, as the date (`parseDateParts` has Python's messages). */
export function parseDate(text: string): DateOnly {
  const { year, month, day } = parseDateParts(text);
  const date = new DateOnly(0);
  date.setUTCFullYear(year, month - 1, day);
  return date;
}

/** A datetime written as text, `YYYY-MM-DD HH:MM:SS`, as the datetime, and a date, `YYYY-MM-DD`, as the datetime at midnight. */
export function parseDateTime(text: string): Date {
  const { date, microOfSecond } = parseDateTimeParts(text);
  return microOfSecond % 1000 === 0 ? date : new DateTimeMicros(date.getTime(), microOfSecond);
}

export class DateConstantOperation extends ConstantOperation {
  constructor(readonly value: Date) { super(); }
  comparisonOperand(): RelationalOperationElement { return this; }
}

export class DateTimeConstantOperation extends ConstantOperation {
  constructor(readonly value: Date) { super(); }
  comparisonOperand(): RelationalOperationElement { return this; }
}

/** The date of the day the query runs, as `today()` gives it. */
export class CurrentDateOperation extends ConstantOperation {
  functionLabel(): string { return 'Today'; }
  comparisonOperand(): RelationalOperationElement { return this; }
}

/** The time the query runs, as `now()` gives it. */
export class CurrentTimestampOperation extends ConstantOperation {
  functionLabel(): string { return 'Now'; }
  comparisonOperand(): RelationalOperationElement { return this; }
}

/**
 * A decimal number as its digits, as Python's `decimal.Decimal` is: `decimal('0.10')` keeps its trailing zero, so it is written as
 * `CAST('0.10' AS DECIMAL(2, 2))`, where a number such as `0.1` would be written bare.
 */
export class Decimal {
  readonly text: string;

  constructor(value: string | number) {
    const text = typeof value === 'number' ? String(value) : value.trim();
    if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(text)) throw new TypeError(`A decimal is written as digits with an optional sign and fraction, not '${String(value)}'`);
    const negative = text.startsWith('-');
    const [whole, fraction = ''] = text.replace(/^[+-]/, '').split('.');
    this.text = (negative ? '-' : '') + (whole === '' ? '0' : whole) + (fraction === '' ? '' : '.' + fraction);
  }

  /** The digits after the point. */
  get scale(): number { return (this.text.split('.')[1] ?? '').length; }

  /** The digits, not counting the zeros before the first. */
  get precision(): number {
    const digits = this.text.replace(/^-/, '').replace('.', '').replace(/^0+/, '');
    return Math.max(digits.length, this.scale, 1);
  }

  toNumber(): number { return Number(this.text); }
  toString(): string { return this.text; }
}

/** A decimal from its digits: `decimal('0.10')`. */
export const decimal = (value: string | number): Decimal => new Decimal(value);

export class DecimalConstantOperation extends NumericConstantOperation {
  /** The number, and the digits it was given as when it is a `Decimal` (which are written as they are). */
  readonly value: number;
  readonly decimal?: Decimal;
  constructor(value: number | Decimal) {
    super();
    if (value instanceof Decimal) { this.decimal = value; this.value = value.toNumber(); } else this.value = value;
  }
  numberKind(): 'decimal' { return 'decimal'; }
  aggregateKind(): AggregateConstructor<DecimalAggregateOperation> { return DecimalAggregateOperation; }
}

export class BooleanConstantOperation extends ConstantOperation {
  constructor(readonly value: boolean) { super(); }
  comparisonOperand(): RelationalOperationElement { return this; }
}

export abstract class UnaryOperation extends Operation {
  constructor(readonly element: RelationalOperationElement) { super(); }
}

export abstract class BinaryOperation extends Operation {
  constructor(
    readonly left: RelationalOperationElement,
    readonly right: RelationalOperationElement,
  ) { super(); }
}

export class IsNullOperation extends UnaryOperation {}

export class IsNotNullOperation extends UnaryOperation {}

/** The element is one of `values` (`element IN (...)`). */
export class InOperation extends UnaryOperation {
  constructor(element: RelationalOperationElement, readonly values: ConstantOperation[]) { super(element); }
}

/** The element is none of `values` (`element NOT IN (...)`). */
export class NotInOperation extends UnaryOperation {
  constructor(element: RelationalOperationElement, readonly values: ConstantOperation[]) { super(element); }
}

/** The condition does not hold: `NOT (element)`. Negating it again gives the condition. */
export class NotOperation extends UnaryOperation {
  not(): Operation { return this.element as Operation; }

  /** The condition is one of `values`: `f.age().gt(50).alias('old')`, then `r.old.isIn([true, false])`. */
  isIn(values: readonly boolean[]): InOperation { return new InOperation(this, values.map(v => new BooleanConstantOperation(v))); }

  /** The condition is none of `values`. */
  isNotIn(values: readonly boolean[]): NotInOperation { return new NotInOperation(this, values.map(v => new BooleanConstantOperation(v))); }
}

export class ComparisonOperation extends BinaryOperation implements Typed<boolean> {
  declare readonly valueType?: boolean;
  constructor(
    left: RelationalOperationElement,
    readonly operator: ComparisonOperator,
    right: RelationalOperationElement,
  ) { super(left, right); }

  /** The condition is one of `values`: `f.age().gt(50).alias('old')`, then `r.old.isIn([true, false])`. */
  isIn(values: readonly boolean[]): InOperation { return new InOperation(this, values.map(v => new BooleanConstantOperation(v))); }

  /** The condition is none of `values`. */
  isNotIn(values: readonly boolean[]): NotInOperation { return new NotInOperation(this, values.map(v => new BooleanConstantOperation(v))); }
}

export class LogicalOperation extends BinaryOperation {
  constructor(
    left: RelationalOperationElement,
    readonly operator: LogicalOperator,
    right: RelationalOperationElement,
  ) { super(left, right); }

  /** The condition is one of `values`: `f.age().gt(50).alias('old')`, then `r.old.isIn([true, false])`. */
  isIn(values: readonly boolean[]): InOperation { return new InOperation(this, values.map(v => new BooleanConstantOperation(v))); }

  /** The condition is none of `values`. */
  isNotIn(values: readonly boolean[]): NotInOperation { return new NotInOperation(this, values.map(v => new BooleanConstantOperation(v))); }
}

export class WindowSpecification {
  constructor(
    readonly partitionBy: RelationalOperationElement[] = [],
    readonly orderBy: SortOperation[] = [],
  ) {}
}

export class AggregateOperation extends UnaryOperation implements Sortable {
  /** Sort by this expression, smallest first. */
  ascending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.ASC, nullsFirst(SortDirection.ASC, options?.nulls)); }

  /** Sort by this expression, largest first. */
  descending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.DESC, nullsFirst(SortDirection.DESC, options?.nulls)); }

  constructor(
    element: RelationalOperationElement,
    readonly operator: AggregateOperator,
    readonly displayName?: string,
    readonly window?: WindowSpecification,
    /** For STRING_AGG: what goes between the values. */
    readonly separator?: string,
    /** For STRING_AGG: the order the values are joined in. */
    readonly orderBy: SortOperation[] = [],
    /** For PERCENTILE_CONT and PERCENTILE_DISC: the fraction (0 to 1) of the values that fall below the result. */
    readonly fraction?: number,
    /** For PERCENTILE_CONT and PERCENTILE_DISC: whether the values are read from the largest, not the smallest. */
    readonly fromLargest: boolean = false,
  ) { super(element); }

  arithmeticOperand(): RelationalOperationElement { return this; }
  comparisonOperand(): RelationalOperationElement { return this; }

  /** The same aggregate over a window of rows instead of a group: it keeps its type. */
  over(partitionBy?: RelationalOperationElement[], orderBy?: SortOperation[]): this {
    if (this.operator === AggregateOperator.PERCENTILE_CONT || this.operator === AggregateOperator.PERCENTILE_DISC) {
      throw new Error('A percentile is worked out over a group of rows, so it cannot be given a window');
    }
    const kind = this.constructor as new (...args: ConstructorParameters<typeof AggregateOperation>) => this;
    return new kind(this.element, this.operator, this.displayName,
      new WindowSpecification(partitionBy ?? [], orderBy ?? []), this.separator, this.orderBy);
  }
}

/** The constructor of an aggregate, which an expression says it gives. */
export type AggregateConstructor<A extends AggregateOperation> = new (
  element: RelationalOperationElement, operator: AggregateOperator, displayName?: string,
  window?: WindowSpecification, separator?: string, orderBy?: SortOperation[], fraction?: number, fromLargest?: boolean,
) => A;

/** An aggregate of an expression whose type is not known: it takes any comparison. */
export class UntypedAggregateOperation extends AggregateOperation {
  numberKind(): 'unknown' { return 'unknown'; }
}
/** An aggregate that gives a whole number: a count, or the sum, minimum or maximum of integers. */
export class IntegerAggregateOperation extends AggregateOperation {
  numberKind(): 'integer' { return 'integer'; }
  aggregateKind(): AggregateConstructor<IntegerAggregateOperation> { return IntegerAggregateOperation; }
}
/** An aggregate that gives a floating-point number: an average, a standard deviation, a variance, or the sum of doubles. */
export class DoubleAggregateOperation extends AggregateOperation {
  numberKind(): 'double' { return 'double'; }
  aggregateKind(): AggregateConstructor<DoubleAggregateOperation> { return DoubleAggregateOperation; }
}
/** An aggregate that gives a decimal. */
export class DecimalAggregateOperation extends AggregateOperation {
  numberKind(): 'decimal' { return 'decimal'; }
  aggregateKind(): AggregateConstructor<DecimalAggregateOperation> { return DecimalAggregateOperation; }
}
/** An aggregate that gives text: the minimum or maximum of text, or text joined. */
export class StringAggregateOperation extends AggregateOperation {
  aggregateKind(): AggregateConstructor<StringAggregateOperation> { return StringAggregateOperation; }

  /**
   * The text of each group joined again over the groups of the query, with `separator` between them, in the order of `orderBy`:
   * `employees().firstName().join('*').join('-')` joins the names of each firm's employees with `*`, then the firms' with `-`.
   */
  join(separator: string = '', orderBy: SortOperation[] = []): StringAggregateOperation {
    return new StringAggregateOperation(this, AggregateOperator.STRING_AGG, 'Join Expression', undefined, separator, orderBy);
  }
}
/** An aggregate that gives a boolean: `all` or `any` of a condition. */
export class BooleanAggregateOperation extends AggregateOperation {}
/** An aggregate that gives a date. */
export class DateAggregateOperation extends AggregateOperation {
  aggregateKind(): AggregateConstructor<DateAggregateOperation> { return DateAggregateOperation; }
  fromText(text: string): unknown { return parseDate(text); }
}
/** An aggregate that gives a timestamp. */
export class DateTimeAggregateOperation extends AggregateOperation {
  aggregateKind(): AggregateConstructor<DateTimeAggregateOperation> { return DateTimeAggregateOperation; }
  fromText(text: string): unknown { return parseDateTime(text); }
}

export enum WindowFunction {
  ROW_NUMBER = 'ROW_NUMBER',
  RANK = 'RANK',
  DENSE_RANK = 'DENSE_RANK',
  NTILE = 'NTILE',
  LAG = 'LAG',
  LEAD = 'LEAD',
  FIRST_VALUE = 'FIRST_VALUE',
  LAST_VALUE = 'LAST_VALUE',
  CUME_DIST = 'CUME_DIST',
  PERCENT_RANK = 'PERCENT_RANK',
}

export class WindowFunctionOperation extends UnaryOperation implements Sortable {
  /** Sort by this expression, smallest first. */
  ascending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.ASC, nullsFirst(SortDirection.ASC, options?.nulls)); }

  /** Sort by this expression, largest first. */
  descending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.DESC, nullsFirst(SortDirection.DESC, options?.nulls)); }

  constructor(
    element: RelationalOperationElement | null,
    readonly func: WindowFunction,
    readonly displayName?: string,
    readonly secondArg?: number,
    readonly extraArgs: (string | number | boolean | Date)[] = [],
    readonly window?: WindowSpecification,
  ) { super(element as RelationalOperationElement); }

  over(partitionBy?: RelationalOperationElement[], orderBy?: SortOperation[]): WindowFunctionOperation {
    return new WindowFunctionOperation(this.element, this.func, this.displayName, this.secondArg,
      [...this.extraArgs], new WindowSpecification(partitionBy ?? [], orderBy ?? this.window?.orderBy ?? []));
  }
}

/** The vector that a vector column is compared with: finite numbers, in order. It is made from any array of numbers. */
export class VectorValue {
  readonly values: readonly number[];

  constructor(values: Iterable<number>) {
    const numbers = [...values].map(Number);
    if (numbers.length === 0) throw new Error('A vector must have at least one number');
    if (!numbers.every(Number.isFinite)) throw new Error('The numbers of a vector must be finite, not NaN or infinity');
    this.values = numbers;
  }

  get length(): number { return this.values.length; }
}

/** The functions that compare a vector column with a vector: the nearest rows have the smallest distance, or the largest inner product. */
export const VECTOR_METRICS: ReadonlySet<ScalarFunction> = new Set([ScalarFunction.COSINE_DISTANCE, ScalarFunction.L2_DISTANCE, ScalarFunction.INNER_PRODUCT]);

export class ScalarFunctionOperation extends UnaryOperation implements Sortable {
  /** Sort by this expression, smallest first. */
  ascending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.ASC, nullsFirst(SortDirection.ASC, options?.nulls)); }

  /** Sort by this expression, largest first. */
  descending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.DESC, nullsFirst(SortDirection.DESC, options?.nulls)); }

  constructor(
    element: RelationalOperationElement,
    readonly func: ScalarFunction,
    readonly displayName?: string,
    readonly secondArg?: number,
    readonly extraArgs: (string | number | boolean | VectorValue)[] = [],
    /** The type the result is cast to, where the database's function gives another: an integer power is a `BIGINT`. */
    readonly cast?: string,
  ) { super(element); }

  /** This expression as an operand of a comparison. */
  comparisonOperand(): RelationalOperationElement { return this; }
}

export class DateExtractOperation extends UnaryOperation implements Sortable {
  /** Sort by this expression, smallest first. */
  ascending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.ASC, nullsFirst(SortDirection.ASC, options?.nulls)); }

  /** Sort by this expression, largest first. */
  descending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.DESC, nullsFirst(SortDirection.DESC, options?.nulls)); }

  constructor(
    element: RelationalOperationElement,
    readonly part: DatePart,
    readonly displayName?: string,
  ) { super(element); }

  comparisonOperand(): RelationalOperationElement { return this; }
}

/** The first day of the week, month, quarter or year that the date falls in, as a date. */
export class DateTruncOperation extends UnaryOperation implements Sortable {
  constructor(
    element: RelationalOperationElement,
    readonly part: DatePart,
    readonly displayName?: string,
  ) { super(element); }

  /** Text compared with the first day of a period is read as a date. */
  fromText(text: string): unknown { return parseDate(text); }

  /** Sort by this expression, earliest first. */
  ascending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.ASC, nullsFirst(SortDirection.ASC, options?.nulls)); }

  /** Sort by this expression, latest first. */
  descending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.DESC, nullsFirst(SortDirection.DESC, options?.nulls)); }

  comparisonOperand(): RelationalOperationElement { return this; }
}

/** The date of a day of the week on or before a date (`inclusive`: the date itself if it is that day), or strictly before it. */
export class RecentDayOfWeekOperation extends DateTruncOperation {
  constructor(element: RelationalOperationElement, readonly day: DayOfWeek, readonly inclusive: boolean, displayName?: string) {
    super(element, DatePart.DAY, displayName);
  }
}

export class DateArithmeticOperation extends UnaryOperation implements Sortable {
  /** Sort by this expression, smallest first. */
  ascending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.ASC, nullsFirst(SortDirection.ASC, options?.nulls)); }

  /** Sort by this expression, largest first. */
  descending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.DESC, nullsFirst(SortDirection.DESC, options?.nulls)); }

  constructor(
    element: RelationalOperationElement,
    readonly n: number,
    readonly unit: DatePart,
    readonly isAdd: boolean = true,
    readonly displayName?: string,
    /** Whether it was moved from a datetime, so text compared with it is read as a datetime and not as a date. */
    readonly holdsTime: boolean = false,
  ) { super(element); }

  fromText(text: string): unknown { return this.holdsTime ? parseDateTime(text) : parseDate(text); }

  comparisonOperand(): RelationalOperationElement { return this; }
}

export class DateDiffOperation extends UnaryOperation implements Sortable {
  /** Sort by this expression, smallest first. */
  ascending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.ASC, nullsFirst(SortDirection.ASC, options?.nulls)); }

  /** Sort by this expression, largest first. */
  descending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.DESC, nullsFirst(SortDirection.DESC, options?.nulls)); }

  constructor(
    element: RelationalOperationElement,
    /** What the element is measured against: a date or timestamp, or a column or expression. */
    readonly other: Date | RelationalOperationElement,
    readonly unit: DatePart,
    readonly displayName?: string,
  ) { super(element); }

  comparisonOperand(): RelationalOperationElement { return this; }
}

export class Column extends RelationalOperationElement {
  /**
   * The relation the column belongs to, as in Legend. A Table gives the columns it is made of their owner, so a column
   * that is only in a table's list needs none.
   */
  owner?: Relation;
  /** Whether the column may hold NULL. As in Legend, a primary key is never null. */
  readonly nullable: boolean;

  constructor(
    readonly name: string,
    readonly type: string,
    owner?: Relation,
    readonly primaryKey: boolean = false,
    nullable: boolean = true,
    /** What the column is documented as: the COMMENT of a view's column (Python's `description`). */
    readonly description?: string,
  ) {
    super();
    if (typeof owner === 'string') {
      throw new TypeError(`A column is owned by a Relation, not by the name '${String(owner)}': give the table`);
    }
    this.owner = owner;
    this.nullable = nullable && !primaryKey;
  }

  /** The relation the column belongs to. Throws when it has none: it is not a column of any relation. */
  get ownerRelation(): Relation {
    if (this.owner === undefined) {
      throw new Error(`Column '${this.name}' has no owner: it is not a column of any relation, so there is nothing to read it from`);
    }
    return this.owner;
  }

  /** What the owner is called where it is read: a table's qualified name. */
  get ownerName(): string {
    const owner = this.ownerRelation;
    if (!(owner instanceof NamedRelation)) {
      throw new TypeError(`Column '${this.name}' belongs to ${owner.constructor.name}, which has no name to read it by`);
    }
    return owner.qualifiedName;
  }
}

export class ForeignKey {
  constructor(readonly column: Column, readonly references: Column) {}
}

export abstract class DataStore {
  readonly schemas: Schema[] = [];

  constructor(readonly name: string) {}

  abstract namespace(schemaName: string): string;
}

export class Database extends DataStore {
  constructor(name: string, readonly location?: string) { super(name); }

  namespace(schemaName: string): string { return schemaName; }
}

export class DataCatalog extends DataStore {
  namespace(schemaName: string): string { return `${this.name}.${schemaName}`; }
}

/**
 * The names of the columns that milestone the rows of a table or a query, as the mapping gives them. `kind()` says which of the supported
 * milestonings they are; the columns themselves are `MilestoningColumns`.
 */
export class MilestoningScheme {
  constructor(
    readonly name: string,
    readonly processingStart?: string,
    readonly processingEnd?: string,
    readonly businessDate?: string,
    readonly businessDateFrom?: string,
    readonly businessDateTo?: string,
    /** What the end of a row that has not ended holds on each axis: a datetime or a date, or nothing for NULL. */
    readonly processingInfiniteDatetime?: string,
    /** A single datetime column that holds the processing time a row was taken at (a processing snapshot). */
    readonly processingDatetime?: string,
    readonly businessInfiniteDatetime?: string,
  ) {}

  /**
   * Which of the supported milestonings the columns of this scheme are: `processing_only`, `business_date`, `business_date_processing`,
   * `bitemporal`, `business_date_range` or `processing_snapshot`. Any other set of columns is refused: a range has both its ends, a business
   * date is not beside a business range, and a processing snapshot is not beside any other column.
   */
  kind(): string {
    const hasProcessing = this.processingStart !== undefined;
    const hasRange = this.businessDateFrom !== undefined;
    const hasDate = this.businessDate !== undefined;
    if (hasProcessing !== (this.processingEnd !== undefined)) {
      throw new Error(`milestoning scheme '${this.name}': a processing range has both processing_start and processing_end`);
    }
    if (hasRange !== (this.businessDateTo !== undefined)) {
      throw new Error(`milestoning scheme '${this.name}': a business range has both business_date_from and business_date_to`);
    }
    if (hasDate && hasRange) {
      throw new Error(`milestoning scheme '${this.name}': a business date (business_date) or a business range (business_date_from and business_date_to), not both`);
    }
    if (this.processingDatetime !== undefined) {
      const others = ([
        ['processing_start', this.processingStart], ['processing_end', this.processingEnd], ['business_date', this.businessDate],
        ['business_date_from', this.businessDateFrom], ['business_date_to', this.businessDateTo],
      ] as const).filter(([, value]) => value !== undefined).map(([name]) => name);
      if (others.length > 0) {
        throw new Error(`milestoning scheme '${this.name}' has a processing_datetime, a processing snapshot, which cannot be combined with ${others.join(', ')}`);
      }
      return 'processing_snapshot';
    }
    if (hasProcessing) return hasRange ? 'bitemporal' : hasDate ? 'business_date_processing' : 'processing_only';
    if (hasRange) return 'business_date_range';
    if (hasDate) return 'business_date';
    throw new Error(`milestoning scheme '${this.name}' has no columns: it is one of processing_only, business_date, business_date_processing, bitemporal, business_date_range or processing_snapshot`);
  }
}

export class Schema {
  readonly tables: Table[] = [];

  constructor(readonly name: string, readonly datastore?: DataStore) {
    datastore?.schemas.push(this);
  }
}

/**
 * Something rows are read from, as in Legend: it has columns. A table and a query are relations. As in Legend a column
 * is a RelationalOperationElement: a table's are its Columns, a query's are the expressions it shows.
 */
export abstract class Relation {
  abstract get columns(): readonly RelationalOperationElement[];
}

/** A relation that has a name: a table. */
export abstract class NamedRelation extends Relation {
  constructor(readonly name: string) { super(); }

  /** What the relation is called where it is read: a table's name with its schema's. */
  get qualifiedName(): string { return this.name; }
}

export class Table extends NamedRelation {
  private readonly _columnsByName: Map<string, Column> = new Map();
  readonly foreignKeys: ForeignKey[] = [];

  constructor(name: string, columns: Column[], readonly schema?: Schema) {
    super(name);
    for (const col of columns) {
      if (this._columnsByName.has(col.name)) {
        throw new Error(`Duplicate column name '${col.name}' in table '${name}'`);
      }
      this._columnsByName.set(col.name, col);
      col.owner = this;
    }
    schema?.tables.push(this);
  }

  get columns(): Column[] {
    return Array.from(this._columnsByName.values());
  }

  override get qualifiedName(): string {
    if (!this.schema) return this.name;
    if (!this.schema.datastore) return `${this.schema.name}.${this.name}`;
    return `${this.schema.datastore.namespace(this.schema.name)}.${this.name}`;
  }
}

/**
 * A relation under a name where it is used, as in Legend and as ANSI SQL's `<table reference>` with its
 * `<correlation name>`: `(query) AS t1`. It has the columns of the relation it names; what reads those columns says
 * which alias they belong to by its name. A table is already named, so this is for a relation that is not: a query.
 */
export class TableAlias extends NamedRelation {
  /** For a query that classes are mapped to: the SQL it was read from, and the relations of the data store it reads. */
  sql?: string;
  reads: NamedRelation[] = [];
  /** For a query a class is mapped to with a milestoning scheme: the scheme that is named, and the columns the query gives that milestone it, which the alias owns. */
  milestoningScheme?: MilestoningScheme;
  milestoningColumns?: MilestoningColumns;
  private _columns: readonly RelationalOperationElement[];

  /**
   * An alias of a table has columns of its own, with the same names and types and the alias as their owner: that is what tells
   * `employee.manager_id` from `manager.id` when one table is on both sides of a join. An alias of a query has the query's
   * columns, which are expressions and have no owner to change. `own` are the columns of an alias of a query a class is mapped to:
   * typed columns the alias owns, which a finder's attributes read.
   */
  constructor(readonly relation: Relation, name: string, own?: Column[]) {
    super(name);
    if (own !== undefined) {
      this._columns = own;
      for (const column of own) column.owner = this;
    } else {
      this._columns = relation instanceof Table
        ? relation.columns.map(c => new Column(c.name, c.type, this, c.primaryKey, c.nullable, c.description))
        : relation.columns;
    }
  }

  get columns(): readonly RelationalOperationElement[] { return this._columns; }

  /**
   * The alias's own column of that name. A table in a finder lists only the columns the finder reads, so one that the alias has
   * not got yet is made, owned by the alias.
   */
  column(name: string, type: string): Column {
    for (const column of this._columns) if (column instanceof Column && column.name === name) return column;
    const made = new Column(name, type, this);
    this._columns = [...this._columns, made];
    return made;
  }
}

/**
 * The relation as a query that a class is mapped to, or nothing if it is not one: a table, or an alias of one, is not. A query is an alias of a
 * query expression: a SELECT, or the UNION ALL of the SELECTs of the sets of a class.
 */
export function queryOf(relation: Relation | undefined): TableAlias | undefined {
  return relation instanceof TableAlias && relation.relation instanceof QueryExpression ? relation : undefined;
}

/** The tables a query that a class is mapped to reads, through the queries it reads; none for a table. */
export function tablesReadBy(relation: Relation | undefined): Table[] {
  const alias = queryOf(relation);
  if (alias === undefined) return [];
  const found: Table[] = [];
  for (const read of alias.reads) {
    for (const table of read instanceof Table ? [read] : tablesReadBy(read)) if (!found.includes(table)) found.push(table);
  }
  return found;
}

/** The schema of a table, and of a query the schema of the first table it reads: where its data store is. */
export function schemaOf(relation: Relation | undefined): Schema | undefined {
  if (relation instanceof Table) return relation.schema;
  return tablesReadBy(relation).find(t => t.schema !== undefined)?.schema;
}

/**
 * The names of the data stores a relation reads, in the order they are first met: a table's schema's, and for a query a class is mapped to the stores of
 * the tables it reads. A table that is in no schema of a data store (one made by hand) names none.
 */
export function storesOf(relation: Relation | undefined): string[] {
  const found: string[] = [];
  const tables = relation instanceof Table ? [relation] : relation instanceof TableAlias && relation.relation instanceof Table ? [relation.relation] : tablesReadBy(relation);
  for (const table of tables) {
    const name = table.schema?.datastore?.name;
    if (name !== undefined && !found.includes(name)) found.push(name);
  }
  return found;
}

/** ANSI SQL's join types: `inner`, and the outer joins `left`, `right` and `full`, which keep the rows that find no match. */
export enum JoinKind {
  INNER = 'inner',
  LEFT = 'left',
  RIGHT = 'right',
  FULL = 'full',
}

/** Whether two relations are the same one: the same object, or tables or aliases that go by the same name. */
export function sameRelation(a: Relation | undefined, b: Relation | undefined): boolean {
  if (a === b) return true;
  return a instanceof NamedRelation && b instanceof NamedRelation && a.qualifiedName === b.qualifiedName;
}

/**
 * `relation` under `name`, for the far side of a join of it to itself. A query has columns of its own there, so the two sides can be
 * told apart, and is read as the query it is, not as an alias of an alias.
 */
function aliasOfItself(relation: Table | TableAlias, name: string): TableAlias {
  const query = queryOf(relation);
  if (query === undefined) return new TableAlias(relation, name);
  if (query.milestoningColumns !== undefined) {
    throw new Error(`${query.name} is milestoned and joined to itself: a milestoned query cannot be associated with itself yet`);
  }
  const own = query.columns.filter((c): c is Column => c instanceof Column).map(c => new Column(c.name, c.type, undefined, c.primaryKey, c.nullable, c.description));
  const alias = new TableAlias(query.relation, name, own);
  alias.sql = query.sql;
  alias.reads = query.reads;
  return alias;
}

/**
 * A relation joined on a condition, as Legend's `Join` and ANSI SQL's `<join type> JOIN <table reference> ON <search condition>`:
 * its `target`, the kind of join and the condition `operation`.
 *
 * Every column in the condition is owned by a relation, and that says which side of the join it is on: a column of the `target`
 * belongs to the target and any other to what is joined from. When one table is both, the target is a `TableAlias` of it
 * (`new TableAlias(employee, 'manager')`) and the condition uses that alias's columns.
 */
export class JoinOperation {
  filter?: RelationalOperationElement;
  /** Property-equality filters on the join target (property id -> value), set by a related finder given a filter. */
  filterKwargs: Record<string, unknown> = {};
  /** Maps property ids to [column, type, owner] for `filterKwargs`. */
  filterColumnMap: Record<string, [string, string, Relation]> = {};

  constructor(
    readonly name: string,
    readonly target: Relation,
    readonly operation: RelationalOperationElement,
    readonly kind: JoinKind,
    filter?: RelationalOperationElement,
  ) {
    this.filter = filter;
    // reading it throws for a column that belongs to no relation, which can't say which side it is on
    // eslint-disable-next-line @typescript-eslint/no-unused-expressions
    for (const column of this.columns()) column.ownerRelation;
  }

  /**
   * `table` joined where its `target` column equals the `source` column of what is joined from. When that is the same table, the
   * target is an alias of it named `name`, so the two sides can be told apart.
   */
  static onKeys(name: string, table: Table | TableAlias, source: Column, target: Column, kind: JoinKind): JoinOperation {
    if (sameRelation(source.ownerRelation, table)) {
      const alias = aliasOfItself(table, name || table.name + '_joined');
      return new JoinOperation(name, alias, new ComparisonOperation(source, ComparisonOperator.EQUAL, alias.column(target.name, target.type)), kind);
    }
    return new JoinOperation(name, table, new ComparisonOperation(source, ComparisonOperator.EQUAL, target), kind);
  }

  /** The table that is joined: the target, or what the target is an alias of; a query that is joined is itself. */
  get table(): Table | TableAlias {
    const target = this.target instanceof TableAlias && this.target.relation instanceof Table ? this.target.relation : this.target;
    if (!(target instanceof Table || target instanceof TableAlias)) // eslint-disable-next-line @typescript-eslint/no-base-to-string -- the target is never a Table or TableAlias here, and its text is for the message
    throw new Error(`Not a table: ${String(target)}`);
    return target;
  }

  /** The columns the condition reads. */
  columns(): Column[] {
    const found: Column[] = [];
    const walk = (op: unknown): void => {
      if (op instanceof Column) found.push(op);
      else if (op instanceof BinaryOperation) { walk(op.left); walk(op.right); }
      else if (op instanceof UnaryOperation || op instanceof Alias) walk(op.element);
    };
    walk(this.operation);
    return found;
  }

  /** Whether the column is on the joined side. */
  isTarget(column: Column): boolean {
    return sameRelation(column.ownerRelation, this.target);
  }

  /**
   * The (source, target) columns of a join that is one column equal to another: what a step that only asks if a row exists reads.
   * Any other condition has no such pair.
   */
  keys(): [Column, Column] {
    const op = this.operation;
    if (op instanceof ComparisonOperation && op.operator === ComparisonOperator.EQUAL
      && op.left instanceof Column && op.right instanceof Column && this.isTarget(op.left) !== this.isTarget(op.right)) {
      return this.isTarget(op.left) ? [op.right, op.left] : [op.left, op.right];
    }
    throw new Error(`Join '${this.name}' is not one column equal to another: it has no key to read`);
  }
}

const identities = new WeakMap<object, number>();
let identityCount = 0;
/** A number for an object that is only equal to itself. */
function identityOf(value: object): number {
  const known = identities.get(value);
  if (known !== undefined) return known;
  identities.set(value, ++identityCount);
  return identityCount;
}

/** A relation as a step says it: by its name, as `sameRelation` says tables and aliases are the same, and any other relation only by itself. */
export function relationKey(relation: unknown): unknown {
  return relation instanceof NamedRelation ? ['named', relation.qualifiedName] : ['other', identityOf(relation as object)];
}

/**
 * The step that a condition of `own` reads a column through: `own` itself, a step below it by the steps from it down (its own key would be the key of
 * `own` again), or any other step by its key.
 */
function stepInCondition(step: JoinTreeNodeOperation | undefined, own: JoinTreeNodeOperation | undefined): unknown {
  if (step === undefined) return null;
  if (step === own) return 'own';
  if (own !== undefined) {
    const path: unknown[] = [];
    for (const above of step.ancestors(true)) {
      if (above === own) return ['below', path.reverse()];
      path.push(above.localKey());
    }
  }
  return step.key();
}

/**
 * What a condition says, apart from the objects that say it, so that two conditions that say the same have the same key: the same operations over the
 * same columns of the same relations and the same values. A column read through `own`, the step the condition is of, is "own" whichever copy of the step
 * it was written on; a column read through another step is read through that step, by its key.
 */
export function structureKey(value: unknown, own?: JoinTreeNodeOperation, depth = 0): unknown {
  if (value instanceof ColumnWithJoin) {
    return ['column', value.column.name, relationKey(value.column.ownerRelation), stepInCondition(value.parent, own), structureKey(value.embedded, own, depth + 1)];
  }
  if (value instanceof Column) return ['column', value.name, value.type, relationKey(value.ownerRelation)];
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return ['date', value.getTime()];
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return [typeof value, String(value)];
  if (value instanceof DateOnly || value instanceof Decimal) return [value.constructor.name, String(value)];
  if (Array.isArray(value)) return value.map(each => structureKey(each, own, depth + 1));
  if (value instanceof RelationalOperationElement && depth < 16) {
    return [value.constructor.name, Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, each]) => [name, structureKey(each, own, depth + 1)])];
  }
  return typeof value === 'object' ? ['only itself', identityOf(value)] : null;   // a relation, a query, anything deeper: only itself is equal to itself
}

export class JoinTreeNodeOperation {
  constructor(
    readonly join: JoinOperation,
    readonly parent?: JoinTreeNodeOperation,
    /**
     * True when the property this step follows is to-many, so a value read through it repeats the row. As in
     * Pure, that is the multiplicity of the property, not something the join itself says.
     */
    readonly many: boolean = false,
    /** True when the property this step follows can be missing (its lower bound is 0). */
    readonly optional: boolean = false,
    /**
     * The dates this step was given for the milestoned table it reaches, if any. They are the ones it uses, and the
     * ones every step below it uses unless it is given its own; a step with none uses those of the step above it,
     * and at the top the query's.
     */
    readonly businessDate: Date | null = null,
    readonly processingDatetime: Date | null = null,
  ) {}

  /**
   * What this step is, apart from the objects that make it: the step above and what `localKey` says of this one. Steps with the same key are one step,
   * as two uses of a property in Legend are one join when the joins have the same name. It is worked out when asked, because a filter is set on the
   * join of a step after the step is made. `StepMap` and `StepSet` hold steps by it, as JavaScript has no equality of its own to give a class.
   */
  key(): string {
    return JSON.stringify([this.parent === undefined ? null : this.parent.key(), this.localKey()]);
  }

  /**
   * What this step is apart from the step above it: the join it makes (its name, kind, relation, condition and filter), the values it was given to
   * filter by, whether it is to-many or optional, and its dates.
   */
  localKey(): unknown {
    const join = this.join;
    const values = Object.entries(join.filterKwargs).sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, value]) => [name, structureKey(value)]);
    return [join.name, join.kind, relationKey(join.target), structureKey(join.operation), structureKey(join.filter, this), values, this.many, this.optional,
      this.businessDate?.getTime() ?? null, this.processingDatetime?.getTime() ?? null];
  }

  /** Whether `other` is this step or one with the same key. */
  equals(other: JoinTreeNodeOperation | undefined): boolean {
    return this === other || (other !== undefined && this.key() === other.key());
  }

  /** The steps this one is reached through, nearest first and ending at the step read from the root: this step first when `includeSelf`. */
  *ancestors(includeSelf = false): Generator<JoinTreeNodeOperation> {
    let step: JoinTreeNodeOperation | undefined = includeSelf ? this : this.parent;
    while (step !== undefined) {
      yield step;
      step = step.parent;
    }
  }
}

/**
 * A `Map` of what is kept for each step, by the step's key: steps that say the same are one entry, as Python's `JoinTreeNodeOperation` is equal and hashes
 * by its key. A key that is held is the first step of those that say the same.
 */
export class StepMap<V> extends Map<JoinTreeNodeOperation, V> {
  private _known?: Map<string, JoinTreeNodeOperation>;

  private _canonical(step: JoinTreeNodeOperation, add: boolean): JoinTreeNodeOperation | undefined {
    const known = (this._known ??= new Map<string, JoinTreeNodeOperation>());
    const key = step.key();
    const found = known.get(key);
    if (found === undefined && add) known.set(key, step);
    return found ?? (add ? step : undefined);
  }

  override get(step: JoinTreeNodeOperation): V | undefined {
    const canonical = this._canonical(step, false);
    return canonical === undefined ? undefined : super.get(canonical);
  }

  override has(step: JoinTreeNodeOperation): boolean {
    const canonical = this._canonical(step, false);
    return canonical !== undefined && super.has(canonical);
  }

  override set(step: JoinTreeNodeOperation, value: V): this {
    return super.set(this._canonical(step, true)!, value);
  }

  override delete(step: JoinTreeNodeOperation): boolean {
    const canonical = this._canonical(step, false);
    if (canonical === undefined) return false;
    this._known!.delete(canonical.key());
    return super.delete(canonical);
  }

  override clear(): void {
    this._known?.clear();
    super.clear();
  }
}

/** A `Set` of steps by their key: steps that say the same are one. */
export class StepSet extends Set<JoinTreeNodeOperation> {
  private _known?: Map<string, JoinTreeNodeOperation>;

  private _canonical(step: JoinTreeNodeOperation, add: boolean): JoinTreeNodeOperation | undefined {
    const known = (this._known ??= new Map<string, JoinTreeNodeOperation>());
    const key = step.key();
    const found = known.get(key);
    if (found === undefined && add) known.set(key, step);
    return found ?? (add ? step : undefined);
  }

  override has(step: JoinTreeNodeOperation): boolean {
    const canonical = this._canonical(step, false);
    return canonical !== undefined && super.has(canonical);
  }

  override add(step: JoinTreeNodeOperation): this {
    return super.add(this._canonical(step, true)!);
  }

  override delete(step: JoinTreeNodeOperation): boolean {
    const canonical = this._canonical(step, false);
    if (canonical === undefined) return false;
    this._known!.delete(canonical.key());
    return super.delete(canonical);
  }

  override clear(): void {
    this._known?.clear();
    super.clear();
  }
}

export class ColumnWithJoin extends RelationalOperationElement {
  /**
   * `embedded` is an alternate reference to a flat (denormalized) column on the owning table that
   * holds the same value without the join; the SQL generator uses it when the join can be elided.
   */
  constructor(
    readonly column: Column,
    readonly parent?: JoinTreeNodeOperation,
    readonly embedded?: ColumnWithJoin,
    private readonly _optional: boolean = false,
  ) { super(); }

  /** Whether the value can be missing: its property is optional, or a navigation on the way to it is. */
  get optional(): boolean {
    for (let node = this.parent; node !== undefined; node = node.parent) {
      if (node.optional) return true;
    }
    return this._optional;
  }
}

/** Where a missing value goes in a sort: `'first'` or `'last'`. */
export type NullsPlacement = 'first' | 'last';

/** What a sort can be told besides its direction. */
export interface SortOptions {
  /** Where a missing value goes. By default it is the smallest value: first when sorting ascending and last when sorting descending. */
  nulls?: NullsPlacement;
}

/**
 * Whether a missing value comes first. By default a missing value is the smallest value, as in Legend's databases: first when sorting
 * ascending and last when sorting descending. `nulls` is `'first'` or `'last'` to say otherwise.
 */
export function nullsFirst(direction: SortDirection, nulls?: NullsPlacement): boolean {
  if (nulls === undefined) return direction === SortDirection.ASC;
  if (nulls !== 'first' && nulls !== 'last') throw new Error(`nulls is 'first' or 'last', not '${String(nulls)}'`);
  return nulls === 'first';
}

export class SortOperation {
  readonly nullsFirst: boolean;

  constructor(
    /** What the rows are ordered by: a column, or an expression such as an aggregate. */
    readonly column: RelationalOperationElement,
    readonly direction: SortDirection,
    /** Whether a missing value comes first; by default as a missing value is the smallest value. */
    nullsFirst?: boolean,
  ) {
    this.nullsFirst = nullsFirst ?? direction === SortDirection.ASC;
  }
}

export class CountAllOperation extends RelationalOperationElement implements Aliasable, Sortable {
  /** Name this column in the result. */
  alias(name: string, description?: string): Alias { return new Alias(this, name, description); }

  /** Sort by this expression, smallest first. */
  ascending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.ASC, nullsFirst(SortDirection.ASC, options?.nulls)); }

  /** Sort by this expression, largest first. */
  descending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.DESC, nullsFirst(SortDirection.DESC, options?.nulls)); }

  constructor(readonly table: string) { super(); }

  comparisonOperand(): RelationalOperationElement { return this; }
}

/**
 * A column of the result under another name, wrapping the column it names. Only things that can be a
 * column of the result have `alias()` (an `Attribute`, an aggregate, a function, a constant, ...), so a
 * filter cannot be aliased; aliasing an alias replaces its name.
 */
export class Alias extends RelationalOperationElement implements Aliasable, Sortable {
  /** `description` says what the column holds: it is the COMMENT of the column in a view that has comments. */
  constructor(readonly element: RelationalOperationElement, readonly name: string, readonly description?: string) { super(); }

  /** The same column under another name, which keeps its description unless it is given another. */
  alias(name: string, description?: string): Alias { return new Alias(this.element, name, description ?? this.description); }

  /** Sorts by the column the alias names: by that name, as the SQL says it. */
  ascending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.ASC, nullsFirst(SortDirection.ASC, options?.nulls)); }

  /** Sorts by the column the alias names. */
  descending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.DESC, nullsFirst(SortDirection.DESC, options?.nulls)); }
}

/** `CASE WHEN condition THEN then ELSE fallback END`; without a `fallback` the value is NULL. */
export class CaseOperation extends Operation {
  constructor(
    readonly condition: RelationalOperationElement,
    readonly then: RelationalOperationElement,
    readonly fallback?: RelationalOperationElement,
    readonly displayName?: string,
  ) { super(); }
}

/** Returned by `RelatedFinder.exists()`. A backend translates it to a join-presence check. */
export class ExistsOperation extends RelationalOperationElement implements Aliasable {
  /** Name this column in the result. */
  alias(name: string, description?: string): Alias { return new Alias(this, name, description); }

  constructor(readonly node: JoinTreeNodeOperation) { super(); }

  and(other: RelationalOperationElement): LogicalOperation {
    return new LogicalOperation(this, LogicalOperator.AND, other);
  }

  or(other: RelationalOperationElement): LogicalOperation {
    return new LogicalOperation(this, LogicalOperator.OR, other);
  }

  /** The step reaches no row: `notExists()`. */
  not(): NotExistsOperation { return new NotExistsOperation(this.node); }
}

/** Returned by `RelatedFinder.notExists()`. A backend translates it to a join-absence check. */
export class NotExistsOperation extends RelationalOperationElement implements Aliasable {
  /** Name this column in the result. */
  alias(name: string, description?: string): Alias { return new Alias(this, name, description); }

  constructor(readonly node: JoinTreeNodeOperation) { super(); }

  and(other: RelationalOperationElement): LogicalOperation {
    return new LogicalOperation(this, LogicalOperator.AND, other);
  }

  or(other: RelationalOperationElement): LogicalOperation {
    return new LogicalOperation(this, LogicalOperator.OR, other);
  }

  /** The step reaches a row: `exists()`. */
  not(): ExistsOperation { return new ExistsOperation(this.node); }
}

/**
 * There is a row of `relation` for which `condition` holds: ANSI SQL's `EXISTS (SELECT 1 FROM <relation> WHERE <condition>)`. The
 * condition reads the columns of the relation and of the row it is asked of (a correlated subquery). It is a condition like any
 * other, so it is combined with `and` / `or` and negated with `not()`, as Legend's `exists` is in a `filter`. (An `ExistsOperation`
 * asks if a property of the class has a value.)
 */
export class RelationExistsOperation extends Operation {
  constructor(readonly relation: Relation, readonly condition: RelationalOperationElement) { super(); }
}

/**
 * What ANSI SQL calls a `<query expression>`: a query that returns rows and can be used where a table is. It is a
 * relation, as Legend's select is: its columns are what it shows. It has no name of its own: a table alias gives it
 * one where it is used. It has no ORDER BY or row limit: a table is a set of rows with no order.
 */
export abstract class QueryExpression extends Relation {}

/**
 * A single SELECT over a root table, as ANSI SQL's `<query specification>`: what to show, which rows qualify, how
 * they are grouped, which groups qualify (HAVING) and whether duplicates are removed (DISTINCT). It has no ORDER BY
 * or row limit; an `OrderedQuerySpecification`, which is run rather than stored, sets them.
 *
 * It is also an expression: a SELECT of one column, in brackets, is a value (a scalar subquery), as in `(SELECT SUM(x) FROM ...) > 4`.
 * A `UnionOperation` is not: a scalar subquery is a single SELECT.
 */
export class QuerySpecification extends QueryExpression implements RelationalOperationElement {
  constructor(
    /** What the query shows. */
    readonly columns: readonly RelationalOperationElement[],
    readonly filter: RelationalOperationElement,
    readonly groupBy: RelationalOperationElement[] = [],
    readonly table?: Relation,
    /**
     * Extra ON conditions for this query's joins (milestoning and property filters), keyed by join node.
     * Held here rather than on the shared JoinOperation, so queries that use the same node can't affect each other.
     */
    readonly joinFilters: ReadonlyMap<JoinTreeNodeOperation, Operation> = new Map(),
    /** Whether each distinct row is returned once (`SELECT DISTINCT`). */
    readonly distinct: boolean = false,
    /** Keeps the groups that satisfy it (`HAVING`). */
    readonly having?: Operation,
    /**
     * Steps the query only asks the existence of, each as the query that stands for its table: the query joins to
     * that instead of to the table, so a parent is not repeated for each row that matches.
     */
    readonly subSelects: ReadonlyMap<JoinTreeNodeOperation, QuerySpecification> = new Map(),
    /** Relations joined to the root on a condition, in the order they are written. */
    readonly joins: readonly JoinOperation[] = [],
  ) { super(); }

  /** The dates the rows are read as of, and what they add to `filter` (which is what was asked of the rows): written with it. */
  asOf?: AsOf;
}

/**
 * A query specification that is run: it adds the ordering, row limit and offset applied to its result. ANSI SQL calls
 * this a `<cursor specification>`: a `<query expression>` with an `<order by clause>`.
 */
export class OrderedQuerySpecification extends QuerySpecification {
  constructor(
    columns: readonly RelationalOperationElement[],
    filter: RelationalOperationElement,
    readonly orderBy: SortOperation[] = [],
    groupBy: RelationalOperationElement[] = [],
    /** How many rows are returned at most. */
    readonly limit?: number,
    table?: Relation,
    joinFilters: ReadonlyMap<JoinTreeNodeOperation, Operation> = new Map(),
    distinct: boolean = false,
    /** How many rows to skip before the first one returned. */
    readonly offset?: number,
    having?: Operation,
    subSelects: ReadonlyMap<JoinTreeNodeOperation, QuerySpecification> = new Map(),
    joins: readonly JoinOperation[] = [],
  ) { super(columns, filter, groupBy, table, joinFilters, distinct, having, subSelects, joins); }
}

/**
 * Two query expressions whose rows are put together: `left UNION right` (the distinct rows), or `UNION ALL` with `all`.
 * ANSI SQL's `<query expression body>` with a set operator, and Legend's `concatenate`. The two have the same number of
 * columns, and the result's columns are the left one's. Either side can be a union itself.
 *
 * As a query expression it has no ORDER BY or row limit; a query that reads from it, through a table alias, has.
 */
export class UnionOperation extends QueryExpression {
  constructor(readonly left: QueryExpression, readonly right: QueryExpression, readonly all: boolean = false) {
    super();
    if (left.columns.length !== right.columns.length) {
      throw new Error(`A union is of queries with the same columns: ${left.columns.length} and ${right.columns.length} columns`);
    }
  }

  /** The columns of the left side name the result's columns. */
  get columns(): readonly RelationalOperationElement[] { return this.left.columns; }
}

/** Whether `op` holds an aggregate, a window function or a count. */
export function containsAggregateOrWindow(op: unknown): boolean {
  if (op instanceof AggregateOperation || op instanceof WindowFunctionOperation || op instanceof CountAllOperation) return true;
  if (op instanceof BinaryOperation) return containsAggregateOrWindow(op.left) || containsAggregateOrWindow(op.right);
  if (op instanceof UnaryOperation || op instanceof Alias) return containsAggregateOrWindow(op.element);
  return false;
}

/** Whether `op` collapses rows: an aggregate or a count. Window functions keep every row, and so does an aggregate over a window (`max().over()`). */
export function containsAggregate(op: unknown): boolean {
  if (op instanceof AggregateOperation) return op.window === undefined;
  if (op instanceof CountAllOperation) return true;
  if (op instanceof BinaryOperation) return containsAggregate(op.left) || containsAggregate(op.right);
  if (op instanceof UnaryOperation || op instanceof Alias) return containsAggregate(op.element);
  return false;
}

export const MISSING_IN_LIST = 'A list of values to test against cannot contain a missing value, because a comparison with a missing value is never true: test for a missing value with a null check instead';
export const EMPTY_LIST = 'A list of values to test against must have at least one value';

/** The type of a value in words that do not depend on a programming language, for a message (Python's `type_name`). */
export function typeName(value: unknown): string {
  if (value === null || value === undefined) return 'nothing';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') return Number.isInteger(value) ? 'whole number' : 'decimal number';
  if (value instanceof Decimal) return 'decimal number';
  if (typeof value === 'string') return 'text';
  if (value instanceof DateOnly) return 'date';
  if (value instanceof Date) return 'date and time';
  if (value instanceof Interval) return 'duration';
  if (Array.isArray(value)) return 'list';
  return 'value of another type';
}

/**
 * What a value or an expression is, for a message and for a check that the two sides of a comparison are of one type: `number`, `text`,
 * `boolean`, `date or datetime` or `duration`, or undefined when it is not known (which matches any other). A column says what it is by a
 * `valueKind()` of its own.
 */
export function valueKind(value: unknown): string | undefined {
  const own = (value as { valueKind?: unknown } | null)?.valueKind;
  if (typeof own === 'function') return (own as () => string | undefined).call(value);
  if (typeof value === 'boolean' || value instanceof BooleanConstantOperation) return 'boolean';
  if (typeof value === 'number' || value instanceof Decimal || value instanceof NumericConstantOperation) return 'number';
  const numberKind = (value as { numberKind?: unknown } | null)?.numberKind;
  if (typeof numberKind === 'function') return numberKind.call(value) === 'unknown' ? undefined : 'number';
  if (typeof value === 'string' || value instanceof StringConstantOperation || value instanceof ConcatOperation) return 'text';
  if (value instanceof Date || value instanceof DateConstantOperation || value instanceof DateTimeConstantOperation) return 'date or datetime';
  if (value instanceof Interval || value instanceof IntervalConstantOperation) return 'duration';
  return undefined;
}

/** The two sides of a comparison are of one type. Text compared with a date is read as one first (`fromText`). */
export function checkComparable(mine: unknown, other: unknown): void {
  const a = valueKind(mine);
  const b = valueKind(other);
  if (a === undefined || b === undefined || a === b) return;
  throw new TypeError(`A comparison needs the same type on each side, but one side is ${a} and the other is ${b}`);
}

/**
 * Each value of a list tested against is of the type tested, as in Python: text in the list of a date or a datetime column has been read as one
 * (`fromText`) before this, so what is left of another type is refused.
 */
export function checkListKinds(mine: unknown, values: readonly unknown[]): void {
  const a = valueKind(mine);
  if (a === undefined) return;
  for (const value of values) {
    const b = valueKind(value);
    if (b === undefined || a === b) continue;
    throw new TypeError(`A list of values to test against must be of the type tested, but the value is ${a} and one in the list is ${b}`);
  }
}

/**
 * Names as Python writes a list of text (`['a', 'b']`), for the messages that hold Python's own: a spec compares an error's message to the
 * character, whatever the language it is raised in.
 */
export function pyList(names: Iterable<string>): string {
  return `[${[...names].map(name => `'${name}'`).join(', ')}]`;
}

/** Names for a message: `"a", "b"`. */
export function quoted(names: Iterable<string>): string {
  return [...names].map(name => `"${name}"`).join(', ');
}

/** A plain value as the constant it compares with. */
export function valueOperand(value: unknown): ConstantOperation {
  if (typeof value === 'boolean') return new BooleanConstantOperation(value);
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Number.isInteger(value) ? new IntegerConstantOperation(value) : new DoubleConstantOperation(value);
  }
  if (typeof value === 'string') return new StringConstantOperation(value);
  if (value instanceof Decimal) return new DecimalConstantOperation(value);
  if (value instanceof DateOnly) return new DateConstantOperation(value); // before Date: DateOnly is a Date
  if (value instanceof Date) return new DateTimeConstantOperation(value);
  if (value instanceof Interval) return new IntervalConstantOperation(value);
  throw new TypeError('A value to compare with must be a boolean, number, text, date, datetime or interval');
}

/** The thing to compare or calculate with: an expression as it is, an attribute as its column, a value as a constant. */
export function operandOf(other: unknown): RelationalOperationElement {
  if (other instanceof RelationalOperationElement) return other;
  if (typeof (other as { cwj?: unknown } | null)?.cwj === 'function') return (other as { cwj(): ColumnWithJoin }).cwj();
  return valueOperand(other);
}

/**
 * A date or timestamp as a value: a `Date`, or text such as `'2024-01-15'` that the database reads as one.
 */
export type DateValue = Date | string;

/**
 * An expression that holds a `T`, as the type system sees it. The `valueType` is only there for the types: an
 * expression that can be compared declares it by being `Equatable<T>`, and a comparison takes a `T` or another
 * expression of the same type, so `f.name().eq(f.price())` is a compile error.
 */
export interface Typed<T> {
  readonly valueType?: T;
}

/** What an expression of type `T` is compared with: a value, or an expression (or column) that holds one. */
export type Operand<T> = T | Typed<T>;

/**
 * Equality for an expression, as for a column: `f.name().toUpperCase().eq('ACME')`, `f.name().length().isIn([3, 5])`.
 * The other side is a value or another expression of the same type. Each gives a filter. Mixed into the expressions
 * that have it; an expression that can only be tested for equality (joined text) is only this.
 */
export abstract class Equatable<T> implements Typed<T> {
  declare readonly valueType?: T;

  abstract comparisonOperand(): RelationalOperationElement;

  /** @internal */
  _compared(operator: ComparisonOperator, other: unknown): ComparisonOperation {
    // a number is a whole number or a float in Python, and here it is a number: one compared with a floating-point aggregate is a float,
    // as `SUM(price) > 400.0` writes it, where an integer would be `> 400`
    if (typeof other === 'string') other = this.fromText(other);
    checkComparable(this, other);
    return new ComparisonOperation(this.comparisonOperand(), operator, operandOf(other));
  }

  /** Filter to rows where this expression equals `other`. */
  eq(other: Operand<T>): ComparisonOperation { return this._compared(ComparisonOperator.EQUAL, other); }
  /** Filter to rows where this expression does not equal `other`. */
  ne(other: Operand<T>): ComparisonOperation { return this._compared(ComparisonOperator.NOT_EQUAL, other); }

  /** A value written as text, as the value this expression holds: the text as it is, unless it reads it (a date or a datetime). */
  fromText(text: string): unknown { return text; }

  private _constants(readFrom: readonly unknown[]): ConstantOperation[] {
    const values = readFrom.map(v => (typeof v === 'string' ? this.fromText(v) : v));
    if (values.some(v => v === null || v === undefined)) throw new TypeError(MISSING_IN_LIST);
    if (values.length === 0) throw new Error(EMPTY_LIST);
    checkListKinds(this, values);
    return values.map(valueOperand);
  }

  /** Filter to rows where this expression equals any of `values`: `f.name().substring(0, 4).isIn(['beta', 'Hell'])`. */
  isIn(values: readonly T[]): InOperation { return new InOperation(this.comparisonOperand(), this._constants(values)); }
  /** Filter to rows where this expression equals none of `values`. */
  isNotIn(values: readonly T[]): NotInOperation { return new NotInOperation(this.comparisonOperand(), this._constants(values)); }
}

/**
 * Ordering for an expression of a type that has an order: `f.name().length().gt(10)`, `f.date().plus(1, 'day').lte(d)`.
 * Mixed into the expressions that have it, with `Equatable`.
 */
export abstract class Orderable<T> implements Typed<T> {
  declare readonly valueType?: T;

  abstract comparisonOperand(): RelationalOperationElement;
  abstract _compared(operator: ComparisonOperator, other: unknown): ComparisonOperation;

  /** Filter to rows where this expression is less than `other`. */
  lt(other: Operand<T>): ComparisonOperation { return this._compared(ComparisonOperator.LESS_THAN, other); }
  /** Filter to rows where this expression is at most `other`. */
  lte(other: Operand<T>): ComparisonOperation { return this._compared(ComparisonOperator.LESS_THAN_OR_EQUAL_TO, other); }
  /** Filter to rows where this expression is greater than `other`. */
  gt(other: Operand<T>): ComparisonOperation { return this._compared(ComparisonOperator.GREATER_THAN, other); }
  /** Filter to rows where this expression is at least `other`. */
  gte(other: Operand<T>): ComparisonOperation { return this._compared(ComparisonOperator.GREATER_THAN_OR_EQUAL_TO, other); }
}

/** Whether a standard deviation or variance is the sample one (`ddof` 1) or the population one (0). */
export function sample(ddof: number): boolean {
  if (ddof !== 0 && ddof !== 1) throw new RangeError(`The degrees of freedom adjustment (ddof) must be 0 for a population or 1 for a sample, but ${ddof} was given`);
  return ddof === 1;
}

/**
 * Pattern tests on an expression that holds text, as on a column: `f.name().toUpperCase().startsWith('AC')`,
 * `f.name().join(',').contains('John')`. Mixed into the expressions that have it.
 */
export abstract class StringPredicates {
  abstract comparisonOperand(): RelationalOperationElement;

  private _like(pattern: string): ComparisonOperation {
    return new ComparisonOperation(this.comparisonOperand(), ComparisonOperator.LIKE, new StringConstantOperation(pattern));
  }

  /**
   * Filter to rows where this text has a match for the regular expression `pattern` anywhere in it, as `RegExp.test`. As in Python the name says it is
   * a search: `matches` is a search in this library, pandas and DuckDB and a match of the whole text in Java and Pure, so it is not a name here.
   */
  regexSearch(pattern: string): ComparisonOperation {
    return new ComparisonOperation(this.comparisonOperand(), ComparisonOperator.REGEX_SEARCH, new StringConstantOperation(pattern));
  }
  /**
   * Filter to rows where the whole text matches the regular expression `pattern`, as Python's `re.fullmatch`: the pattern is held in a group between
   * the start and the end of the text, so that `Corp|Ltd` is read as one of the two and not as a start or an end.
   */
  regexFullmatch(pattern: string): ComparisonOperation {
    return new ComparisonOperation(this.comparisonOperand(), ComparisonOperator.REGEX_SEARCH, new StringConstantOperation(`^(${pattern})$`));
  }
  /** Filter to rows where this text contains `value`. */
  contains(value: string): ComparisonOperation { return this._like(`%${escapeLike(value)}%`); }
  /** Filter to rows where this text starts with `prefix`. */
  startsWith(prefix: string): ComparisonOperation { return this._like(`${escapeLike(prefix)}%`); }
  /** Filter to rows where this text ends with `suffix`. */
  endsWith(suffix: string): ComparisonOperation { return this._like(`%${escapeLike(suffix)}`); }
}

/**
 * Aggregates of an expression, as a column has them: `f.price().times(f.quantity()).sum()`, `constant(1).sum()`,
 * `when(f.price().gt(10)).then(5.0).otherwise(1.0).sum()`. Mixed into the expressions that have it.
 *
 * `A` is the aggregate that gives the expression's own type, the type of its `sum`, `min` and `max`: an integer
 * expression has an `IntegerAggregateOperation` sum. An expression whose type is not known has an
 * `UntypedAggregateOperation`. A count is an integer, and an average, standard deviation and variance are floating
 * point, whatever the type. A host that knows its type gives `aggregateKind()`.
 */
export abstract class Aggregates<A extends AggregateOperation = UntypedAggregateOperation> {
  /** @internal The aggregate that gives the expression's own type. */
  aggregateKind(): AggregateConstructor<A> { return UntypedAggregateOperation as unknown as AggregateConstructor<A>; }

  private _aggregate<R extends AggregateOperation>(kind: AggregateConstructor<R>, operator: AggregateOperator, label: string): R {
    return new kind(this, operator, label + ' Expression');
  }

  /** Sum of the values in the group. */
  sum(): A { return this._aggregate(this.aggregateKind(), AggregateOperator.SUM, 'Sum'); }
  /** Smallest value in the group. */
  min(): A { return this._aggregate(this.aggregateKind(), AggregateOperator.MIN, 'Min'); }
  /** Largest value in the group. */
  max(): A { return this._aggregate(this.aggregateKind(), AggregateOperator.MAX, 'Max'); }
  /** Arithmetic mean of the values in the group. */
  average(): DoubleAggregateOperation { return this._aggregate(DoubleAggregateOperation, AggregateOperator.AVERAGE, 'Average'); }
  /** Number of non-null values in the group. */
  count(): IntegerAggregateOperation { return this._aggregate(IntegerAggregateOperation, AggregateOperator.COUNT, 'Count'); }
  /** Standard deviation of the values in the group: the sample one by default, `ddof = 0` for the population one. */
  std(ddof = 1): DoubleAggregateOperation {
    return this._aggregate(DoubleAggregateOperation, sample(ddof) ? AggregateOperator.STDDEV_SAMP : AggregateOperator.STDDEV_POP, 'Std');
  }
  /** Variance of the values in the group: the sample one by default, `ddof = 0` for the population one. */
  var(ddof = 1): DoubleAggregateOperation {
    return this._aggregate(DoubleAggregateOperation, sample(ddof) ? AggregateOperator.VAR_SAMP : AggregateOperator.VAR_POP, 'Var');
  }
  /**
   * The same as `percentile`, with the `method` of the quantile: `'linear'` (the default) interpolates between the two values either side
   * of `p`, as `percentile(p)` does, and `'inverted_cdf'` is the nearest value that is there, as `percentile(p, { continuous: false })`
   * is. `quantile(0.5)` is the median.
   */
  quantile(p: number, { method = 'linear' }: { method?: QuantileMethod } = {}): A | DoubleAggregateOperation {
    return quantileOperation(this as unknown as RelationalOperationElement, p, method, 'Quantile Expression', this.aggregateKind());
  }
  /**
   * The value that the fraction `p` (between 0 and 1) of the group falls below: `percentile(0.5)` is the median. It interpolates between
   * the neighbouring values, so it is a double, unless `{ continuous: false }` is given, which gives the nearest value that is there, of the type of
   * the expression. `{ ascending: false }` reads the group from the largest value.
   */
  percentile(p: number, { ascending = true, continuous = true }: { ascending?: boolean; continuous?: boolean } = {}): A | DoubleAggregateOperation {
    return percentileOperation(this as unknown as RelationalOperationElement, p, ascending, continuous, 'Percentile Expression', this.aggregateKind());
  }
}

/**
 * The smallest and largest of a group, for an expression that can be ordered but not summed. They are of the expression's
 * own type: the minimum of an interval is an interval.
 */
export abstract class Extremes<A extends AggregateOperation> {
  /** @internal The aggregate that gives the expression's own type. */
  abstract aggregateKind(): AggregateConstructor<A>;

  /** Smallest value in the group. */
  min(): A { return new (this.aggregateKind())(this, AggregateOperator.MIN, 'Min Expression'); }
  /** Largest value in the group. */
  max(): A { return new (this.aggregateKind())(this, AggregateOperator.MAX, 'Max Expression'); }
}

/** The methods of a quantile that SQL can write. */
export type QuantileMethod = 'linear' | 'inverted_cdf';

/**
 * A percentile of `element`: `p` is a fraction between 0 and 1 (0.5 is the median). A continuous percentile interpolates between the two
 * values either side of the position, so it is floating point; a discrete one is the nearest value that is there, so it is of the type of
 * `element`.
 */
export function percentileOperation<A extends AggregateOperation>(
  element: RelationalOperationElement, p: number, ascending: boolean, continuous: boolean, label: string, discreteKind: AggregateConstructor<A>,
): A | DoubleAggregateOperation {
  if (typeof p !== 'number' || !(p >= 0 && p <= 1)) {
    const given = typeof p === 'number' ? (Number.isNaN(p) ? 'nan' : p === Infinity ? 'inf' : p === -Infinity ? '-inf' : String(p)) : 'a value of type ' + typeName(p);
    throw new Error(`A percentile must be a fraction from 0 to 1 (0.5 is the median, 0.95 is the 95th percentile), but ${given} was given`);
  }
  if (continuous) {
    return new DoubleAggregateOperation(element, AggregateOperator.PERCENTILE_CONT, label, undefined, undefined, [], p, !ascending);
  }
  return new discreteKind(element, AggregateOperator.PERCENTILE_DISC, label, undefined, undefined, [], p, !ascending);
}

/**
 * A quantile of `element`: `'linear'` interpolates between the two values either side of the position (a continuous percentile) and
 * `'inverted_cdf'` is the smallest value that at least the fraction `p` of the group is at or below (a discrete one).
 */
export function quantileOperation<A extends AggregateOperation>(
  element: RelationalOperationElement, p: number, method: QuantileMethod, label: string, discreteKind: AggregateConstructor<A>,
): A | DoubleAggregateOperation {
  if (method !== 'linear' && method !== 'inverted_cdf') {
    throw new Error(`A quantile method must be "linear" (interpolates between the two values either side) or "inverted_cdf" (a value that is in the data), but "${String(method)}" was given: other methods cannot be written in SQL`);
  }
  return percentileOperation(element, p, true, method === 'linear', label, discreteKind);
}

/**
 * Aggregates of a condition: `f.quantity().gt(20).all()` is true for a group where every row holds, `.any()` where at
 * least one does. Mixed into the conditions.
 */
export abstract class BooleanAggregates {
  /** True for a group where every row satisfies the condition. */
  all(): BooleanAggregateOperation {
    return new BooleanAggregateOperation(this, AggregateOperator.BOOL_AND, 'All Expression');
  }
  /** True for a group where at least one row satisfies the condition. */
  any(): BooleanAggregateOperation {
    return new BooleanAggregateOperation(this, AggregateOperator.BOOL_OR, 'Any Expression');
  }
}

/**
 * Mix the methods of the base classes into `derived`, the TypeScript handbook's way to inherit from more than
 * one class: the type side comes from an `interface Derived extends Base {}` beside the class.
 */
export function applyMixins(derived: { prototype: object }, bases: { prototype: object }[]): void {
  for (const base of bases) {
    // a base's own methods, then those of the classes it extends: a method of the nearer class wins
    for (let proto: object | null = base.prototype; proto !== null && proto !== Object.prototype; proto = Object.getPrototypeOf(proto) as object | null) {
      for (const name of Object.getOwnPropertyNames(proto)) {
        if (name === 'constructor' || Object.prototype.hasOwnProperty.call(derived.prototype, name)) continue;
        Object.defineProperty(derived.prototype, name, Object.getOwnPropertyDescriptor(proto, name)!);
      }
    }
  }
}

export enum ArithmeticOperator {
  ADD = '+',
  SUBTRACT = '-',
  MULTIPLY = '*',
  DIVIDE = '/',
}

/**
 * The kind of number an expression holds, as SQL types it: a whole number, a floating-point number or a decimal.
 * `unknown` is a number of a kind that is not known, such as one given as a variable of type `number`.
 */
export type NumberKind = 'integer' | 'double' | 'decimal' | 'unknown';

/** What an expression that holds a number says about it: the operand arithmetic takes, and its kind. */
export interface NumericOperand extends Typed<number> {
  arithmeticOperand(): RelationalOperationElement;
  numberKind(): NumberKind;
}

/** A number or a numeric expression: what arithmetic takes on the other side. */
export type ArithmeticOperand = number | Decimal | NumericOperand;

/**
 * The kind of number an operand is: an expression says; a whole-number literal is an integer and a fractional one a
 * double (`1` and `1.0` are the same number in JavaScript); a `number` that is not a literal is not known.
 */
export type OperandKind<O> = O extends Decimal ? 'decimal' : O extends number
  ? (number extends O ? 'unknown' : `${O}` extends `${bigint}` ? 'integer' : 'double')
  : O extends { numberKind(): infer B } ? (B extends NumberKind ? B : 'unknown') : 'unknown';

/** The kind of `a + b`, `a - b` and `a * b`, as SQL gives it: a double if either is, else a decimal if either is, else an integer. */
export type CombinedKind<A extends NumberKind, B extends NumberKind> =
  'unknown' extends A | B ? 'unknown' : 'double' extends A | B ? 'double' : 'decimal' extends A | B ? 'decimal' : 'integer';

/** The kind of `a / b`: always a double. */
export type QuotientKind<A extends NumberKind, B extends NumberKind> = 'unknown' extends A | B ? 'unknown' : 'double';

function combinedKind(a: NumberKind, b: NumberKind): NumberKind {
  if (a === 'unknown' || b === 'unknown') return 'unknown';
  if (a === 'double' || b === 'double') return 'double';
  if (a === 'decimal' || b === 'decimal') return 'decimal';
  return 'integer';
}

/**
 * `plus`, `minus`, `times` and `dividedBy` for an expression that holds a number of kind `K`: `f.price().times(f.quantity())`,
 * `f.price().plus(1.5)`, `constant(100).minus(f.price())`. The other operand is a number or another numeric
 * expression. Mixed into the expressions that have it.
 *
 * The result is typed as SQL types it: `+ - *` of two integers is an integer, of an integer and a decimal a
 * decimal, with a double a double; `/` is always a double. A result whose kind is not known is `unknown`, which
 * takes any comparison.
 */
export abstract class Arithmetic<K extends NumberKind> {
  abstract arithmeticOperand(): RelationalOperationElement;
  /** @internal The kind of number this expression holds. */
  abstract numberKind(): K;

  /** Raises if this expression is not a number. */
  assertNumeric(): void {}

  private _arithmetic(operator: ArithmeticOperator, other: ArithmeticOperand): ArithmeticOperation<NumberKind> {
    this.assertNumeric();
    let operand: RelationalOperationElement;
    let otherKind: NumberKind;
    if (other instanceof Decimal) {
      operand = new DecimalConstantOperation(other);
      otherKind = 'decimal';
    } else if (typeof other === 'number') {
      if (!Number.isFinite(other)) throw new RangeError('A number in a query must be finite, not NaN or infinity');
      operand = valueOperand(other);
      otherKind = Number.isInteger(other) ? 'integer' : 'double';
    } else if (other !== null && typeof other === 'object' && typeof other.arithmeticOperand === 'function') {
      (other as unknown as Arithmetic<NumberKind>).assertNumeric?.();
      operand = other.arithmeticOperand();
      otherKind = typeof other.numberKind === 'function' ? other.numberKind() : 'unknown';
    } else {
      throw new TypeError(`Arithmetic needs a number on each side, but one side is of type ${typeName(other)}`);
    }
    const kind = operator === ArithmeticOperator.DIVIDE
      ? (this.numberKind() === 'unknown' || otherKind === 'unknown' ? 'unknown' : 'double')
      : combinedKind(this.numberKind(), otherKind);
    const result = arithmeticOfKind(kind, this.arithmeticOperand(), operator, operand);
    result.integerOperands = this.numberKind() === 'integer' && otherKind === 'integer';
    return result;
  }

  /** `this + other`. */
  plus<O extends ArithmeticOperand>(other: O): ArithmeticOperation<CombinedKind<K, OperandKind<O>>> {
    return this._arithmetic(ArithmeticOperator.ADD, other) as ArithmeticOperation<never>;
  }
  /** `this - other`. */
  minus<O extends ArithmeticOperand>(other: O): ArithmeticOperation<CombinedKind<K, OperandKind<O>>> {
    return this._arithmetic(ArithmeticOperator.SUBTRACT, other) as ArithmeticOperation<never>;
  }
  /** `this * other`. */
  times<O extends ArithmeticOperand>(other: O): ArithmeticOperation<CombinedKind<K, OperandKind<O>>> {
    return this._arithmetic(ArithmeticOperator.MULTIPLY, other) as ArithmeticOperation<never>;
  }
  /** `this / other`: a double. */
  dividedBy<O extends ArithmeticOperand>(other: O): ArithmeticOperation<QuotientKind<K, OperandKind<O>>> {
    return this._arithmetic(ArithmeticOperator.DIVIDE, other) as ArithmeticOperation<never>;
  }
}

/** The aggregate that gives a number of kind `K`. */
export type AggregateOfKind<K extends NumberKind> =
  K extends 'integer' ? IntegerAggregateOperation
  : K extends 'double' ? DoubleAggregateOperation
  : K extends 'decimal' ? DecimalAggregateOperation
  : UntypedAggregateOperation;

/** What an expression of kind `K` is compared with: numbers, whatever the kind; anything if it is not known. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a number of a kind that is not known is compared with anything
export type NumberOf<K extends NumberKind> = 'unknown' extends K ? any : number;

/** `left operator right` on numbers, e.g. `price * quantity`. */
export class ArithmeticOperation<K extends NumberKind = NumberKind> extends BinaryOperation implements Sortable {
  constructor(
    left: RelationalOperationElement,
    readonly operator: ArithmeticOperator,
    right: RelationalOperationElement,
    readonly displayName?: string,
  ) { super(left, right); }

  /** Both operands are integers: a division of them is a double, though some SQL gives an integer, so the SQL casts the dividend. */
  integerOperands = false;

  /** Sort by this expression, smallest first. */
  ascending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.ASC, nullsFirst(SortDirection.ASC, options?.nulls)); }

  /** Sort by this expression, largest first. */
  descending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.DESC, nullsFirst(SortDirection.DESC, options?.nulls)); }

  arithmeticOperand(): RelationalOperationElement { return this; }
  comparisonOperand(): RelationalOperationElement { return this; }
  /** @internal The kind of number it gives: not known, unless a subclass says. */
  numberKind(): K { return 'unknown' as K; }
}

export interface ArithmeticOperation<K extends NumberKind = NumberKind>
  extends Arithmetic<K>, Equatable<NumberOf<K>>, Orderable<NumberOf<K>>, Aggregates<AggregateOfKind<K>> {}
applyMixins(ArithmeticOperation, [Arithmetic, Equatable, Orderable, Aggregates]);

/** `+ - *` of integers: an integer. Its sum, minimum and maximum are integers. */
export class IntegerArithmeticOperation extends ArithmeticOperation<'integer'> {
  numberKind(): 'integer' { return 'integer'; }
  aggregateKind(): AggregateConstructor<IntegerAggregateOperation> { return IntegerAggregateOperation; }
}

/** Arithmetic with a double, or a division: a double. */
export class DoubleArithmeticOperation extends ArithmeticOperation<'double'> {
  numberKind(): 'double' { return 'double'; }
  aggregateKind(): AggregateConstructor<DoubleAggregateOperation> { return DoubleAggregateOperation; }
}

/** `+ - *` of decimals, or of a decimal and an integer: a decimal. */
export class DecimalArithmeticOperation extends ArithmeticOperation<'decimal'> {
  numberKind(): 'decimal' { return 'decimal'; }
  aggregateKind(): AggregateConstructor<DecimalAggregateOperation> { return DecimalAggregateOperation; }
}

function arithmeticOfKind(
  kind: NumberKind, left: RelationalOperationElement, operator: ArithmeticOperator, right: RelationalOperationElement,
): ArithmeticOperation<NumberKind> {
  switch (kind) {
    case 'integer': return new IntegerArithmeticOperation(left, operator, right);
    case 'double': return new DoubleArithmeticOperation(left, operator, right);
    case 'decimal': return new DecimalArithmeticOperation(left, operator, right);
    default: return new ArithmeticOperation(left, operator, right);
  }
}

/** Text joined end to end. A NULL in any part makes the whole NULL, as with SQL's `||`. */
export class ConcatOperation extends Operation implements Sortable {
  constructor(
    readonly parts: RelationalOperationElement[],
    readonly displayName?: string,
  ) { super(); }

  /** Join more text on the end: `f.first().concat(' ', f.last())`. A concatenation joins into one. */
  concat(...more: ConcatPart[]): ConcatOperation { return concat(this, ...more); }

  /** Sort by this expression, smallest first. */
  ascending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.ASC, nullsFirst(SortDirection.ASC, options?.nulls)); }

  /** Sort by this expression, largest first. */
  descending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.DESC, nullsFirst(SortDirection.DESC, options?.nulls)); }

  comparisonOperand(): RelationalOperationElement { return this; }
}

/** What can be joined as text: a string, a text column, a function that gives text, or another concatenation. */
export type ConcatPart = string | { functionInput(): RelationalOperationElement } | ConcatOperation;

/**
 * Join text: `concat(f.name(), ' (', f.category(), ')')`. A string is a constant; a concatenation among the
 * parts is flattened into one.
 */
export function concat(...parts: ConcatPart[]): ConcatOperation {
  const partsOf = (part: ConcatPart): RelationalOperationElement[] => {
    if (part instanceof ConcatOperation) return part.parts;
    if (typeof part === 'string') return [new StringConstantOperation(part)];
    if (part instanceof RelationalOperationElement) return [part];
    if (part !== null && typeof part === 'object' && typeof part.functionInput === 'function') return [part.functionInput()];
    throw new TypeError(`Joining needs text on each side, but one side is of type ${typeName(part)}`);
  };
  return new ConcatOperation(parts.flatMap(partsOf));
}

export interface ConcatOperation extends Equatable<string>, StringPredicates {}
applyMixins(ConcatOperation, [Equatable, StringPredicates]);

export interface DateExtractOperation extends Equatable<number>, Orderable<number> {}
applyMixins(DateExtractOperation, [Equatable, Orderable]);

export interface DateArithmeticOperation extends Equatable<DateValue>, Orderable<DateValue> {}
applyMixins(DateArithmeticOperation, [Equatable, Orderable]);

export interface DateDiffOperation extends Equatable<number>, Orderable<number> {}
applyMixins(DateDiffOperation, [Equatable, Orderable]);

export interface DateTruncOperation extends Equatable<DateValue>, Orderable<DateValue> {}
applyMixins(DateTruncOperation, [Equatable, Orderable]);

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- an aggregate of a type that is not known is compared with anything
export interface UntypedAggregateOperation extends Arithmetic<'unknown'>, Equatable<any>, Orderable<any>, StringPredicates {}
applyMixins(UntypedAggregateOperation, [Arithmetic, Equatable, Orderable, StringPredicates]);

export interface IntegerAggregateOperation extends Arithmetic<'integer'>, Equatable<number>, Orderable<number>, Aggregates<IntegerAggregateOperation> {}
applyMixins(IntegerAggregateOperation, [Arithmetic, Equatable, Orderable, Aggregates]);

export interface DoubleAggregateOperation extends Arithmetic<'double'>, Equatable<number>, Orderable<number>, Aggregates<DoubleAggregateOperation> {}
applyMixins(DoubleAggregateOperation, [Arithmetic, Equatable, Orderable, Aggregates]);

export interface DecimalAggregateOperation extends Arithmetic<'decimal'>, Equatable<number>, Orderable<number>, Aggregates<DecimalAggregateOperation> {}
applyMixins(DecimalAggregateOperation, [Arithmetic, Equatable, Orderable, Aggregates]);

export interface StringAggregateOperation extends Equatable<string>, StringPredicates, Extremes<StringAggregateOperation> {}
applyMixins(StringAggregateOperation, [Equatable, StringPredicates, Extremes]);

export interface BooleanAggregateOperation extends Equatable<boolean> {}
applyMixins(BooleanAggregateOperation, [Equatable]);

export interface DateAggregateOperation extends Equatable<DateValue>, Orderable<DateValue>, Extremes<DateAggregateOperation> {}
applyMixins(DateAggregateOperation, [Equatable, Orderable, Extremes]);

export interface DateTimeAggregateOperation extends Equatable<DateValue>, Orderable<DateValue>, Extremes<DateTimeAggregateOperation> {}
applyMixins(DateTimeAggregateOperation, [Equatable, Orderable, Extremes]);

export interface CountAllOperation extends Equatable<number>, Orderable<number> {}
applyMixins(CountAllOperation, [Equatable, Orderable]);

// A constant is compared as its type is, and has the aggregates of its type: `constant(1).sum()` is an integer.
// A number also takes part in arithmetic of its own kind: `constant(100).minus(f.price())`.
export interface IntegerConstantOperation extends Arithmetic<'integer'>, Equatable<number>, Orderable<number>, Aggregates<IntegerAggregateOperation> {}
applyMixins(IntegerConstantOperation, [Arithmetic, Equatable, Orderable, Aggregates]);

export interface DoubleConstantOperation extends Arithmetic<'double'>, Equatable<number>, Orderable<number>, Aggregates<DoubleAggregateOperation> {}
applyMixins(DoubleConstantOperation, [Arithmetic, Equatable, Orderable, Aggregates]);

export interface DecimalConstantOperation extends Arithmetic<'decimal'>, Equatable<number>, Orderable<number>, Aggregates<DecimalAggregateOperation> {}
applyMixins(DecimalConstantOperation, [Arithmetic, Equatable, Orderable, Aggregates]);

export interface StringConstantOperation extends Equatable<string>, StringPredicates, Aggregates {}
applyMixins(StringConstantOperation, [Equatable, StringPredicates, Aggregates]);

export interface DateConstantOperation extends Equatable<DateValue>, Orderable<DateValue>, Aggregates {}
applyMixins(DateConstantOperation, [Equatable, Orderable, Aggregates]);

export interface DateTimeConstantOperation extends Equatable<DateValue>, Orderable<DateValue>, Aggregates {}
applyMixins(DateTimeConstantOperation, [Equatable, Orderable, Aggregates]);

export interface BooleanConstantOperation extends Equatable<boolean>, Aggregates {}
applyMixins(BooleanConstantOperation, [Equatable, Aggregates]);

export interface CurrentDateOperation extends Equatable<DateValue>, Orderable<DateValue>, Aggregates {}
applyMixins(CurrentDateOperation, [Equatable, Orderable, Aggregates]);

export interface CurrentTimestampOperation extends Equatable<DateValue>, Orderable<DateValue>, Aggregates {}
applyMixins(CurrentTimestampOperation, [Equatable, Orderable, Aggregates]);

export interface CaseOperation extends Aggregates {}
applyMixins(CaseOperation, [Aggregates]);

export interface IsNullOperation extends BooleanAggregates {}
applyMixins(IsNullOperation, [BooleanAggregates]);

export interface IsNotNullOperation extends BooleanAggregates {}
applyMixins(IsNotNullOperation, [BooleanAggregates]);

export interface InOperation extends BooleanAggregates {}
applyMixins(InOperation, [BooleanAggregates]);

export interface NotOperation extends BooleanAggregates {}
applyMixins(NotOperation, [BooleanAggregates]);

export interface NotInOperation extends BooleanAggregates {}
applyMixins(NotInOperation, [BooleanAggregates]);

export interface ComparisonOperation extends BooleanAggregates {}
applyMixins(ComparisonOperation, [BooleanAggregates]);

export interface LogicalOperation extends BooleanAggregates {}
applyMixins(LogicalOperation, [BooleanAggregates]);

/**
 * A length of time, as Python's `timedelta` is: what the difference of two timestamps is. `Interval.days(731)`,
 * `Interval.hours(36)`. It has no months or years, as they have no fixed length.
 */
export class Interval {
  constructor(readonly milliseconds: number) {
    if (!Number.isFinite(milliseconds)) throw new RangeError('An interval is a finite length of time');
  }

  static days(n: number): Interval { return new Interval(n * 86_400_000); }
  static hours(n: number): Interval { return new Interval(n * 3_600_000); }
  static minutes(n: number): Interval { return new Interval(n * 60_000); }
  static seconds(n: number): Interval { return new Interval(n * 1000); }
  static milliseconds(n: number): Interval { return new Interval(n); }

  /** The length in seconds, as text with no trailing zeros: `63158400`, `1.5`. */
  totalSeconds(): number { return this.milliseconds / 1000; }
  equals(other: Interval): boolean { return this.milliseconds === other.milliseconds; }
  toString(): string { return `${this.totalSeconds()} seconds`; }
}

/** An interval as a constant: `constant(Interval.days(2))`, or the value an interval is compared with. */
export class IntervalConstantOperation extends ConstantOperation {
  constructor(readonly value: Interval) { super(); }
  comparisonOperand(): RelationalOperationElement { return this; }
}

export interface IntervalConstantOperation extends Equatable<Interval>, Orderable<Interval> {}
applyMixins(IntervalConstantOperation, [Equatable, Orderable]);

/** An aggregate that gives an interval: the smallest or largest of a group's. */
export class IntervalAggregateOperation extends AggregateOperation {
  aggregateKind(): AggregateConstructor<IntervalAggregateOperation> { return IntervalAggregateOperation; }
}
export interface IntervalAggregateOperation extends Extremes<IntervalAggregateOperation> {}
applyMixins(IntervalAggregateOperation, [Extremes]);

/**
 * The time between two timestamps, `left - right`: an interval. It is compared with an `Interval` or another interval and
 * ordered, and its smallest and largest are intervals. It is not a number, so it has no arithmetic, sum or average.
 */
export class IntervalOperation extends BinaryOperation implements Sortable {
  constructor(left: RelationalOperationElement, right: RelationalOperationElement, readonly displayName?: string) {
    super(left, right);
  }

  /** Sort by this expression, smallest first. */
  ascending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.ASC, nullsFirst(SortDirection.ASC, options?.nulls)); }

  /** Sort by this expression, largest first. */
  descending(options?: SortOptions): SortOperation { return new SortOperation(this, SortDirection.DESC, nullsFirst(SortDirection.DESC, options?.nulls)); }

  comparisonOperand(): RelationalOperationElement { return this; }
  aggregateKind(): AggregateConstructor<IntervalAggregateOperation> { return IntervalAggregateOperation; }
}

export interface IntervalOperation extends Equatable<Interval>, Orderable<Interval>, Extremes<IntervalAggregateOperation> {}
applyMixins(IntervalOperation, [Equatable, Orderable, Extremes]);

export interface RelationExistsOperation extends BooleanAggregates {}
applyMixins(RelationExistsOperation, [BooleanAggregates]);
