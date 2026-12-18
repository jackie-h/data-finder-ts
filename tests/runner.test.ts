import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { CompanyFinder } from './generated_examples/companies/CompanyFinder';
import { IntegerAttribute, StringAttribute, countAll } from '../src/datafinder';
import { DuckDBInstance, DuckDBConnection } from '@duckdb/node-api';
import { registerDuckDb } from './duckdb-runner';
import { ContractualPositionFinder } from './generated_examples/finance/ContractualPositionFinder';
import { clearRunner, convertInputsAndSelect, FinderResult, exists } from '../src/datafinder/runner';
import { Column, Table, NoOperation, OrderedQuerySpecification } from '../src/model/relational';
import { loadSuite } from './spec-suites';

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
  const TABLE = new Table('accounts', [new Column('ID', 'INT'), new Column('NAME', 'VARCHAR')]);
  const ID = new IntegerAttribute('Id', 'ID', 'INT', TABLE);
  const NAME = new StringAttribute('Name', 'NAME', 'VARCHAR', TABLE);
  const rows = (...columns: (IntegerAttribute | StringAttribute)[]) => new FinderResult(null, null, columns.length > 0 ? columns : [ID, NAME], TABLE, new NoOperation());
  const selects = (result: FinderResult) => (result.toSql().match(/SELECT/g) ?? []).length;
  describe('a step that comes next is folded into the select before it', () => {
    const cases: [string, (r: FinderResult) => FinderResult, string][] = [
      ['order', r => r.orderBy(ID.ascending()), 'ORDER BY "t0"."ID" ASC NULLS FIRST'],
      ['order then limit', r => r.orderBy(ID.ascending()).limit(3), 'ORDER BY "t0"."ID" ASC NULLS FIRST LIMIT 3'],
      ['order then offset then limit', r => r.orderBy(ID.ascending()).offset(1).limit(3), 'ORDER BY "t0"."ID" ASC NULLS FIRST LIMIT 3 OFFSET 1'],
      ['offset then limit', r => r.offset(1).limit(3), 'LIMIT 3 OFFSET 1'],
      ['a limit then a smaller one', r => r.limit(5).limit(2), 'LIMIT 2'],
      ['a limit then a larger one', r => r.limit(2).limit(5), 'LIMIT 2'],
      ['an offset then another', r => r.offset(2).offset(3), 'OFFSET 5'],
      ['distinct then order', r => r.distinct().orderBy(ID.ascending()), 'ORDER BY "t0"."ID" ASC NULLS FIRST'],
    ];
    it.each(cases)('%s', (_label, steps, endsWith) => {
      const result = steps(rows());
      expect(selects(result)).toBe(1);
      expect(result.toSql().endsWith(endsWith)).toBe(true);
    });
  });
  describe('a step that comes before the last one folded is a select over it', () => {
    const cases: [string, (r: FinderResult) => FinderResult][] = [
      ['a limit then an offset', r => r.limit(3).offset(1)],
      ['a limit then an order', r => r.limit(3).orderBy(ID.ascending())],
      ['an offset then an order', r => r.offset(1).orderBy(ID.ascending())],
      ['a limit then distinct', r => r.limit(3).distinct()],
      ['an offset then distinct', r => r.offset(1).distinct()],
    ];
    it.each(cases)('%s', (_label, steps) => {
      expect(selects(steps(rows()))).toBe(2);
    });
  });
  describe('the steps of a query', () => {
    it('distinct after an order by a column it shows is one select', () => {
      const result = rows().orderBy(ID.ascending()).distinct();
      expect(selects(result)).toBe(1);
      expect(result.toSql()).toContain('SELECT DISTINCT');
      expect(result.toSql()).toContain('ORDER BY');
    });

    it('taking then sorting orders the rows taken, and sorting then taking takes the first of the order', () => {
      const takenThenSorted = rows().limit(3).orderBy(ID.descending()).toSql();
      const sortedThenTaken = rows().orderBy(ID.descending()).limit(3).toSql();
      expect(takenThenSorted).toContain('LIMIT 3) AS');
      expect(takenThenSorted.endsWith('ORDER BY "t0"."id" DESC NULLS LAST')).toBe(true);
      expect((sortedThenTaken.match(/SELECT/g) ?? []).length).toBe(1);
      expect(sortedThenTaken.endsWith('ORDER BY "t0"."ID" DESC NULLS LAST LIMIT 3')).toBe(true);
    });

    it('a sort after a limit is of the columns the result shows', () => {
      expect(() => rows(ID).limit(3).orderBy(NAME.ascending())).toThrow(/ordered by the columns of the result/);
      expect(rows(ID, NAME).limit(3).orderBy(NAME.ascending()).toSql().endsWith('ORDER BY "t0"."name" ASC NULLS FIRST')).toBe(true);
    });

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

    it('group by and having come before the steps that follow them', () => {
      expect(() => rows(NAME).distinct().having(countAll().gt(1))).toThrow(/must come before distinct, order, offset and limit/);
    });
  });
});

/** filter, extend and select: each takes a result and returns one that reads from it, as Legend's relation functions. */
describe('relation steps', () => {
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

    it('refuse a column that is not an aggregate, a repeated name and nothing to aggregate', () => {
      expect(() => companies().groupBy(r => r.category).aggregate({ x: r => r.id })).toThrow('not an aggregate');
      expect(() => companies().groupBy(r => r.category).aggregate({ category: r => r.id.count() })).toThrow('named twice');
      expect(() => companies().groupBy(r => r.category).aggregate({})).toThrow('at least one column');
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

    it('takes any condition', () => {
      const sql = left().join(right(), (a, b) => a.a_id.eq(b.b_id).and(a.a_name.ne(b.b_category)), 'inner').toSql('duckdb');
      expect(sql).toContain('ON (t1.a_id = t2.b_id AND');
    });

    it('refuses columns named the same on both sides, an unknown join, and a condition that is not one', () => {
      expect(() => left().join(left(), (a, b) => a.a_id.eq(b.a_id), 'inner')).toThrow('named differently');
      expect(() => left().join(right(), (a, b) => a.a_id.eq(b.b_id), 'cross' as never)).toThrow('is one of');
      expect(() => left().join(right(), 5 as never, 'inner')).toThrow(TypeError);
      expect(() => left().join(right(), () => 5 as never, 'inner')).toThrow('gives a comparison');
    });
  });
  describe('join of two results against DuckDB', () => {
    let instance: DuckDBInstance;
    let conn: DuckDBConnection;
    beforeAll(async () => {
      instance = await DuckDBInstance.create(':memory:');
      conn = await instance.connect();
      registerDuckDb(conn);
      await loadSuite(conn, 'companies');
    });
    afterAll(() => { clearRunner(); conn.disconnectSync(); instance.closeSync(); });

    const left = () => f.findAll([f.id().alias('a_id'), f.name().alias('a_name')], f.id().lt(4));
    const right = () => f.findAll([f.id().alias('b_id'), f.category().alias('b_category')], f.id().gt(2));

    it('a join can be joined again and filtered', async () => {
      const third = f.findAll([f.id().alias('c_id')]);
      const rows = left().join(right(), (a, b) => a.a_id.eq(b.b_id), 'left').join(third, (ab, c) => ab.a_id.eq(c.c_id), 'inner')
        .filter(r => r.b_id.isNotNull()).select('a_id');
      expect(await rows.toRows()).toEqual([[3]]);
    });
  });
  describe('exists on a result', () => {
    let instance: DuckDBInstance;
    let conn: DuckDBConnection;
    beforeAll(async () => {
      instance = await DuckDBInstance.create(':memory:');
      conn = await instance.connect();
      registerDuckDb(conn);
      await loadSuite(conn, 'companies');
    });
    afterAll(() => { clearRunner(); conn.disconnectSync(); instance.closeSync(); });

    const all = () => f.findAll([f.id().alias('id'), f.category().alias('category')]);

    it('combines with and / or, and a result can be tested against itself', async () => {
      const both = all().filter(r => exists(all(), o => o.category.eq(r.category).and(o.id.ne(r.id))).and(r.id.gt(1))).select('id');
      expect(await both.orderBy(both.column('id').ascending()).toRows()).toEqual([[3], [4], [5]]);
    });

    it('is refused without a function of a row, or a comparison', () => {
      expect(() => exists(all(), 5 as never)).toThrow(TypeError);
      expect(() => exists(all(), () => 5 as never)).toThrow('gives a comparison');
    });
  });
});
