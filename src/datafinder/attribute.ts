import {
  Column,
  MISSING_IN_LIST,
  checkComparable,
  checkListKinds,
  EMPTY_LIST,
  Relation,
  ComparisonOperation,
  ComparisonOperator,
  AggregateOperation,
  IntegerAggregateOperation,
  AggregateOperator,
  ColumnWithJoin,
  SortOperation,
  SortOptions,
  nullsFirst,
  SortDirection,
  IsNullOperation,
  IsNotNullOperation,
  InOperation,
  NotInOperation,
  ConstantOperation,
  JoinTreeNodeOperation,
  Alias,
  RelationalOperationElement,
  Aliasable,
  Interval,
  ScalarFunction,
  ScalarFunctionOperation,
  WindowFunction,
  WindowFunctionOperation,
  WindowSpecification,
  Decimal,
} from '../model/relational';

/** A value an attribute can be compared with in `isIn` / `isNotIn`. */
export type AttributeValue = string | number | boolean | Date | Interval | Decimal;

/** What a column can be compared with besides a value: another column, or an expression. */
export type Comparand = Attribute | RelationalOperationElement;

/** A column as the column it reads, an expression as the operand it stands for. */
export function comparandOperand(value: Comparand): RelationalOperationElement {
  if (value instanceof Attribute) return value.cwj();
  const operand = (value as { arithmeticOperand?: () => RelationalOperationElement }).arithmeticOperand;
  return typeof operand === 'function' ? operand.call(value) : value;
}

export abstract class Attribute implements Aliasable {
  private readonly _displayName: string;
  private readonly _column: Column;
  private readonly _owner: Relation;
  private readonly _parent?: JoinTreeNodeOperation;
  private readonly _embedded?: Attribute;
  private readonly _optional: boolean;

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
    this._optional = optional;
    this._displayName = displayName;
    this._column = new Column(columnName, columnDbType, owner, false, nullable, description);
    this._owner = owner;
    this._parent = parent;
    this._embedded = embedded;
  }

  column(): Column { return this._column; }
  owner(): Relation { return this._owner; }
  parent(): JoinTreeNodeOperation | undefined { return this._parent; }
  displayName(): string { return this._displayName; }

  /** Alternate attribute on a flat column of the owning table, used in place of this one when its join is elided. */
  embedded(): Attribute | undefined { return this._embedded; }

  /** @internal The expression a function of this attribute applies to: its column. */
  functionInput(): RelationalOperationElement {
    return this.cwj();
  }

  /** @internal What a function of this attribute is labelled after: its display name. */
  functionLabel(): string {
    return this._displayName;
  }

  /** @internal This attribute as an operand of arithmetic: its column. */
  arithmeticOperand(): RelationalOperationElement {
    return this.cwj();
  }

  cwj(): ColumnWithJoin {
    return new ColumnWithJoin(this._column, this._parent, this._embedded?.cwj(), this._optional);
  }

  /** Count the number of non-null values. Use in a projection with `groupBy` to aggregate per group. */
  count(): IntegerAggregateOperation {
    return new IntegerAggregateOperation(
      this.cwj(),
      AggregateOperator.COUNT,
      this._displayName + ' Count',
    );
  }

  /** Name this column in the result: `f.price().sum().alias('Total')`. */
  alias(name: string, description?: string): Alias {
    return new Alias(this, name, description);
  }

  /** The number of different non-NULL values in the group: `COUNT(DISTINCT column)`. Use with `groupBy` to count per group. */
  countDistinct(): IntegerAggregateOperation {
    return new IntegerAggregateOperation(this.cwj(), AggregateOperator.COUNT_DISTINCT, this._displayName + ' Count Distinct');
  }

  /** @internal The extra arguments of `COALESCE` for an `orElse` default, which is a string, a number or a boolean. */
  protected orElseArguments(defaultValue: string | number | boolean): (string | number | boolean)[] {
    if (!['string', 'number', 'boolean'].includes(typeof defaultValue)) {
      throw new TypeError('A default for a missing value must be text, a number or a boolean');
    }
    return [defaultValue];
  }

  /** @internal The label of an `orElse` result. */
  protected orElseLabel(): string { return 'Or Else ' + this._displayName; }

  /**
   * Sort this attribute in ascending order. Pass to `orderBy` or a window function's `orderBy`. A missing value is the smallest value, so
   * it comes first, unless `nulls` is `'last'`.
   */
  ascending(options?: SortOptions): SortOperation {
    return new SortOperation(this.cwj(), SortDirection.ASC, nullsFirst(SortDirection.ASC, options?.nulls));
  }

  /**
   * Sort this attribute in descending order. Pass to `orderBy` or a window function's `orderBy`. A missing value is the smallest value,
   * so it comes last, unless `nulls` is `'first'`.
   */
  descending(options?: SortOptions): SortOperation {
    return new SortOperation(this.cwj(), SortDirection.DESC, nullsFirst(SortDirection.DESC, options?.nulls));
  }

  /** Filter to rows where this attribute has no value. */
  isNull(): IsNullOperation {
    return new IsNullOperation(this.cwj());
  }

  /** Filter to rows where this attribute has a value. */
  isNotNull(): IsNotNullOperation {
    return new IsNotNullOperation(this.cwj());
  }

  /** What this column holds, for a check that a comparison is of one type (see `valueKind`); a typed attribute says. */
  valueKind(): string | undefined { return undefined; }

  /** A value written as text, as the value this column holds: the text as it is, unless the column reads it (a date or a datetime). */
  fromText(text: string): unknown { return text; }

  /** A comparison of this column with a value, or with another column or an expression: `f.price().gt(f.cost().times(1.075))`. */
  protected compared(operator: ComparisonOperator, value: unknown, constant: () => ConstantOperation): ComparisonOperation {
    checkComparable(this, typeof value === 'string' ? this.fromText(value) : value);
    const other = value instanceof Attribute || value instanceof RelationalOperationElement;
    return new ComparisonOperation(this.cwj(), operator, other ? comparandOperand(value as Comparand) : constant());
  }

  /** Wrap a value as a constant of this attribute's type. Overridden by the typed attributes. */
  protected toConstant(_value: AttributeValue): ConstantOperation {
    throw new TypeError(`${this.constructor.name} does not support isIn / isNotIn`);
  }

  private _constants(readFrom: readonly AttributeValue[]): ConstantOperation[] {
    const values = readFrom.map(v => (typeof v === 'string' ? this.fromText(v) : v)) as AttributeValue[];
    if (values.some(v => v === null || v === undefined)) throw new TypeError(MISSING_IN_LIST);
    checkListKinds(this, values);
    const constants = values.map(v => this.toConstant(v));
    if (constants.length === 0) throw new Error(EMPTY_LIST);
    return constants;
  }

  /** Filter to rows where this attribute equals any of `values`. */
  isIn(values: readonly AttributeValue[]): InOperation {
    return new InOperation(this.cwj(), this._constants(values));
  }

  /** Filter to rows where this attribute equals none of `values`. Rows with no value are excluded, as in SQL. */
  isNotIn(values: readonly AttributeValue[]): NotInOperation {
    return new NotInOperation(this.cwj(), this._constants(values));
  }

  /**
   * The window of a ranking or offset function. With no `orderBy` the rows are ordered by this column itself, as `ascending` says: a window
   * with no order ties every row, so `rank` would be 1 for all of them.
   */
  private _windowSpec(
    partitionBy?: Attribute | ColumnWithJoin | (Attribute | ColumnWithJoin)[],
    orderBy?: SortOperation | SortOperation[],
    ascending = true,
  ): WindowSpecification {
    if (orderBy === undefined) orderBy = ascending ? this.ascending() : this.descending();
    else if (!ascending) {
      throw new Error('A rank cannot be descending and also have an order of its own: give the direction in the order instead');
    }
    const pbArr = partitionBy === undefined ? [] : Array.isArray(partitionBy) ? partitionBy : [partitionBy];
    const pb = pbArr.map(x => x instanceof Attribute ? x.cwj() : x);
    const ob = orderBy === undefined ? [] : Array.isArray(orderBy) ? orderBy : [orderBy];
    return new WindowSpecification(pb, ob);
  }

  /**
   * Assign a rank to each row within the ordered window.
   *
   * `method` controls tie-breaking (default `'min'`):
   * - `'min'`   — tied rows share the lowest rank; the next rank skips.
   * - `'dense'` — like `'min'` but ranks are contiguous (no gaps).
   * - `'first'` — each row gets a unique sequential integer (no ties).
   * - `'max'`   — only meaningful with `pct: true` (see below).
   *
   * When `pct: true` the result is a relative rank between 0 and 1:
   * - `method: 'min'` (default) → fraction of values strictly below this row (PERCENT_RANK).
   * - `method: 'max'` → fraction of values at or below this row (cumulative distribution).
   *
   * `partitionBy` restarts the ranking within each group of distinct values.
   *
   * Rows are ranked by this column, smallest first, or largest first with `ascending: false`. `orderBy` ranks by something else instead, and
   * then carries its own directions (`ascending: false` with it is an error).
   */
  rank(opts: {
    method?: 'min' | 'dense' | 'first' | 'max';
    pct?: boolean;
    ascending?: boolean;
    partitionBy?: Attribute | ColumnWithJoin | (Attribute | ColumnWithJoin)[];
    orderBy?: SortOperation | SortOperation[];
  } = {}): WindowFunctionOperation {
    const { method = 'min', pct = false, ascending = true, partitionBy, orderBy } = opts;
    let func: WindowFunction;
    let name: string;
    if (pct) {
      if (method === 'max') { func = WindowFunction.CUME_DIST; name = 'Cume Dist'; }
      else { func = WindowFunction.PERCENT_RANK; name = 'Percent Rank'; }
    } else if (method === 'first') { func = WindowFunction.ROW_NUMBER; name = 'Row Number'; }
    else if (method === 'dense') { func = WindowFunction.DENSE_RANK; name = 'Dense Rank'; }
    else { func = WindowFunction.RANK; name = 'Rank'; }
    return new WindowFunctionOperation(null, func, name, undefined, [], this._windowSpec(partitionBy, orderBy, ascending));
  }

  /**
   * Split rows into `buckets` equal-sized quantile bins ordered by `orderBy`.
   * Each row receives a bucket number from 1 (lowest) to `buckets` (highest). Rows are ordered by this column, smallest first, unless
   * `orderBy` says otherwise.
   */
  qcut(buckets: number, opts: {
    partitionBy?: Attribute | ColumnWithJoin | (Attribute | ColumnWithJoin)[];
    orderBy?: SortOperation | SortOperation[];
  } = {}): WindowFunctionOperation {
    return new WindowFunctionOperation(null, WindowFunction.NTILE, 'Quantile', buckets, [],
      this._windowSpec(opts.partitionBy, opts.orderBy));
  }

  /**
   * Return the value of this attribute from `periods` rows earlier (positive) or later (negative)
   * within the ordered window.
   * Rows with no neighbour at the given offset return `null` (or `fillValue` if provided). Rows are ordered by this column, smallest first,
   * unless `orderBy` says otherwise.
   */
  shift(periods = 1, opts: {
    fillValue?: string | number | boolean | Date;
    partitionBy?: Attribute | ColumnWithJoin | (Attribute | ColumnWithJoin)[];
    orderBy?: SortOperation | SortOperation[];
  } = {}): WindowFunctionOperation {
    const extraArgs: (string | number | boolean | Date)[] = opts.fillValue !== undefined ? [opts.fillValue] : [];
    const func = periods >= 0 ? WindowFunction.LAG : WindowFunction.LEAD;
    const label = periods >= 0 ? 'Lag' : 'Lead';
    return new WindowFunctionOperation(
      this.cwj(),
      func,
      label + ' ' + this._displayName,
      Math.abs(periods),
      extraArgs,
      this._windowSpec(opts.partitionBy, opts.orderBy),
    );
  }

  /**
   * Return the first value of this attribute in the window frame.
   * Use `partitionBy` to restart the frame for each group.
   */
  first(opts: {
    partitionBy?: Attribute | ColumnWithJoin | (Attribute | ColumnWithJoin)[];
    orderBy?: SortOperation | SortOperation[];
  } = {}): WindowFunctionOperation {
    return new WindowFunctionOperation(
      this.cwj(),
      WindowFunction.FIRST_VALUE,
      'First ' + this._displayName,
      undefined, [],
      this._windowSpec(opts.partitionBy, opts.orderBy),
    );
  }

  /**
   * Return the last value of this attribute in the window frame.
   * Use `partitionBy` to restart the frame for each group.
   */
  last(opts: {
    partitionBy?: Attribute | ColumnWithJoin | (Attribute | ColumnWithJoin)[];
    orderBy?: SortOperation | SortOperation[];
  } = {}): WindowFunctionOperation {
    return new WindowFunctionOperation(
      this.cwj(),
      WindowFunction.LAST_VALUE,
      'Last ' + this._displayName,
      undefined, [],
      this._windowSpec(opts.partitionBy, opts.orderBy),
    );
  }
}
