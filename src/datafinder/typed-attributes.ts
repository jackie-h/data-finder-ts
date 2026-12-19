import { Attribute, AttributeValue, Comparand, comparandOperand } from './attribute';
import { DateFunctions, DateTimeFunctions } from './date-functions';
import {
  NumericFunctions, StringFunctions, StringFunctionOperation, IntegerFunctionOperation, DoubleFunctionOperation,
  DecimalFunctionOperation, DateFunctionOperation, BooleanFunctionOperation, VectorFunctions,
} from './scalar-functions';
import { Relation, Operand, DateValue, Operation, ReadsAsCondition } from '../model/relational';
import {
  ComparisonOperation,
  ComparisonOperator,
  StringConstantOperation,
  DoubleConstantOperation,
  IntegerConstantOperation,
  DateConstantOperation,
  DateTimeConstantOperation,
  ConstantOperation,
  DateOnly,
  escapeLike,
  applyMixins,
  Arithmetic,
  parseDate,
  parseDateTime,
  BooleanConstantOperation,
  Decimal,
  DecimalConstantOperation,
  valueOperand,
  AggregateOperation,
  AggregateConstructor,
  QuantileMethod,
  percentileOperation,
  quantileOperation,
  IntegerAggregateOperation,
  DoubleAggregateOperation,
  DecimalAggregateOperation,
  StringAggregateOperation,
  DateAggregateOperation,
  DateTimeAggregateOperation,
  Interval,
  IntervalConstantOperation,
  IntervalAggregateOperation,
  AggregateOperator,
  SortOperation,
  ScalarFunction,
  ScalarFunctionOperation,
  DatePart,
  DateExtractOperation,
  DateTruncOperation,
  DateArithmeticOperation,
  DateDiffOperation,
  JoinTreeNodeOperation,
  ColumnWithJoin,
  sample,
  RelationalOperationElement,
} from '../model/relational';

/** The other side of a date difference: a value stays as it is, a column or expression becomes its operand. */
function diffOther(other: Date | Comparand): Date | RelationalOperationElement {
  return other instanceof Date ? other : comparandOperand(other);
}

/** The smallest and largest value of a group, for a column that can be ordered but not summed. */
abstract class MinMax<A extends AggregateOperation> {
  abstract cwj(): ColumnWithJoin;
  abstract displayName(): string;
  /** @internal The aggregate that gives this column's own type. */
  abstract aggregateKind(): AggregateConstructor<A>;

  /** Smallest value in the group. */
  min(): A {
    return new (this.aggregateKind())(this.cwj(), AggregateOperator.MIN, 'Min ' + this.displayName());
  }
  /** Largest value in the group. */
  max(): A {
    return new (this.aggregateKind())(this.cwj(), AggregateOperator.MAX, 'Max ' + this.displayName());
  }
}

export class StringAttribute extends Attribute {
  valueKind(): string { return 'text'; }
  aggregateKind(): AggregateConstructor<StringAggregateOperation> { return StringAggregateOperation; }

  declare readonly valueType?: string;

  /** The value, or `defaultValue` when it is NULL: `.orElse(...)`. Like `COALESCE` in SQL. */
  orElse(defaultValue: string): StringFunctionOperation {
    return new StringFunctionOperation(this.cwj(), ScalarFunction.COALESCE, this.orElseLabel(), undefined, this.orElseArguments(defaultValue));
  }

  constructor(
    displayName: string,
    columnName: string,
    columnDbType: string,
    owner: Relation,
    parent?: JoinTreeNodeOperation,
    embedded?: Attribute,
    nullable: boolean = true,
    optional: boolean = false,
    description?: string,
  ) { super(displayName, columnName, columnDbType, owner, parent, embedded, nullable, optional, description); }

  protected toConstant(value: AttributeValue): ConstantOperation {
    return new StringConstantOperation(String(value));
  }

  /**
   * Join the values of a group into one text with `separator` between them. `orderBy` is the order they are
   * joined in (`[f.name().ascending()]`); without it the order is not defined. Missing values are skipped.
   */
  join(separator: string = '', orderBy: SortOperation[] = []): StringAggregateOperation {
    return new StringAggregateOperation(this.cwj(), AggregateOperator.STRING_AGG, 'Join ' + this.displayName(), undefined, separator, orderBy);
  }

  /** Filter to rows where this attribute equals `value`. */
  eq(value: Operand<string>): ComparisonOperation {
    return this.compared(ComparisonOperator.EQUAL, value, () => new StringConstantOperation((value as string)));
  }
  /** Filter to rows where this attribute does not equal `value`. */
  ne(value: Operand<string>): ComparisonOperation {
    return this.compared(ComparisonOperator.NOT_EQUAL, value, () => new StringConstantOperation((value as string)));
  }
  /** Filter to rows where this attribute has a match for the regular expression `pattern` anywhere in it. */
  matches(pattern: string): ComparisonOperation {
    return new ComparisonOperation(this.cwj(), ComparisonOperator.MATCHES, new StringConstantOperation(pattern));
  }
  /** Filter to rows where this attribute contains `value` as a substring. */
  contains(value: string): ComparisonOperation {
    return new ComparisonOperation(this.cwj(), ComparisonOperator.LIKE, new StringConstantOperation(`%${escapeLike(value)}%`));
  }
  /** Filter to rows where this attribute begins with `prefix`. */
  startsWith(prefix: string): ComparisonOperation {
    return new ComparisonOperation(this.cwj(), ComparisonOperator.LIKE, new StringConstantOperation(`${escapeLike(prefix)}%`));
  }
  /** Filter to rows where this attribute ends with `suffix`. */
  endsWith(suffix: string): ComparisonOperation {
    return new ComparisonOperation(this.cwj(), ComparisonOperator.LIKE, new StringConstantOperation(`%${escapeLike(suffix)}`));
  }
  /** Filter to rows where this attribute does not contain `value` as a substring. */
  notContains(value: string): ComparisonOperation {
    return new ComparisonOperation(this.cwj(), ComparisonOperator.NOT_LIKE, new StringConstantOperation(`%${escapeLike(value)}%`));
  }
}

export interface StringAttribute extends MinMax<StringAggregateOperation>, StringFunctions {}
applyMixins(StringAttribute, [MinMax, StringFunctions]);

export abstract class NumericAttribute<A extends AggregateOperation = AggregateOperation> extends Attribute {
  valueKind(): string { return 'number'; }
  declare readonly valueType?: number;

  constructor(
    displayName: string,
    columnName: string,
    columnDbType: string,
    owner: Relation,
    parent?: JoinTreeNodeOperation,
    embedded?: Attribute,
    nullable: boolean = true,
    optional: boolean = false,
    description?: string,
  ) { super(displayName, columnName, columnDbType, owner, parent, embedded, nullable, optional, description); }

  /** Sum of all values in the group. */
  sum(): A {
    return new (this.aggregateKind())(this.cwj(), AggregateOperator.SUM, 'Sum ' + this.displayName());
  }
  /** Arithmetic mean of all values in the group. */
  average(): DoubleAggregateOperation {
    return new DoubleAggregateOperation(this.cwj(), AggregateOperator.AVERAGE, 'Average ' + this.displayName());
  }
  /** Standard deviation of the values in the group: the sample one by default, `ddof = 0` for the population one, as `Series.std`. */
  std(ddof = 1): DoubleAggregateOperation {
    const operator = sample(ddof) ? AggregateOperator.STDDEV_SAMP : AggregateOperator.STDDEV_POP;
    return new DoubleAggregateOperation(this.cwj(), operator, 'Std ' + this.displayName());
  }
  /** Variance of the values in the group: the sample one by default, `ddof = 0` for the population one, as `Series.var`. */
  var(ddof = 1): DoubleAggregateOperation {
    const operator = sample(ddof) ? AggregateOperator.VAR_SAMP : AggregateOperator.VAR_POP;
    return new DoubleAggregateOperation(this.cwj(), operator, 'Var ' + this.displayName());
  }
  /** The same as `percentile`, with the `method` of the quantile: `'linear'` interpolates, `'inverted_cdf'` is a value that is there. `quantile(0.5)` is the median. */
  quantile(p: number, { method = 'linear' }: { method?: QuantileMethod } = {}): A | DoubleAggregateOperation {
    return quantileOperation(this.cwj(), p, method, 'Quantile ' + this.displayName(), this.aggregateKind());
  }
  /**
   * The value that the fraction `p` (between 0 and 1) of the group falls below: `percentile(0.5)` is the median. It interpolates, so it is
   * a double, unless `{ continuous: false }` is given, which gives the nearest value that is there. `{ ascending: false }` reads from the largest value.
   */
  percentile(p: number, { ascending = true, continuous = true }: { ascending?: boolean; continuous?: boolean } = {}): A | DoubleAggregateOperation {
    return percentileOperation(this.cwj(), p, ascending, continuous, 'Percentile ' + this.displayName(), this.aggregateKind());
  }
}

export interface NumericAttribute<A extends AggregateOperation = AggregateOperation> extends MinMax<A> {}
applyMixins(NumericAttribute, [MinMax]);

export class DoubleAttribute extends NumericAttribute<DoubleAggregateOperation> {
  numberKind(): 'double' { return 'double'; }
  aggregateKind(): AggregateConstructor<DoubleAggregateOperation> { return DoubleAggregateOperation; }

  /** @internal A function of this column that gives a double. */
  sameType(func: ScalarFunction, label: string, secondArg?: number): DoubleFunctionOperation {
    return new DoubleFunctionOperation(this.cwj(), func, label, secondArg);
  }

  /** The value, or `defaultValue` when it is NULL: `.orElse(0)`. Like `COALESCE` in SQL. */
  orElse(defaultValue: number): DoubleFunctionOperation {
    return new DoubleFunctionOperation(this.cwj(), ScalarFunction.COALESCE, this.orElseLabel(), undefined, this.orElseArguments(defaultValue));
  }

  constructor(
    displayName: string,
    columnName: string,
    columnDbType: string,
    owner: Relation,
    parent?: JoinTreeNodeOperation,
    embedded?: Attribute,
    nullable: boolean = true,
    optional: boolean = false,
    description?: string,
  ) { super(displayName, columnName, columnDbType, owner, parent, embedded, nullable, optional, description); }

  protected toConstant(value: AttributeValue): ConstantOperation {
    return valueOperand(Number(value));
  }

  /** Filter to rows where this attribute equals `value`. */
  eq(value: Operand<number>): ComparisonOperation {
    return this.compared(ComparisonOperator.EQUAL, value, () => valueOperand(value));
  }
  /** Filter to rows where this attribute does not equal `value`. */
  ne(value: Operand<number>): ComparisonOperation {
    return this.compared(ComparisonOperator.NOT_EQUAL, value, () => valueOperand(value));
  }
  /** Filter to rows where this attribute is greater than `value`. */
  gt(value: Operand<number>): ComparisonOperation {
    return this.compared(ComparisonOperator.GREATER_THAN, value, () => valueOperand(value));
  }
  /** Filter to rows where this attribute is less than `value`. */
  lt(value: Operand<number>): ComparisonOperation {
    return this.compared(ComparisonOperator.LESS_THAN, value, () => valueOperand(value));
  }
  /** Filter to rows where this attribute is greater than or equal to `value`. */
  gte(value: Operand<number>): ComparisonOperation {
    return this.compared(ComparisonOperator.GREATER_THAN_OR_EQUAL_TO, value, () => valueOperand(value));
  }
  /** Filter to rows where this attribute is less than or equal to `value`. */
  lte(value: Operand<number>): ComparisonOperation {
    return this.compared(ComparisonOperator.LESS_THAN_OR_EQUAL_TO, value, () => valueOperand(value));
  }
}

export interface DoubleAttribute extends NumericFunctions<DoubleFunctionOperation>, Arithmetic<'double'> {}
applyMixins(DoubleAttribute, [NumericFunctions, Arithmetic]);

export class DecimalAttribute extends NumericAttribute<DecimalAggregateOperation> {
  numberKind(): 'decimal' { return 'decimal'; }
  aggregateKind(): AggregateConstructor<DecimalAggregateOperation> { return DecimalAggregateOperation; }

  /** @internal A function of this column that gives a decimal. */
  sameType(func: ScalarFunction, label: string, secondArg?: number): DecimalFunctionOperation {
    return new DecimalFunctionOperation(this.cwj(), func, label, secondArg);
  }

  /** The value, or `defaultValue` when it is NULL: `.orElse(0)`. Like `COALESCE` in SQL. */
  orElse(defaultValue: number): DecimalFunctionOperation {
    return new DecimalFunctionOperation(this.cwj(), ScalarFunction.COALESCE, this.orElseLabel(), undefined, this.orElseArguments(defaultValue));
  }

  constructor(
    displayName: string,
    columnName: string,
    columnDbType: string,
    owner: Relation,
    parent?: JoinTreeNodeOperation,
    embedded?: Attribute,
    nullable: boolean = true,
    optional: boolean = false,
    description?: string,
  ) { super(displayName, columnName, columnDbType, owner, parent, embedded, nullable, optional, description); }

  protected toConstant(value: AttributeValue): ConstantOperation {
    return new DecimalConstantOperation(value instanceof Decimal ? value : Number(value));
  }

  /** Filter to rows where this attribute equals `value`. */
  eq(value: Operand<number | Decimal>): ComparisonOperation {
    return this.compared(ComparisonOperator.EQUAL, value, () => this.toConstant(value as AttributeValue));
  }
  /** Filter to rows where this attribute does not equal `value`. */
  ne(value: Operand<number | Decimal>): ComparisonOperation {
    return this.compared(ComparisonOperator.NOT_EQUAL, value, () => this.toConstant(value as AttributeValue));
  }
  /** Filter to rows where this attribute is greater than `value`. */
  gt(value: Operand<number | Decimal>): ComparisonOperation {
    return this.compared(ComparisonOperator.GREATER_THAN, value, () => this.toConstant(value as AttributeValue));
  }
  /** Filter to rows where this attribute is less than `value`. */
  lt(value: Operand<number | Decimal>): ComparisonOperation {
    return this.compared(ComparisonOperator.LESS_THAN, value, () => this.toConstant(value as AttributeValue));
  }
  /** Filter to rows where this attribute is greater than or equal to `value`. */
  gte(value: Operand<number | Decimal>): ComparisonOperation {
    return this.compared(ComparisonOperator.GREATER_THAN_OR_EQUAL_TO, value, () => this.toConstant(value as AttributeValue));
  }
  /** Filter to rows where this attribute is less than or equal to `value`. */
  lte(value: Operand<number | Decimal>): ComparisonOperation {
    return this.compared(ComparisonOperator.LESS_THAN_OR_EQUAL_TO, value, () => this.toConstant(value as AttributeValue));
  }
}

export interface DecimalAttribute extends NumericFunctions<DecimalFunctionOperation>, Arithmetic<'decimal'> {}
applyMixins(DecimalAttribute, [NumericFunctions, Arithmetic]);

export class IntegerAttribute extends NumericAttribute<IntegerAggregateOperation> {
  numberKind(): 'integer' { return 'integer'; }
  aggregateKind(): AggregateConstructor<IntegerAggregateOperation> { return IntegerAggregateOperation; }

  /** @internal A function of this column that gives a integer. */
  sameType(func: ScalarFunction, label: string, secondArg?: number): IntegerFunctionOperation {
    return new IntegerFunctionOperation(this.cwj(), func, label, secondArg);
  }

  /** The value, or `defaultValue` when it is NULL: `.orElse(0)`. Like `COALESCE` in SQL. */
  orElse(defaultValue: number): IntegerFunctionOperation {
    return new IntegerFunctionOperation(this.cwj(), ScalarFunction.COALESCE, this.orElseLabel(), undefined, this.orElseArguments(defaultValue));
  }

  constructor(
    displayName: string,
    columnName: string,
    columnDbType: string,
    owner: Relation,
    parent?: JoinTreeNodeOperation,
    embedded?: Attribute,
    nullable: boolean = true,
    optional: boolean = false,
    description?: string,
  ) { super(displayName, columnName, columnDbType, owner, parent, embedded, nullable, optional, description); }

  protected toConstant(value: AttributeValue): ConstantOperation {
    return new IntegerConstantOperation(Number(value));
  }

  /** An integer column gives whole numbers, so `power` of it by a whole number is one too. */
  isInteger(): boolean { return true; }


  /** Filter to rows where this attribute equals `value`. */
  eq(value: Operand<number>): ComparisonOperation {
    return this.compared(ComparisonOperator.EQUAL, value, () => new IntegerConstantOperation((value as number)));
  }
  /** Filter to rows where this attribute does not equal `value`. */
  ne(value: Operand<number>): ComparisonOperation {
    return this.compared(ComparisonOperator.NOT_EQUAL, value, () => new IntegerConstantOperation((value as number)));
  }
  /** Filter to rows where this attribute is greater than `value`. */
  gt(value: Operand<number>): ComparisonOperation {
    return this.compared(ComparisonOperator.GREATER_THAN, value, () => new IntegerConstantOperation((value as number)));
  }
  /** Filter to rows where this attribute is less than `value`. */
  lt(value: Operand<number>): ComparisonOperation {
    return this.compared(ComparisonOperator.LESS_THAN, value, () => new IntegerConstantOperation((value as number)));
  }
  /** Filter to rows where this attribute is greater than or equal to `value`. */
  gte(value: Operand<number>): ComparisonOperation {
    return this.compared(ComparisonOperator.GREATER_THAN_OR_EQUAL_TO, value, () => new IntegerConstantOperation((value as number)));
  }
  /** Filter to rows where this attribute is less than or equal to `value`. */
  lte(value: Operand<number>): ComparisonOperation {
    return this.compared(ComparisonOperator.LESS_THAN_OR_EQUAL_TO, value, () => new IntegerConstantOperation((value as number)));
  }
}

export interface IntegerAttribute extends NumericFunctions<IntegerFunctionOperation>, Arithmetic<'integer'> {}
applyMixins(IntegerAttribute, [NumericFunctions, Arithmetic]);

export class BooleanAttribute extends Attribute implements ReadsAsCondition {
  valueKind(): string { return 'boolean'; }
  declare readonly valueType?: boolean;

  /** A boolean column is a condition as it stands: it holds where it is true. */
  asCondition(): Operation { return this.isTrue(); }

  /** Both this column and `other` hold: `f.isSettled().and(f.price().lt(100))`. */
  and(other: RelationalOperationElement | ReadsAsCondition): Operation { return this.isTrue().and(other); }
  /** This column or `other` holds. */
  or(other: RelationalOperationElement | ReadsAsCondition): Operation { return this.isTrue().or(other); }
  /** This column does not hold: it is false or missing. */
  not(): Operation { return this.isTrue().not(); }

  /** The value, or `defaultValue` when it is NULL: `.orElse(...)`. Like `COALESCE` in SQL. */
  orElse(defaultValue: boolean): BooleanFunctionOperation {
    return new BooleanFunctionOperation(this.cwj(), ScalarFunction.COALESCE, this.orElseLabel(), undefined, this.orElseArguments(defaultValue));
  }

  constructor(
    displayName: string,
    columnName: string,
    columnDbType: string,
    owner: Relation,
    parent?: JoinTreeNodeOperation,
    embedded?: Attribute,
    nullable: boolean = true,
    optional: boolean = false,
    description?: string,
  ) { super(displayName, columnName, columnDbType, owner, parent, embedded, nullable, optional, description); }

  protected toConstant(value: AttributeValue): ConstantOperation {
    return new BooleanConstantOperation(Boolean(value));
  }

  /** Filter to rows where this attribute equals `value`. */
  eq(value: Operand<boolean>): ComparisonOperation {
    return this.compared(ComparisonOperator.EQUAL, value, () => new BooleanConstantOperation((value as boolean)));
  }
  /** Filter to rows where this attribute does not equal `value`. */
  ne(value: Operand<boolean>): ComparisonOperation {
    return this.compared(ComparisonOperator.NOT_EQUAL, value, () => new BooleanConstantOperation((value as boolean) as boolean));
  }
  /** Filter to rows where this attribute is true. */
  isTrue(): ComparisonOperation {
    return new ComparisonOperation(this.cwj(), ComparisonOperator.EQUAL, new BooleanConstantOperation(true));
  }
  /** Filter to rows where this attribute is false. */
  isFalse(): ComparisonOperation {
    return new ComparisonOperation(this.cwj(), ComparisonOperator.EQUAL, new BooleanConstantOperation(false));
  }
}

/** A date as a value: text is read as a date (`YYYY-MM-DD`, and nothing else), a `Date` is the date. */
function dateValue(value: Date | string): Date {
  return typeof value === 'string' ? parseDate(value) : value;
}

/** A datetime as a value: text is read as a datetime (`YYYY-MM-DD HH:MM:SS`, or a date, at midnight), a `Date` is the datetime. */
function dateTimeValue(value: Date | string): Date {
  return typeof value === 'string' ? parseDateTime(value) : value;
}

/**
 * A timestamp comparison value: a `DateOnly` is a date literal, any other `Date`, and text, a timestamp literal (a date written as text is the
 * timestamp at midnight, as Python reads it).
 */
function temporalConstant(value: Date | string): DateConstantOperation | DateTimeConstantOperation {
  const date = dateTimeValue(value);
  return date instanceof DateOnly ? new DateConstantOperation(date) : new DateTimeConstantOperation(date);
}

export class DateAttribute extends Attribute {
  valueKind(): string { return 'date or datetime'; }
  fromText(text: string): unknown { return parseDate(text); }
  aggregateKind(): AggregateConstructor<DateAggregateOperation> { return DateAggregateOperation; }

  declare readonly valueType?: DateValue;

  /** The value, or `defaultValue` when it is NULL: `.orElse(...)`. Like `COALESCE` in SQL. */
  orElse(defaultValue: string): DateFunctionOperation {
    return new DateFunctionOperation(this.cwj(), ScalarFunction.COALESCE, this.orElseLabel(), undefined, this.orElseArguments(defaultValue));
  }

  constructor(
    displayName: string,
    columnName: string,
    columnDbType: string,
    owner: Relation,
    parent?: JoinTreeNodeOperation,
    embedded?: Attribute,
    nullable: boolean = true,
    optional: boolean = false,
    description?: string,
  ) { super(displayName, columnName, columnDbType, owner, parent, embedded, nullable, optional, description); }

  protected toConstant(value: AttributeValue): ConstantOperation {
    return new DateConstantOperation(dateValue(value as Date | string));
  }

  /** Filter to rows where this date equals `value`. */
  eq(value: Operand<DateValue>): ComparisonOperation {
    return this.compared(ComparisonOperator.EQUAL, value, () => new DateConstantOperation(dateValue((value as Date | string))));
  }
  /** Filter to rows where this date does not equal `value`. */
  ne(value: Operand<DateValue>): ComparisonOperation {
    return this.compared(ComparisonOperator.NOT_EQUAL, value, () => new DateConstantOperation(dateValue((value as Date | string))));
  }
  /** Filter to rows where this date is after `value`. */
  gt(value: Operand<DateValue>): ComparisonOperation {
    return this.compared(ComparisonOperator.GREATER_THAN, value, () => new DateConstantOperation(dateValue((value as Date | string))));
  }
  /** Filter to rows where this date is before `value`. */
  lt(value: Operand<DateValue>): ComparisonOperation {
    return this.compared(ComparisonOperator.LESS_THAN, value, () => new DateConstantOperation(dateValue((value as Date | string))));
  }
  /** Filter to rows where this date is on or after `value`. */
  gte(value: Operand<DateValue>): ComparisonOperation {
    return this.compared(ComparisonOperator.GREATER_THAN_OR_EQUAL_TO, value, () => new DateConstantOperation(dateValue((value as Date | string))));
  }
  /** Filter to rows where this date is on or before `value`. */
  lte(value: Operand<DateValue>): ComparisonOperation {
    return this.compared(ComparisonOperator.LESS_THAN_OR_EQUAL_TO, value, () => new DateConstantOperation(dateValue((value as Date | string))));
  }

}

export class DateTimeAttribute extends Attribute {
  valueKind(): string { return 'date or datetime'; }
  fromText(text: string): unknown { return parseDateTime(text); }
  aggregateKind(): AggregateConstructor<DateTimeAggregateOperation> { return DateTimeAggregateOperation; }

  declare readonly valueType?: DateValue;

  /** The value, or `defaultValue` when it is NULL: `.orElse(...)`. Like `COALESCE` in SQL. */
  orElse(defaultValue: string): DateFunctionOperation {
    return new DateFunctionOperation(this.cwj(), ScalarFunction.COALESCE, this.orElseLabel(), undefined, this.orElseArguments(defaultValue));
  }

  constructor(
    displayName: string,
    columnName: string,
    columnDbType: string,
    owner: Relation,
    parent?: JoinTreeNodeOperation,
    embedded?: Attribute,
    nullable: boolean = true,
    optional: boolean = false,
    description?: string,
  ) { super(displayName, columnName, columnDbType, owner, parent, embedded, nullable, optional, description); }

  // a date in the list of a timestamp is a timestamp (at midnight), as Python writes it: a comparison keeps the date, but an IN list is of one type
  protected toConstant(value: AttributeValue): ConstantOperation {
    return new DateTimeConstantOperation(dateTimeValue(value as Date | string));
  }

  /** Filter to rows where this timestamp equals `value`. */
  eq(value: Operand<DateValue>): ComparisonOperation {
    return this.compared(ComparisonOperator.EQUAL, value, () => temporalConstant((value as Date | string)));
  }
  /** Filter to rows where this timestamp does not equal `value`. */
  ne(value: Operand<DateValue>): ComparisonOperation {
    return this.compared(ComparisonOperator.NOT_EQUAL, value, () => temporalConstant((value as Date | string)));
  }
  /** Filter to rows where this timestamp is after `value`. */
  gt(value: Operand<DateValue>): ComparisonOperation {
    return this.compared(ComparisonOperator.GREATER_THAN, value, () => temporalConstant((value as Date | string)));
  }
  /** Filter to rows where this timestamp is before `value`. */
  lt(value: Operand<DateValue>): ComparisonOperation {
    return this.compared(ComparisonOperator.LESS_THAN, value, () => temporalConstant((value as Date | string)));
  }
  /** Filter to rows where this timestamp is on or after `value`. */
  gte(value: Operand<DateValue>): ComparisonOperation {
    return this.compared(ComparisonOperator.GREATER_THAN_OR_EQUAL_TO, value, () => temporalConstant((value as Date | string)));
  }
  /** Filter to rows where this timestamp is on or before `value`. */
  lte(value: Operand<DateValue>): ComparisonOperation {
    return this.compared(ComparisonOperator.LESS_THAN_OR_EQUAL_TO, value, () => temporalConstant((value as Date | string)));
  }

}

/**
 * A column that holds a length of time, as the difference of two timestamps is: compared with an `Interval` and ordered,
 * and its smallest and largest are intervals. It is not a number, so it has no arithmetic, sum or average.
 */
export class IntervalAttribute extends Attribute {
  aggregateKind(): AggregateConstructor<IntervalAggregateOperation> { return IntervalAggregateOperation; }

  declare readonly valueType?: Interval;

  constructor(
    displayName: string,
    columnName: string,
    columnDbType: string,
    owner: Relation,
    parent?: JoinTreeNodeOperation,
    embedded?: Attribute,
    nullable: boolean = true,
    optional: boolean = false,
    description?: string,
  ) { super(displayName, columnName, columnDbType, owner, parent, embedded, nullable, optional, description); }

  protected toConstant(value: AttributeValue): ConstantOperation {
    return new IntervalConstantOperation(value as Interval);
  }

  /** Filter to rows where this interval equals `value`. */
  eq(value: Operand<Interval>): ComparisonOperation {
    return this.compared(ComparisonOperator.EQUAL, value, () => new IntervalConstantOperation(value as Interval));
  }
  /** Filter to rows where this interval does not equal `value`. */
  ne(value: Operand<Interval>): ComparisonOperation {
    return this.compared(ComparisonOperator.NOT_EQUAL, value, () => new IntervalConstantOperation(value as Interval));
  }
  /** Filter to rows where this interval is longer than `value`. */
  gt(value: Operand<Interval>): ComparisonOperation {
    return this.compared(ComparisonOperator.GREATER_THAN, value, () => new IntervalConstantOperation(value as Interval));
  }
  /** Filter to rows where this interval is shorter than `value`. */
  lt(value: Operand<Interval>): ComparisonOperation {
    return this.compared(ComparisonOperator.LESS_THAN, value, () => new IntervalConstantOperation(value as Interval));
  }
  /** Filter to rows where this interval is at least `value`. */
  gte(value: Operand<Interval>): ComparisonOperation {
    return this.compared(ComparisonOperator.GREATER_THAN_OR_EQUAL_TO, value, () => new IntervalConstantOperation(value as Interval));
  }
  /** Filter to rows where this interval is at most `value`. */
  lte(value: Operand<Interval>): ComparisonOperation {
    return this.compared(ComparisonOperator.LESS_THAN_OR_EQUAL_TO, value, () => new IntervalConstantOperation(value as Interval));
  }
}

export interface IntervalAttribute extends MinMax<IntervalAggregateOperation> {}
applyMixins(IntervalAttribute, [MinMax]);

/**
 * A vector attribute: a column of embeddings, with a fixed number of numbers (`VECTOR(1536)`). It has no equality or order of its own; it is
 * compared with a vector by its distance, which is a number of the query:
 *
 *     company.embedding().cosineDistance(query)   // 1 - a . b / (|a| |b|)
 *     company.embedding().l2Distance(query)       // |a - b|
 *     company.embedding().innerProduct(query)     // a . b
 */
export class VectorAttribute extends Attribute {
  private readonly _dimension?: number;

  constructor(
    displayName: string,
    columnName: string,
    columnDbType: string,
    owner: Relation,
    parent?: JoinTreeNodeOperation,
    embedded?: Attribute,
    nullable: boolean = true,
    optional: boolean = false,
    description?: string,
  ) {
    super(displayName, columnName, columnDbType, owner, parent, embedded, nullable, optional, description);
    const size = columnDbType.includes('(') ? columnDbType.slice(columnDbType.indexOf('(') + 1, columnDbType.indexOf(')')) : '';
    this._dimension = /^\d+$/.test(size) ? Number(size) : undefined;
  }

  /** The number of numbers in each vector of the column, or undefined if the column's type does not say. */
  dimension(): number | undefined { return this._dimension; }

  protected toConstant(): ConstantOperation {
    throw new Error('A vector is compared by its distance to another: cosineDistance, l2Distance or innerProduct');
  }
}

export interface VectorAttribute extends VectorFunctions {}
applyMixins(VectorAttribute, [VectorFunctions]);

export interface DateAttribute extends MinMax<DateAggregateOperation>, DateFunctions {}
applyMixins(DateAttribute, [MinMax, DateFunctions]);

export interface DateTimeAttribute extends MinMax<DateTimeAggregateOperation>, DateTimeFunctions {}
applyMixins(DateTimeAttribute, [MinMax, DateTimeFunctions]);

/**
 * The attribute for a column of the database type `dbType`, of the class that compares, does arithmetic and aggregates as
 * that type does: an `INT` is an `IntegerAttribute`, a `VARCHAR` a `StringAttribute`. Its display name is the column's name.
 */
export function typedAttribute(name: string, dbType: string, owner: Relation): Attribute {
  const kind = dbType.toUpperCase().split('(')[0].trim();
  let factory: new (displayName: string, columnName: string, columnDbType: string, owner: Relation) => Attribute;
  if (['INT', 'INTEGER', 'BIGINT', 'SMALLINT', 'TINYINT', 'HUGEINT'].includes(kind)) factory = IntegerAttribute;
  else if (['DOUBLE', 'FLOAT', 'REAL'].includes(kind)) factory = DoubleAttribute;
  else if (['DECIMAL', 'NUMERIC'].includes(kind)) factory = DecimalAttribute;
  else if (kind === 'DATE') factory = DateAttribute;
  else if (kind.startsWith('TIMESTAMP') || kind === 'DATETIME') factory = DateTimeAttribute;
  else if (['BOOLEAN', 'BOOL'].includes(kind)) factory = BooleanAttribute;
  else if (kind === 'INTERVAL') factory = IntervalAttribute;
  else if (kind === 'VECTOR') factory = VectorAttribute;
  else factory = StringAttribute;
  return new factory(name, name, dbType, owner);
}
