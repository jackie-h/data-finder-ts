import { describe, it, beforeAll, afterAll, expect } from 'vitest';
import { DuckDBInstance, DuckDBConnection } from '@duckdb/node-api';
import { registerDuckDb } from './duckdb-runner';
import { ContractualPositionFinder } from './generated_examples/finance/ContractualPositionFinder';

const AT = '2023-12-01 12:00:00';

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

describe('findForDateRange (business date + processing)', () => {
  it('returns every position in the range', async () => {
    const rows = await cpf
      .findForDateRange('2023-01-15', '2023-01-16', AT, [cpf.quantity()])
      .orderBy(cpf.quantity().ascending())
      .toRows();
    expect(rows).toEqual([[100], [200]]);
  });

  it('includes both range endpoints', async () => {
    const rows = await cpf.findForDateRange('2023-01-15', '2023-01-15', AT, [cpf.quantity()]).toRows();
    expect(rows).toEqual([[100]]);
  });

  it('returns nothing when the range precedes the data', async () => {
    const rows = await cpf.findForDateRange('2023-01-01', '2023-01-14', AT, [cpf.quantity()]).toRows();
    expect(rows).toEqual([]);
  });

  it('applies the processing time as a point-in-time filter', async () => {
    const rows = await cpf
      .findForDateRange('2023-01-15', '2023-01-16', '2023-01-12 12:00:00', [cpf.quantity()])
      .toRows();
    expect(rows).toEqual([[90]]);
  });


  it('rejects missing arguments', () => {
    expect(() => cpf.findForDateRange(null as never, '2023-01-16', AT, [cpf.quantity()])).toThrow(/businessDateFrom/);
    expect(() => cpf.findForDateRange('2023-01-15', null as never, AT, [cpf.quantity()])).toThrow(/businessDateTo/);
    expect(() => cpf.findForDateRange('2023-01-15', '2023-01-16', null as never, [cpf.quantity()])).toThrow(/processingTime/);
  });
});

