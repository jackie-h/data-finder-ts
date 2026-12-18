import { describe, it, beforeAll, afterAll, expect } from 'vitest';
import { DuckDBInstance, DuckDBConnection } from '@duckdb/node-api';
import { registerDuckDb } from './duckdb-runner';
import { ContractualPositionFinder } from './generated_examples/finance/ContractualPositionFinder';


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

