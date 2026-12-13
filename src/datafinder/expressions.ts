/** Expressions that are not a column of a finder: values to select next to the columns. */
import {
  BooleanConstantOperation,
  CountAllOperation,
  ConstantOperation,
  CurrentDateOperation,
  CurrentTimestampOperation,
  DateTruncOperation,
  DayOfWeek,
  RecentDayOfWeekOperation,
  DateConstantOperation,
  DateOnly,
  DateTimeConstantOperation,
  DoubleConstantOperation,
  IntegerConstantOperation,
  Interval,
  IntervalConstantOperation,
  NumericConstantOperation,
  StringConstantOperation,
} from '../model/relational';
import './scalar-functions'; // a constant has the functions of its type
import './date-functions';

/**
 * A fixed value as a column: `f.findAll(null, null, [f.name(), constant('EU').alias('Region')])`.
 * A number is an integer constant or a float one, which takes part in arithmetic: `constant(100).minus(f.price())`.
 * A whole-number literal is an integer and a fractional one a float, as `1` and `1.0` are the same number in JavaScript.
 * A `DateOnly` is a date, any other `Date` a timestamp and an `Interval` a length of time. It is named "Constant" unless `alias` gives it a name.
 */
/**
 * A number that is a double, which a whole-number literal cannot say in JavaScript: `double(5)` is written `5.0`, where `5` is the integer 5,
 * as Python's `5.0` and `5` are: `f.price().times(double(2))`, `f.price().gt(double(250))`.
 */
export function double(value: number): DoubleConstantOperation {
  if (!Number.isFinite(value)) throw new RangeError('A double is a finite number');
  return new DoubleConstantOperation(value);
}

export function constant<N extends number>(value: N): number extends N
  ? IntegerConstantOperation | DoubleConstantOperation
  : `${N}` extends `${bigint}` ? IntegerConstantOperation : DoubleConstantOperation;
export function constant(value: string): StringConstantOperation;
export function constant(value: boolean): BooleanConstantOperation;
export function constant(value: DateOnly): DateConstantOperation;
export function constant(value: Date): DateTimeConstantOperation;
export function constant(value: Interval): IntervalConstantOperation;
export function constant(value: boolean | string | Date): ConstantOperation;
export function constant(value: boolean | number | string | Date | Interval): ConstantOperation;
export function constant(value: boolean | number | string | Date | Interval): ConstantOperation {
  if (typeof value === 'boolean') return new BooleanConstantOperation(value);
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Number.isInteger(value) ? new IntegerConstantOperation(value) : new DoubleConstantOperation(value);
  }
  if (typeof value === 'number') throw new RangeError('A number in a query must be finite, not NaN or infinity');
  if (typeof value === 'string') return new StringConstantOperation(value);
  if (value instanceof DateOnly) return new DateConstantOperation(value); // before Date: DateOnly is a Date
  if (value instanceof Date) return new DateTimeConstantOperation(value);
  if (value instanceof Interval) return new IntervalConstantOperation(value);
  throw new TypeError(`A constant column holds a boolean, a finite number, a string, a date or an interval, not ${value === null ? 'null' : typeof value}`);
}

/**
 * The number of rows in the group, `COUNT(*)`: `f.findAll(null, null, [f.category(), countAll()]).groupBy(f.category())`.
 * Unlike `count()` of a column it also counts rows where that column is missing.
 */
export function countAll(): CountAllOperation {
  return new CountAllOperation('');
}

/** The date of the day the query runs, to compare a date with or to work out another date from: `f.tradeDate().lt(today())`. */
export function today(): CurrentDateOperation {
  return new CurrentDateOperation();
}

/** The time the query runs: `f.settledAt().lt(now())`. */
export function now(): CurrentTimestampOperation {
  return new CurrentTimestampOperation();
}

/** The first day of the month that today is in. */
export function firstDayOfThisMonth(): DateTruncOperation {
  return today().firstDayOfMonth();
}

/** The first day of the quarter that today is in. */
export function firstDayOfThisQuarter(): DateTruncOperation {
  return today().firstDayOfQuarter();
}

/** The first day of the year that today is in. */
export function firstDayOfThisYear(): DateTruncOperation {
  return today().firstDayOfYear();
}

/** The date of `day` on or before today. */
export function mostRecentDayOfWeek(day: DayOfWeek): RecentDayOfWeekOperation {
  return today().mostRecentDayOfWeek(day);
}

/** The date of `day` before today: a week ago, if today is that day. */
export function previousDayOfWeek(day: DayOfWeek): RecentDayOfWeekOperation {
  return today().previousDayOfWeek(day);
}
