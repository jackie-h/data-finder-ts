/** A constant has the functions a column of its type has: `constant('Hello').length()`, `constant(16).sqrt()`. The SQL of each is specced (text_constant_*, integer_constant_functions, date_constant_*, ...): here is the type each gives. */
import { describe, expect, it } from 'vitest';
import { constant } from '../src/datafinder';
import {
  DateArithmeticOperation, DateDiffOperation, DateExtractOperation, DateOnly, DateTruncOperation,
} from '../src/model/relational';
import {
  DoubleFunctionOperation, IntegerFunctionOperation, StringFunctionOperation,
} from '../src/datafinder';

describe('functions of a constant', () => {
  it('text', () => {
    expect(constant('Hello').toUpperCase()).toBeInstanceOf(StringFunctionOperation);
    expect(constant('Hello').length()).toBeInstanceOf(IntegerFunctionOperation);
  });

  it('a number keeps its kind, or gives a double, as a column does', () => {
    expect(constant(16).sqrt()).toBeInstanceOf(DoubleFunctionOperation);
    expect(constant(-3).abs()).toBeInstanceOf(IntegerFunctionOperation);
    expect(constant(-3.5).abs()).toBeInstanceOf(DoubleFunctionOperation);
    expect(constant(2).power(3)).toBeInstanceOf(IntegerFunctionOperation); // an integer to a whole power
    expect(constant(2.5).power(2)).toBeInstanceOf(DoubleFunctionOperation);
  });

  it('a function of a constant has the type of a function of a column', () => {
    expect(constant('Hello').length().sum()).toBeDefined();
    expect(constant('Hello').length().gt(3)).toBeDefined();
    expect(constant('Hello').toUpperCase().eq('HELLO')).toBeDefined();
    expect(constant(16).sqrt().times(2)).toBeDefined();
  });

  it('dates', () => {
    const day = constant(new DateOnly('2024-01-31'));
    expect(day.year()).toBeInstanceOf(DateExtractOperation);
    expect(day.addDays(1)).toBeInstanceOf(DateArithmeticOperation);
    expect(day.firstDayOfMonth()).toBeInstanceOf(DateTruncOperation);
    expect(day.diffDays(new Date('2024-03-01'))).toBeInstanceOf(DateDiffOperation);
  });

  it('timestamps have hours, minutes and seconds', () => {
    const moment = constant(new Date('2024-01-31T08:55:10Z'));
    expect(moment.hour()).toBeInstanceOf(DateExtractOperation);
    expect(moment.addMinutes(5)).toBeInstanceOf(DateArithmeticOperation);
    expect(moment.diffSeconds(new Date('2024-01-31T09:00:00Z'))).toBeInstanceOf(DateDiffOperation);
  });

  it('refuses a function the type does not have', () => {
    // never run: it is only here for the compiler
    const refused = () => {
      // @ts-expect-error a number is not text
      constant(1).toUpperCase();
      // @ts-expect-error text is not a number
      constant('x').sqrt();
      // @ts-expect-error a boolean has no functions
      constant(true).toUpperCase();
      // @ts-expect-error a date has no hours
      constant(new DateOnly('2024-01-31')).hour();
    };
    expect(refused).toBeTypeOf('function');
  });
});
