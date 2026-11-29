/**
 * The tables of a suite of `data-finder-specs`: the statements of its `schema.sql` (which first drops what an earlier run made) and the CSV that
 * `suite.json` names for each table, loaded as the Python project's `suite_data.load_duckdb` does. The same files make the tables on DuckDB and on
 * Spark, which spells the types in its own way (`SparkSeedTarget`).
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { loadCsv, specsDir, type SeedTarget } from './spec-harness';

/** The statements of the suite's schema.sql, without the comments. */
export function schemaStatements(suite: string): string[] {
  const text = readFileSync(path.join(specsDir(), suite, 'schema.sql'), 'utf8')
    .split('\n').filter(line => !line.trimStart().startsWith('--')).join('\n');
  return text.split(';').map(s => s.trim()).filter(s => s.length > 0);
}

/** The CSV of each table of the suite, by the name of the table as the mapping reads it. */
export function suiteData(suite: string): Record<string, string> {
  return JSON.parse(readFileSync(path.join(specsDir(), suite, 'suite.json'), 'utf8')).data;
}

/** Create the schemas and tables of the suite, and load each table from its CSV. */
export async function loadSuite(target: SeedTarget, suite: string): Promise<void> {
  const data = suiteData(suite);
  for (const statement of schemaStatements(suite)) {
    await target.run(statement.replace(/VECTOR\((\d+)\)/gi, 'FLOAT[$1]'));
    const table = /^CREATE TABLE\s+(\S+)/i.exec(statement);
    if (table !== null && data[table[1]] !== undefined) await loadCsv(target, table[1], data[table[1]]);
  }
}
