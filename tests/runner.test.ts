import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { CompanyFinder } from './generated_examples/companies/CompanyFinder';
import { IntegerAttribute, StringAttribute } from '../src/datafinder';
import { DuckDBInstance, DuckDBConnection } from '@duckdb/node-api';
import { registerDuckDb } from './duckdb-runner';
import { ContractualPositionFinder } from './generated_examples/finance/ContractualPositionFinder';
import { convertInputsAndSelect, FinderResult } from '../src/datafinder/runner';
import { Column, Table, NoOperation, OrderedQuerySpecification } from '../src/model/relational';

/** concatenate: UNION and UNION ALL of two results, as a result that can be ordered, limited and concatenated again. */
describe('concatenate', () => {
  const f = new CompanyFinder();
  describe('the columns', () => {
    it('are named as alias() names them, or by the display name in snake_case', () => {
      expect(f.findAll([f.name().alias('theName'), f.category()]).columnNames()).toEqual(['theName', 'category']);
    });

    it('come with the type of what they hold', () => {
      const rows = f.findAll([f.id(), f.name()]);
      expect(rows.column('id')).toBeInstanceOf(IntegerAttribute);
      expect(rows.column('name')).toBeInstanceOf(StringAttribute);
    });

  });
});

describe('date range', () => {
  let conn: DuckDBConnection;
  let instance: DuckDBInstance;
  let cpf: ContractualPositionFinder;
  beforeAll(async () => {
    instance = await DuckDBInstance.create(':memory:');
    conn = await instance.connect();
    registerDuckDb(conn);
    await conn.run('CREATE SCHEMA trading');
    await conn.run('CREATE TABLE trading.contractualposition(DATE DATE, QUANTITY DOUBLE, NPV DOUBLE, in_z TIMESTAMP, out_z TIMESTAMP)');
    await conn.run("INSERT INTO trading.contractualposition VALUES ('2023-01-15', 100.0, 500.0, '2023-01-15', '9999-12-31 23:59:59')");
    await conn.run("INSERT INTO trading.contractualposition VALUES ('2023-01-15', 90.0, 450.0, '2023-01-10', '2023-01-15')");
    await conn.run("INSERT INTO trading.contractualposition VALUES ('2023-01-16', 200.0, 1000.0, '2023-01-16', '9999-12-31 23:59:59')");
    cpf = new ContractualPositionFinder();
  });
  afterAll(() => {
    conn.disconnectSync();
    instance.closeSync();
  });
  // the range of a date, both endpoints and a range before the data are specced (range_jan15_jan16, range_jan15_only, range_before_data)
  describe('findForDateRange (business date + processing)', () => {
    it('applies the processing time as a point-in-time filter', async () => {
      const rows = await cpf
        .findForDateRange('2023-01-15', '2023-01-16', '2023-01-12 12:00:00', [cpf.quantity()])
        .toRows();
      expect(rows).toEqual([[90]]);
    });

    // a range with no start, no end or dates in another format are specced (a_date_range_with_no_start ...)
    it('a table with a processing time needs one', () => {
      expect(() => cpf.findForDateRange('2023-01-15', '2023-01-16', null as never, [cpf.quantity()])).toThrow(/needs a processing time/);
    });
  });
});

/** distinct() returns each row once. Mirrors TestDistinct in the Python project and its companies specs. */
describe('distinct', () => {
  describe('the SQL', () => {
    const attr = new IntegerAttribute('Id', 'id', 'INT', new Table('t', []));
    const table = new Table('t', [new Column('id', 'INT', new Table('t', []))]);

    it('is requested on a result, which a step leaves as it was', () => {
      const result = convertInputsAndSelect(null, null, [attr], table);
      expect(result.toSql()).not.toContain('DISTINCT');
      const distinct = result.distinct();
      expect(distinct).not.toBe(result);   // a step gives a result of its own
      expect(result.toSql()).not.toContain('DISTINCT');
      expect(distinct.toSql()).toContain('SELECT DISTINCT');
    });
  });
});

// Port of Python's test_query_steps: the steps written after a query (order, offset, limit, distinct) in the order they were written. A step
// that comes next in a SELECT's order is folded into the SELECT before it, and one that comes before is a SELECT over it.
describe('query steps', () => {
  // the steps in each order (a limit then a smaller one, an offset after an offset, a limit then an offset, an order, a distinct), what is folded into one select and what is a
  // select over another, a sort after a limit, and a having after them are specced (company: a_limit_after_a_larger_limit_keeps_the_smaller ...; company_error: a_having_after_*)
  const TABLE = new Table('accounts', [new Column('ID', 'INT'), new Column('NAME', 'VARCHAR')]);
  const ID = new IntegerAttribute('Id', 'ID', 'INT', TABLE);
  const NAME = new StringAttribute('Name', 'NAME', 'VARCHAR', TABLE);
  const rows = (...columns: (IntegerAttribute | StringAttribute)[]) => new FinderResult(null, null, columns.length > 0 ? columns : [ID, NAME], TABLE, new NoOperation());
  describe('the steps of a query', () => {
    it('a step leaves the result it is written after as it was', () => {
      const base = rows();
      base.orderBy(ID.ascending()).limit(2);
      expect(base.toSql()).toBe('SELECT "t0"."ID" AS "Id", "t0"."NAME" AS "Name" FROM "accounts" AS "t0"');
      expect(base.limit(1).toSql().endsWith('LIMIT 1')).toBe(true);
      expect(base.limit(2).toSql().endsWith('LIMIT 2')).toBe(true);
    });

    it('a result is a query specification, and a step gives another', () => {
      const base = rows();
      const taken = base.orderBy(ID.ascending()).limit(3);
      expect(base.query()).toBeInstanceOf(OrderedQuerySpecification);
      expect(taken.query()).toBeInstanceOf(OrderedQuerySpecification);
      expect(taken.query()).not.toBe(base.query());
      expect(taken.query().limit).toBe(3);
      expect(taken.query().orderBy.map(s => s.direction)).toEqual(['ASC']);
    });

    it('the SQL of a result is the same each time it is asked for', () => {
      const result = rows().limit(3).orderBy(ID.descending());
      expect(result.toSql()).toBe(result.toSql());
    });

  });
});

/** filter, extend and select: each takes a result and returns one that reads from it, as Legend's relation functions. */
describe('relation steps', () => {
  // the joins of a join and a filter after one, `exists` against its own result and with and / or are specced too (trade_group_by: join_of_a_join_then_a_filter_on_the_right_side,
  // exists_and_a_condition_on_the_row, exists_of_a_result_against_itself ...)
  // the rows and the SQL of filter, extend, select, groupBy, aggregate, the four joins and exists / not_exists are specced (orgchart: a_filter_of_a_result_is_in_its_select,
  // a_filter_of_a_filter_is_one_where ...; trade_group_by: chain_*, join_inner/left/right/full_*, exists_keeps_the_rows_that_have_a_match, not_exists_*): what is here is the
  // API of a result, its errors, and a join of a join, a join on a compound condition and an exists combined with and, which no spec has
  const f = new CompanyFinder();
  const companies = () => f.findAll([f.id(), f.name().alias('company'), f.category()]);
  describe('the columns', () => {
    it('extend adds named columns, select keeps some', () => {
      const rows = companies().extend({ double: r => r.id.times(2) }).select('company', 'double');
      expect(rows.columnNames()).toEqual(['company', 'double']);
    });

    it('a row is read, not changed', () => {
      expect(() => companies().filter(r => { r.id = 1; return r.id.gt(1); })).toThrow('A row is read, not changed');
    });

    it('a step is a function of a row', () => {
      expect(() => companies().filter(f.id().gt(1) as never)).toThrow(TypeError);
      expect(() => companies().extend({ x: 1 as never })).toThrow(TypeError);
    });
  });
  describe('groupBy and aggregate on a result', () => {
    const byCategory = () => companies().groupBy(r => r.category).aggregate({ n: r => r.id.count(), top: r => r.id.max() });

    it('are the keys and an aggregate for each group', () => {
      expect(byCategory().columnNames()).toEqual(['category', 'n', 'top']);
      expect(byCategory().toSql('duckdb')).toContain('GROUP BY t0.category');
    });

    it('take several keys, or an expression named with alias', () => {
      expect(companies().groupBy(r => [r.category, r.company]).aggregate({ n: r => r.id.count() }).columnNames()).toEqual(['category', 'company', 'n']);
      expect(() => companies().groupBy(r => r.id.plus(1) as never)).toThrow('named with alias');
    });

    it('are not mixed with finder attributes', () => {
      expect(() => (companies().groupBy as (...a: unknown[]) => unknown)(f.category(), (r: Record<string, unknown>) => r.id)).toThrow('not both');
    });

    it('an aggregate in arithmetic is an aggregate', () => {
      expect(companies().aggregate({ avg: r => r.id.sum().dividedBy(5) }).columnNames()).toEqual(['avg']);
    });
  });
  describe('join of two results', () => {
    const left = () => f.findAll([f.id().alias('a_id'), f.name().alias('a_name')]);
    const right = () => f.findAll([f.id().alias('b_id'), f.category().alias('b_category')], f.id().gt(2));

    it('shows the columns of both sides', () => {
      expect(left().join(right(), (a, b) => a.a_id.eq(b.b_id), 'inner').columnNames()).toEqual(['a_id', 'a_name', 'b_id', 'b_category']);
    });

    // the columns named alike on both sides, an unknown join, a condition that is not a comparison and a compound condition are specced (company_error:
    // a_join_of_results_with_a_column_of_the_same_name ...; trade_group_by: join_on_two_comparisons_one_of_them_not_equal): what is here is a condition that is not a function
    it('refuses a condition that is not a function of a row', () => {
      expect(() => left().join(right(), 5 as never, 'inner')).toThrow(TypeError);
    });
  });
});
