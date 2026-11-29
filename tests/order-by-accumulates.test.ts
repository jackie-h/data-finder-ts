/** Chained orderBy calls accumulate: the latest call's sorts are primary and earlier ones break their ties. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { DuckDBInstance, DuckDBConnection } from '@duckdb/node-api';
import { registerDuckDb } from './duckdb-runner';
import { loadSuite } from './spec-suites';
import { CompanyFinder } from './generated_examples/companies/CompanyFinder';
import { FinderResult, convertInputsAndSelect } from '../src/datafinder/runner';
import { StringAttribute } from '../src/datafinder/typed-attributes';
import { Column, JoinOperation, JoinKind, JoinTreeNodeOperation, NoOperation, SortDirection, Table } from '../src/model/relational';

const result = () => convertInputsAndSelect(null, null, [], new Table('t', []), new NoOperation());
const orderOf = (r: FinderResult) => (r.query().orderBy as unknown as { column: { column: { name: string } }; direction: SortDirection }[])
  .map(s => [s.column.column.name, s.direction]);
const [a, b, c] = ['a', 'b', 'c'].map(n => new StringAttribute(n.toUpperCase(), n, 'VARCHAR', new Table('t', [])));

describe('orderBy accumulates', () => {
  it('makes the later call primary', () => {
    expect(orderOf(result().orderBy(a.ascending()).orderBy(b.descending())))
      .toEqual([['b', SortDirection.DESC], ['a', SortDirection.ASC]]);
  });

  it('keeps the order within one call', () => {
    expect(orderOf(result().orderBy(a.ascending(), b.descending())))
      .toEqual([['a', SortDirection.ASC], ['b', SortDirection.DESC]]);
  });

  it('runs three calls newest first', () => {
    expect(orderOf(result().orderBy(a.ascending()).orderBy(b.ascending()).orderBy(c.ascending())).map(([n]) => n))
      .toEqual(['c', 'b', 'a']);
  });

  it('replaces the earlier direction when a column is sorted again', () => {
    expect(orderOf(result().orderBy(a.ascending(), b.ascending()).orderBy(a.descending())))
      .toEqual([['a', SortDirection.DESC], ['b', SortDirection.ASC]]);
  });

  it('treats the same column reached through a join as a different sort', () => {
    const join = JoinOperation.onKeys('Other', new Table('other', []), new Column('fk', 'INT', new Table('t', [])), new Column('id', 'INT', new Table('other', [])), JoinKind.LEFT);
    const joined = new StringAttribute('Other Name', 'name', 'VARCHAR', new Table('other', []), new JoinTreeNodeOperation(join));
    const own = new StringAttribute('Name', 'name', 'VARCHAR', new Table('t', []));
    expect(orderOf(result().orderBy(own.ascending()).orderBy(joined.ascending()))).toHaveLength(2);
  });

  it('means no ordering when never called', () => {
    expect(orderOf(result())).toEqual([]);
  });
});

describe('against DuckDB', () => {
  let instance: DuckDBInstance;
  let conn: DuckDBConnection;

  beforeAll(async () => {
    instance = await DuckDBInstance.create(':memory:');
    conn = await instance.connect();
    registerDuckDb(conn);
    await loadSuite(conn, 'companies');
  });
  afterAll(() => { conn.disconnectSync(); instance.closeSync(); });

  it('sorts by category, then name', async () => {
    const f = new CompanyFinder();
    const chained = await f.findAll([f.name(), f.category()])
      .orderBy(f.name().ascending()).orderBy(f.category().ascending()).toRows();
    const single = await f.findAll([f.name(), f.category()])
      .orderBy(f.category().ascending(), f.name().ascending()).toRows();
    expect(chained).toEqual(single);
  });
});
