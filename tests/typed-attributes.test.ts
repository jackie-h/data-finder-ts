import { describe, it, expect } from 'vitest';
import { toSql } from '../src/datafinder/sql-generator';
import { DoubleAttribute, StringAttribute, BooleanAttribute, DateAttribute, DateTimeAttribute, DecimalAttribute, IntegerAttribute, VectorAttribute, typedAttribute } from '../src/datafinder/typed-attributes';
import { Column, NoOperation, Table, RelationalOperationElement, ComparisonOperation, ConcatOperation, DateOnly, InOperation, NotInOperation, Operation, IntervalOperation, BooleanAggregateOperation, DateAggregateOperation, DecimalAggregateOperation, DoubleAggregateOperation, IntegerAggregateOperation, StringAggregateOperation, ArithmeticOperation, BooleanConstantOperation, DateConstantOperation, DoubleArithmeticOperation, DecimalArithmeticOperation, DoubleConstantOperation, IntegerArithmeticOperation, IntegerConstantOperation, StringConstantOperation, concat } from '../src/model/relational';
import './generated_examples/finance/AccountFinder';
import './generated_examples/finance/BranchFinder';
import './generated_examples/finance/ContractualPositionFinder';
import './generated_examples/finance/InstrumentFinder';
import { StringFunctionOperation, NumericFunctionOperation, constant, DecimalFunctionOperation, DoubleFunctionOperation, IntegerFunctionOperation } from '../src/datafinder';
import { FinderResult } from '../src/datafinder/runner';
import { TradeFinder } from './generated_examples/finance/TradeFinder';

/** Arithmetic between numeric columns. Arithmetic of aggregates and of functions, and a filter on an expression, are specced in finance and companies. */
describe('arithmetic', () => {
  const a = new DoubleAttribute('A', 'a', 'DOUBLE', new Table('t', []));
  const b = new DoubleAttribute('B', 'b', 'DOUBLE', new Table('t', []));
  const select = (...columns: Parameters<typeof toSql>[2]) =>
    toSql(null, null, columns, new Table('t', [new Column('a', 'DOUBLE', new Table('t', [])), new Column('b', 'DOUBLE', new Table('t', []))]), new NoOperation());
  // the operators, a number on either side, every bracket case (a_column_combined_with_itself_in_a_chain, a_column_divided_by_an_expression_of_itself, ...), a name and a
  // filter on a result are specced (one_column_times_another, a_sum_inside_a_product_needs_brackets, filter_on_arithmetic ...): what is left is here
  describe('the SQL', () => {

    it('is grouped by the other columns when it holds an aggregate', () => {
      expect(select(b, a.sum().dividedBy(a.count())).endsWith('GROUP BY "t0"."b"')).toBe(true);
    });

    it('a function that gives text is not a number', () => {
      const upper = new StringAttribute('Name', 'name', 'VARCHAR', new Table('t', [])).toUpperCase();
      // text has no arithmetic: the compiler refuses it, and so does a call that gets past it
      expect('plus' in upper).toBe(false);
      expect(() => a.plus(upper as never)).toThrow('Arithmetic needs a number on each side, but one side is of type value of another type');
    });

  });
});

/** Comparing a boolean column with another column, and a date column's difference from a datetime. */
describe('comparing with another attribute', () => {
  const table = () => new Table('t', [new Column('I', 'INT')]);
  const sql = (select: RelationalOperationElement, condition: RelationalOperationElement) => toSql(null, null, [select as never], table(), condition);
  type Kind = { left: any; right: any; value: unknown };
  const kinds: Record<string, Kind> = {
    int: { left: new IntegerAttribute('I', 'I', 'INT', new Table('t', [])), right: new IntegerAttribute('J', 'J', 'INT', new Table('t', [])), value: 5 },
    double: { left: new DoubleAttribute('D', 'D', 'DOUBLE', new Table('t', [])), right: new DoubleAttribute('E', 'E', 'DOUBLE', new Table('t', [])), value: 1.5 },
    decimal: { left: new DecimalAttribute('N', 'N', 'DECIMAL', new Table('t', [])), right: new DecimalAttribute('M', 'M', 'DECIMAL', new Table('t', [])), value: 2.5 },
    string: { left: new StringAttribute('S', 'S', 'VARCHAR', new Table('t', [])), right: new StringAttribute('T', 'T', 'VARCHAR', new Table('t', [])), value: 'x' },
    date: { left: new DateAttribute('A', 'A', 'DATE', new Table('t', [])), right: new DateAttribute('B', 'B', 'DATE', new Table('t', [])), value: new Date('2024-01-02') },
    datetime: { left: new DateTimeAttribute('U', 'U', 'TIMESTAMP', new Table('t', [])), right: new DateTimeAttribute('V', 'V', 'TIMESTAMP', new Table('t', [])), value: new Date('2024-01-02T03:04:05Z') },
    boolean: { left: new BooleanAttribute('P', 'P', 'BOOLEAN', new Table('t', [])), right: new BooleanAttribute('Q', 'Q', 'BOOLEAN', new Table('t', [])), value: true },
  };
  describe('comparing an attribute with another attribute', () => {
    // the six comparisons of two columns of each number, date, datetime and text type, and ne of a value of each type, are specced
    // (two_integer_columns_compared, equal_between_two_columns_matches_two_missing_values, a_double_column_is_not_equal_to_a_value ...): a boolean column is not
    it('boolean equality with another attribute', () => {
      const { left, right } = kinds.boolean;
      expect(sql(left, left.eq(right))).toContain(` = "t0"."${right.column().name}"`);
      expect(sql(left, left.ne(right))).toContain(` <> "t0"."${right.column().name}"`);
    });

  });
  // the difference of two date or datetime columns, as days, months, years, hours, minutes and seconds, is specced (the_difference_between_two_date_columns, diff_months ...)
  describe('a date difference with a column', () => {
    it('a date difference with a value has the value as a date', () => {
      const { left: start } = kinds.date;
      expect(toSql(null, null, [start.diffDays(new Date('2024-06-15T00:00:00Z'))], table(), new NoOperation(), [], [], undefined, null, false, undefined, undefined, 'duckdb'))
        .toContain("EXTRACT(DAY FROM (CAST(CAST('2024-06-15 00:00:00' AS DATE) AS TIMESTAMP) - CAST(CAST(t0.A AS DATE) AS TIMESTAMP)))");
    });
  });
});

/**
 * Scalar functions chain, and an expression can be compared like a column. Mirrors the Python specs for
 * chaining functions and filtering on a function of a column.
 */
describe('chained functions', () => {
  const name = new StringAttribute('Name', 'name', 'VARCHAR', new Table('t', []));
  const price = new IntegerAttribute('Price', 'price', 'INT', new Table('t', []));
  const table = new Table('t', [new Column('name', 'VARCHAR', new Table('t', [])), new Column('price', 'INT', new Table('t', []))]);
  const where = (op: ComparisonOperation) => toSql(null, null, [name], table, op).split(' WHERE ')[1];
  describe('functions chain', () => {

    it('a function result is typed by what it gives', () => {
      expect(name.toUpperCase()).toBeInstanceOf(StringFunctionOperation);
      expect(name.length()).toBeInstanceOf(NumericFunctionOperation);
      expect(price.abs()).toBeInstanceOf(NumericFunctionOperation);
    });

  });
  describe('comparing an expression', () => {

    it('compares with another expression, or an attribute', () => {
      expect(where(name.length().gt(price.abs()))).toBe('LENGTH("t0"."name") > ABS("t0"."price")');
      expect(where(name.length().gt(price))).toBe('LENGTH("t0"."name") > "t0"."price"');
    });

    it('escapes a quote in the value', () => {
      expect(where(name.toUpperCase().eq("O'BRIEN"))).toBe(`UPPER("t0"."name") = 'O''BRIEN'`);
    });

  });
});

/** Joining text. The SQL of a join, a flat chain and a quote in a part is specced (concat_*, a_concatenation_*); what is left is the model API and what is refused. */
describe('concat', () => {
  const a = new StringAttribute('A', 'a', 'VARCHAR', new Table('t', []));
  const b = new StringAttribute('B', 'b', 'VARCHAR', new Table('t', []));
  const table = new Table('t', [new Column('a', 'VARCHAR', new Table('t', [])), new Column('b', 'VARCHAR', new Table('t', []))]);
  const select = (...columns: Parameters<typeof toSql>[2]) => toSql(null, null, columns, table, new NoOperation());
  describe('the SQL', () => {

    // a number joined to text is refused (text_joined_with_a_number, a_function_of_text_joined_with_a_number)

    it('is a ConcatOperation that can be named', () => {
      const joined = a.concat('/', b);
      expect(joined).toBeInstanceOf(ConcatOperation);
      expect(select(joined.alias('Both'))).toContain('AS "Both"');
    });
  });
});

/** `isIn` / `isNotIn` on an expression, and comparing a date part, a date difference or a moved date. */
describe('membership and date comparison of an expression', () => {
  const table = new Table('t', [new Column('D', 'DATE'), new Column('T', 'TIMESTAMP'), new Column('N', 'VARCHAR')]);
  const day = new DateAttribute('D', 'D', 'DATE', new Table('t', []));
  const sql = (select: RelationalOperationElement, condition: RelationalOperationElement) => toSql(null, null, [select as never], table, condition);
  describe('isIn and isNotIn on an expression', () => {

    it('needs at least one value', () => {
      expect(() => day.year().isIn([])).toThrow(/at least one value/);
    });
  });
  describe('a date operation is compared as what it gives', () => {

    it('a difference is compared with a number', () => {
      expect(sql(day, day.diffDays(new DateOnly('2020-02-01')).gte(31))).toContain('>= 31');
    });

    it('a moved date is compared with a date', () => {
      expect(sql(day, day.addDays(1).gt(new DateOnly('2020-01-01')))).toContain(`WHERE CAST("t0"."D" + INTERVAL '1 DAY' AS DATE) > '2020-01-01'`);
    });
  });
});

/**
 * isIn / isNotIn filters, against DuckDB and against the GraphQL mock server. Mirrors
 * datafinder_duckdb/tests/test_is_in_e2e.py and the Python companies is_in specs.
 */
describe('isIn and isNotIn', () => {
  const table = new Table('people', [new Column('id', 'INTEGER', new Table('people', [])), new Column('first_name', 'VARCHAR', new Table('people', []))]);
  const id = new IntegerAttribute('Id', 'id', 'INTEGER', new Table('people', []));
  const name = new StringAttribute('First Name', 'first_name', 'VARCHAR', new Table('people', []));
  const where = (op: Operation) => toSql(null, null, [id], table, op).split(' WHERE ')[1];
  describe('SQL rendering', () => {
    // a list of dates for a date or datetime column is specced (a_datetime_column_is_in_a_list_of_dates ...); a text in it is refused, as in Python, whose
    // types refuse a text where a date is meant (a comparison with a single value written as text is still taken)
    it.each([
      ['a list of text', ['2020-01-15', '2020-02-15']],
      ['a text and a Date', ['2020-01-15', new Date('2021-02-03')]],
    ])('refuses a date column tested against %s', (_label, values) => {
      const born = new DateAttribute('Born', 'born', 'DATE', new Table('people', []));
      const moment = new DateTimeAttribute('Moment', 'moment', 'TIMESTAMP', new Table('people', []));
      const message = 'A list of values to test against must be of the type tested, but the value is date or datetime and one in the list is text';
      expect(() => born.isIn(values)).toThrow(message);
      expect(() => born.isNotIn(values)).toThrow(message);
      expect(() => moment.isIn(values)).toThrow(message);
    });

    it('takes a list of dates for a date column', () => {
      const born = new DateAttribute('Born', 'born', 'DATE', new Table('people', []));
      expect(where(born.isIn([new Date('2020-01-15'), new Date('2021-02-03')]))).toBe(`"t0"."born" IN ('2020-01-15', '2021-02-03')`);
    });

    it('is an InOperation / NotInOperation', () => {
      expect(name.isIn(['a'])).toBeInstanceOf(InOperation);
      expect(name.isNotIn(['a'])).toBeInstanceOf(NotInOperation);
    });

  });
});

/** The time between two timestamps is an interval, not a number: compared with an Interval, with a min and a max, and no arithmetic. */
describe('interval', () => {
  const f = new TradeFinder();
  const length = () => f.validTo().minus(f.validFrom());
  describe('its type', () => {
    it('is an IntervalOperation, whose min and max are intervals', () => {
      expect(length()).toBeInstanceOf(IntervalOperation);
      expect(length().min().constructor.name).toBe('IntervalAggregateOperation');
    });

    it('has no arithmetic, sum or average', () => {
      // compile-time checks, never called
      const refused = () => {
        // @ts-expect-error an interval is not a number
        length().plus(1);
        // @ts-expect-error an interval has no sum
        length().sum();
        // @ts-expect-error an interval is compared with an Interval, not a number
        length().gt(5);
        // @ts-expect-error an interval is not compared with text
        length().eq('1 day');
      };
      expect(typeof refused).toBe('function');
    });

  });
});

describe('percentile and quantile', () => {
  const table = new Table('prices', []);
  const price = new DoubleAttribute('Price', 'price', 'DOUBLE', table);
  describe('percentile and quantile', () => {
    it('a quantile method the compiler refuses (the error at run time is specced in company_error)', () => {
      // @ts-expect-error the other methods cannot be written in SQL
      void (() => price.quantile(0.5, { method: 'nearest' }));
    });

  });
});

/**
 * A datetime column compared with a date string, which the library takes as a date literal (Python's types refuse a text there, so no spec says it).
 * A processing date given as a date or as a datetime keeps its precision in the SQL: specced in a_date_as_the_processing_time and the specs next to it.
 */
describe('a datetime column compared with a date', () => {
  const id = new IntegerAttribute('Id', 'id', 'INT', new Table('trades', []));
  describe('DateTimeAttribute compared with a date', () => {
    const attr = new DateTimeAttribute('Start', 'in_z', 'TIMESTAMP', new Table('trades', []));
    const where = (op: ReturnType<typeof attr.eq>) => toSql(null, null, [id], new Table('trades', []), op).split(' WHERE ')[1];

    it('renders a date string as a date literal', () => {
      expect(where(attr.gt('2017-06-11'))).toBe("\"t0\".\"in_z\" > '2017-06-11'");
      expect(where(attr.eq('2017-06-11'))).toBe("\"t0\".\"in_z\" = '2017-06-11'");
    });

  });
});

/** An aggregate has the type of what it gives: a count is an integer, an average a double, a minimum its column's type. */
describe('typed aggregates', () => {
  const t = new Table('t', []);
  const name = new StringAttribute('Name', 'name', 'VARCHAR', t);
  const age = new IntegerAttribute('Age', 'age', 'INT', t);
  const price = new DoubleAttribute('Price', 'price', 'DOUBLE', t);
  const cost = new DecimalAttribute('Cost', 'cost', 'DECIMAL', t);
  const born = new DateAttribute('Born', 'born', 'DATE', t);
  describe('typed aggregates', () => {
    it('the sum, minimum and maximum of a column are its own type', () => {
      expect(age.sum()).toBeInstanceOf(IntegerAggregateOperation);
      expect(price.max()).toBeInstanceOf(DoubleAggregateOperation);
      expect(cost.min()).toBeInstanceOf(DecimalAggregateOperation);
      expect(name.min()).toBeInstanceOf(StringAggregateOperation);
      expect(born.max()).toBeInstanceOf(DateAggregateOperation);
    });

    it('a count is an integer, and an average, standard deviation and variance are doubles', () => {
      for (const column of [name, age, price, cost, born]) {
        expect(column.count()).toBeInstanceOf(IntegerAggregateOperation);
        expect(column.countDistinct()).toBeInstanceOf(IntegerAggregateOperation);
      }
      expect(age.average()).toBeInstanceOf(DoubleAggregateOperation);
      expect(age.std()).toBeInstanceOf(DoubleAggregateOperation);
      expect(cost.var(0)).toBeInstanceOf(DoubleAggregateOperation);
    });

    it('joined text, and the aggregates of an expression, are typed', () => {
      expect(name.join(', ')).toBeInstanceOf(StringAggregateOperation);
      expect(name.length().sum()).toBeInstanceOf(IntegerAggregateOperation);
      expect(price.abs().sum()).toBeInstanceOf(DoubleAggregateOperation);
      expect(age.gt(3).all()).toBeInstanceOf(BooleanAggregateOperation);
      expect(age.gt(3).any()).toBeInstanceOf(BooleanAggregateOperation);
    });

    it('over a window it is the same aggregate', () => {
      expect(age.sum().over([age.cwj()])).toBeInstanceOf(IntegerAggregateOperation);
      expect(price.max().over()).toBeInstanceOf(DoubleAggregateOperation);
    });

    it('what an aggregate is compared with is its type', () => {
      expect(age.sum().gt(10)).toBeDefined();
      expect(age.sum().gt(price.sum())).toBeDefined();
      expect(age.count().gte(2)).toBeDefined();
      expect(name.min().eq('a')).toBeDefined();
      expect(name.join(',').contains('x')).toBeDefined();
      expect(born.max().gt(born)).toBeDefined();
      expect(age.gt(3).all().eq(true)).toBeDefined();
      expect(age.sum().times(2).gt(1)).toBeDefined();
    });

    it('refuses what an aggregate is not', () => {
      // never run: it is only here for the compiler
      const refused = () => {
        // @ts-expect-error the sum of integers is a number
        age.sum().eq('x');
        // @ts-expect-error a count is a number
        name.count().eq('x');
        // @ts-expect-error text has a minimum but no order
        name.min().gt('a');
        // @ts-expect-error a maximum of dates is a date
        born.max().eq(3);
        // @ts-expect-error a number has no pattern
        age.sum().contains('x');
        // @ts-expect-error joined text is not a number
        name.join(',').plus(1);
        // @ts-expect-error a condition is aggregated to a boolean
        age.gt(3).all().eq(1);
        // @ts-expect-error an average is a number
        price.average().eq(name);
      };
      expect(refused).toBeTypeOf('function');
    });
  });
});

/**
 * Arithmetic is typed as SQL types it: `+ - *` of integers is an integer, with a decimal a decimal, with a double a
 * double, and `/` is always a double. A constant has the comparisons, aggregates and arithmetic of its type.
 */
describe('typed arithmetic', () => {
  const t = new Table('t', []);
  const name = new StringAttribute('Name', 'name', 'VARCHAR', t);
  const age = new IntegerAttribute('Age', 'age', 'INT', t);
  const price = new DoubleAttribute('Price', 'price', 'DOUBLE', t);
  const cost = new DecimalAttribute('Cost', 'cost', 'DECIMAL', t);
  describe('typed arithmetic', () => {
    it('integers stay integers', () => {
      expect(age.plus(1)).toBeInstanceOf(IntegerArithmeticOperation);
      expect(age.times(age)).toBeInstanceOf(IntegerArithmeticOperation);
      expect(age.minus(1).times(2).plus(age)).toBeInstanceOf(IntegerArithmeticOperation);
      const typed: ArithmeticOperation<'integer'> = age.plus(1);
      expect(typed.sum()).toBeInstanceOf(IntegerAggregateOperation);
    });

    it('a double, or a fractional number, gives a double', () => {
      expect(age.plus(1.5)).toBeInstanceOf(DoubleArithmeticOperation);
      expect(age.plus(price)).toBeInstanceOf(DoubleArithmeticOperation);
      expect(price.times(2)).toBeInstanceOf(DoubleArithmeticOperation);
      expect(cost.plus(price)).toBeInstanceOf(DoubleArithmeticOperation);
      const typed: ArithmeticOperation<'double'> = age.plus(1.5);
      expect(typed.sum()).toBeInstanceOf(DoubleAggregateOperation);
    });

    it('a decimal stays a decimal, with an integer or a decimal', () => {
      expect(cost.plus(1)).toBeInstanceOf(DecimalArithmeticOperation);
      expect(age.times(cost)).toBeInstanceOf(DecimalArithmeticOperation);
      expect(cost.minus(cost).sum()).toBeInstanceOf(DecimalAggregateOperation);
    });

    it('a division gives a double', () => {
      expect(age.dividedBy(2)).toBeInstanceOf(DoubleArithmeticOperation);
      expect(age.dividedBy(age)).toBeInstanceOf(DoubleArithmeticOperation);
      expect(cost.dividedBy(cost)).toBeInstanceOf(DoubleArithmeticOperation);
    });

    it('a number whose kind is not known gives arithmetic of the kind of the column', () => {
      const n = Number('3') as number;
      const untyped = age.plus(n);
      expect(untyped).toBeInstanceOf(ArithmeticOperation);
      expect(untyped.gt(2)).toBeDefined();
    });

    it('a constant has the comparisons, aggregates and arithmetic of its type', () => {
      expect(constant(1)).toBeInstanceOf(IntegerConstantOperation);
      expect(constant(1.5)).toBeInstanceOf(DoubleConstantOperation);
      expect(constant('x')).toBeInstanceOf(StringConstantOperation);
      expect(constant(true)).toBeInstanceOf(BooleanConstantOperation);
      expect(constant(new DateOnly('2024-01-01'))).toBeInstanceOf(DateConstantOperation);
      expect(constant(100).minus(price)).toBeInstanceOf(DoubleArithmeticOperation);
      expect(constant(100).minus(age)).toBeInstanceOf(IntegerArithmeticOperation);
      expect(constant(1).sum()).toBeInstanceOf(IntegerAggregateOperation);
      expect(constant(1.5).sum()).toBeInstanceOf(DoubleAggregateOperation);
      expect(constant(1).gt(0)).toBeDefined();
      expect(constant('x').eq('y')).toBeDefined();
      expect(constant('x').startsWith('x')).toBeDefined();
      expect(constant(true).eq(false)).toBeDefined();
      expect(constant(new DateOnly('2024-01-01')).lt(new Date())).toBeDefined();
    });

    it('refuses what is not a number, or a comparison across types', () => {
      // never run: it is only here for the compiler
      const refused = () => {
        // @ts-expect-error a literal that is not whole is not an integer
        const a: ArithmeticOperation<'integer'> = age.plus(1.5);
        // @ts-expect-error a division is a double
        const b: ArithmeticOperation<'integer'> = age.dividedBy(2);
        // @ts-expect-error text is not a number
        age.plus(name);
        // @ts-expect-error nor is a boolean
        age.plus(true);
        // @ts-expect-error integer arithmetic is a number
        age.plus(1).eq('x');
        // @ts-expect-error a constant of text has no arithmetic
        constant('x').plus(1);
        // @ts-expect-error nor an order
        constant('x').gt('y');
        // @ts-expect-error a number is not compared with text
        constant(1).eq('x');
        // @ts-expect-error the sum of integer arithmetic is a number
        age.times(2).sum().eq('x');
        return [a, b];
      };
      expect(refused).toBeTypeOf('function');
    });
  });
});

/**
 * What an expression can be compared with is checked by the compiler: the `@ts-expect-error` lines below fail the
 * type check (`npm run build`) if a comparison that makes no sense is ever accepted.
 */
describe('typed comparisons', () => {
  const t = new Table('t', []);
  const name = new StringAttribute('Name', 'name', 'VARCHAR', t);
  const age = new IntegerAttribute('Age', 'age', 'INT', t);
  const price = new DoubleAttribute('Price', 'price', 'DOUBLE', t);
  const cost = new DecimalAttribute('Cost', 'cost', 'DECIMAL', t);
  const born = new DateAttribute('Born', 'born', 'DATE', t);
  describe('typed comparisons', () => {
    it('a column compares with a value or an expression of its own type', () => {
      expect(name.eq('x')).toBeDefined();
      expect(age.eq(age.plus(1))).toBeDefined();
      expect(price.gt(age)).toBeDefined(); // numbers with numbers
      expect(born.lt(born.addDays(1))).toBeDefined();
      expect(born.year().gte(2000)).toBeDefined();
      expect(born.diffDays(new Date('2000-01-01')).lt(30)).toBeDefined();
      expect(age.plus(1).gt(price)).toBeDefined();
      expect(name.eq(concat(name, 'x'))).toBeDefined();
    });

    it('a function gives the type it is typed as', () => {
      expect(name.toUpperCase()).toBeInstanceOf(StringFunctionOperation);
      expect(name.length()).toBeInstanceOf(IntegerFunctionOperation);
      expect(age.abs()).toBeInstanceOf(IntegerFunctionOperation); // an integer stays an integer
      expect(cost.abs()).toBeInstanceOf(DecimalFunctionOperation); // a decimal a decimal
      expect(price.abs()).toBeInstanceOf(DoubleFunctionOperation);
      expect(age.sqrt()).toBeInstanceOf(DoubleFunctionOperation); // a root is a double
      expect(age.power(2)).toBeInstanceOf(IntegerFunctionOperation);
      expect(age.power(-1)).toBeInstanceOf(DoubleFunctionOperation);
      expect(cost.power(2)).toBeInstanceOf(DoubleFunctionOperation);
      expect(age.orElse(0)).toBeInstanceOf(IntegerFunctionOperation);
      expect(name.toUpperCase().eq('X')).toBeDefined();
      expect(name.length().gt(3)).toBeDefined();
      expect(price.round(2).lte(age.abs())).toBeDefined();
      expect(born.orElse('2000-01-01').lt(born)).toBeDefined();
    });

    it('refuses a comparison across types', () => {
      // never run: it is only here for the compiler
      const refused = () => {
      // @ts-expect-error text is not compared with a number
      name.eq(age);
      // @ts-expect-error a number is not compared with text
      age.gt('x');
      // @ts-expect-error a date part is a number
      born.year().eq('2000');
      // @ts-expect-error a date moved is a date
      born.addDays(1).eq(3);
      // @ts-expect-error a difference of dates is a number
      born.diffDays(new Date()).eq(name);
      // @ts-expect-error arithmetic gives a number
      age.times(2).eq('x');
      // @ts-expect-error joined text has no order
      concat(name, 'x').gt('a');
      // @ts-expect-error nor has it a bound
      concat(name, 'x').lte('a');
      // @ts-expect-error isIn takes values of the type
      born.year().isIn(['2000']);
      // @ts-expect-error a text function has no order
      name.toUpperCase().gt('a');
      // @ts-expect-error a length is a number
      name.length().eq('3');
      // @ts-expect-error text is not a number
      name.toUpperCase().plus(1);
      // @ts-expect-error a text function has no numeric functions
      name.toUpperCase().abs();
      // @ts-expect-error a number's default is a number
      age.orElse('none');
      // @ts-expect-error text is not a number, whatever function it went through
      price.eq(name.toLowerCase());
      // @ts-expect-error a root is a number
      age.sqrt().eq('2');
      };
      expect(refused).toBeTypeOf('function');
      expect('gt' in concat(name, 'x')).toBe(false);
    });
  });
});

describe('vector attributes', () => {
  const table = new Table('companies', []);
  const embedding = new VectorAttribute('Embedding', 'embedding', 'VECTOR(3)', table);
  const sql = (dialect: 'postgres' | 'duckdb' | 'databricks', ...columns: never[]) =>
    new FinderResult(null, null, columns, table, new NoOperation()).toSql(dialect);
  describe('a vector attribute', () => {
    it('is the attribute of a VECTOR column, with the length of its vectors', () => {
      const attribute = typedAttribute('embedding', 'VECTOR(1536)', table);
      expect(attribute).toBeInstanceOf(VectorAttribute);
      expect((attribute as VectorAttribute).dimension()).toBe(1536);
      expect(typedAttribute('embedding', 'VECTOR', table)).toBeInstanceOf(VectorAttribute);
      expect((typedAttribute('embedding', 'VECTOR', table) as VectorAttribute).dimension()).toBeUndefined();
    });

    it('is compared by a distance, which is a number', () => {
      expect(embedding.cosineDistance([1, 0, 0]).numberKind()).toBe('double');
      expect(embedding.l2Distance([1, 0, 0]).displayName).toBe('L2 Distance Embedding');
    });

    it('is written for Databricks (PostgreSQL and DuckDB are specced: cosine_distance_of_each_company)', () => {
      const databricks = sql('databricks', embedding.l2Distance([1, 2, 3]) as never);
      expect(databricks).toContain('SQRT(AGGREGATE(ZIP_WITH(t0.embedding, CAST(ARRAY(1.0, 2.0, 3.0) AS ARRAY<FLOAT>)');
      expect(databricks).not.toMatch(/L2_DISTANCE|VECTOR/);
    });
  });
});
