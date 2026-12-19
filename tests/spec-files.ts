/**
 * What a spec of `data-finder-specs` expects, read from its files as the Python project reads them (`spec_files`, `typed_csv`): the
 * `<name>.json` (the checks, the skips per backend, `approximate`), the `<name>.csv` (the columns, their types and the rows) and the
 * `<name>.sql` of the DuckDB SQL package (the whole SQL the finder writes).
 */
import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { Interval } from '../src/model/relational';
import { specsDir, sqlDir, sparkSqlDir, postgresSqlDir, ts, type Expectation } from './spec-harness';

/** Result labels that follow the TypeScript method name where it deliberately differs from Python's (`strip` is `trim`, `fill_null` is `orElse`). */
const LABELS: Record<string, Record<string, string>> = {
  strip: { 'Strip Name': 'Trim Name' },
  lstrip: { 'Lstrip Name': 'Trim Start Name' },
  rstrip: { 'Rstrip Name': 'Trim End Name' },
  fill_null_replaces_a_missing_manager: { 'Fill Null Manager Name': 'Or Else Manager Name' },
  fill_null_leaves_a_value_that_is_there: { 'Fill Null Name': 'Or Else Name' },
};

interface Cell { text: string; quoted: boolean }

/** The rows of a CSV, each cell with whether it was quoted: a missing value is an empty cell with no quotes, and `""` is the empty string. */
export function parseCsv(text: string): Cell[][] {
  const rows: Cell[][] = [];
  let row: Cell[] = [];
  let cell = '';
  let quoted = false;
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else inQuotes = false;
      } else cell += c;
    } else if (c === '"') { inQuotes = true; quoted = true; }
    else if (c === ',') { row.push({ text: cell, quoted }); cell = ''; quoted = false; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push({ text: cell, quoted });
      rows.push(row);
      row = []; cell = ''; quoted = false;
    } else cell += c;
  }
  if (cell !== '' || quoted || row.length > 0) { row.push({ text: cell, quoted }); rows.push(row); }
  return rows;
}

const DURATION = /^(-?)P(\d+)D(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)(?:\.(\d+))?S)?)?$/;

/** An ISO 8601 duration of days, hours, minutes and seconds, as an `Interval`. */
function duration(text: string): Interval {
  const match = DURATION.exec(text);
  if (match === null) throw new Error(`An interval is an ISO 8601 duration of days, hours, minutes and seconds, not '${text}'`);
  const [, sign, days, hours, minutes, seconds, fraction] = match;
  const total = (((Number(days) * 24 + Number(hours ?? 0)) * 60 + Number(minutes ?? 0)) * 60 + Number(seconds ?? 0)) * 1000
    + Number((fraction ?? '0').padEnd(6, '0')) / 1000;
  return new Interval(sign === '-' ? -total : total);
}

/** One cell as a value of its type, in the names of the model: `Integer`, `Double`, `String[0..1]`, `Date`, ... */
function value({ text, quoted }: Cell, type: string): unknown {
  const base = type.replace('[0..1]', '');
  // an empty cell with no quotes is a missing value whatever the type says, as Python's typed_csv reads it
  if (text === '' && !quoted) return null;
  switch (base) {
    case 'Integer': return Number.parseInt(text, 10);
    case 'Double': case 'Float': case 'Decimal': return Number(text);
    case 'String': return text;
    case 'Boolean': return text.toLowerCase() === 'true';
    case 'Date': case 'DateTime': return ts(text);
    case 'Interval': return duration(text);
    case 'Vector': return JSON.parse(text);
    default: throw new Error(`A result column of type ${type}`);
  }
}

/** The names of the columns and the rows of a typed CSV. */
export function readResult(file: string, labels: Record<string, string> = {}): { columns: string[]; rows: unknown[][] } {
  const [names, types, ...rows] = parseCsv(readFileSync(file, 'utf8'));
  return {
    columns: names.map(({ text }) => labels[text] ?? text),
    rows: rows.map(row => row.map((cell, i) => value(cell, types[i].text))),
  };
}

interface SpecJson {
  result?: string;
  /** A spec of an error: the query is refused, with an error of this kind (`value` or `type`) and message. */
  error?: { kind: string; message: string };
  sql_contains?: Record<string, string>;
  sql_not_contains?: Record<string, string>;
  skip?: Record<string, string>;
  approximate?: boolean;
  order_by?: string[];
  /** For a view: its columns are commented with the descriptions of their properties. */
  comments?: boolean;
}

/** The expectation of the spec `<suite>/<group>/<name>`, from its files, and `extra` (what the port adds, such as a `skip` for a feature it lacks). */
export function specExpectation(suite: string, group: string, name: string, extra: Partial<Expectation> = {}): Expectation {
  const dir = path.join(specsDir(), suite, group);
  const spec: SpecJson = JSON.parse(readFileSync(path.join(dir, `${name}.json`), 'utf8'));
  const labels = LABELS[name] ?? {};
  const { columns, rows } = spec.result === undefined || spec.error !== undefined ? { columns: [], rows: [] } : readResult(path.join(dir, spec.result), labels);
  const expected: Expectation = { columns, rows };
  if (spec.error !== undefined) expected.error = spec.error;
  const sqlFile = path.join(sqlDir(), suite, group, `${name}.sql`);
  if (existsSync(sqlFile)) {
    let sql = readFileSync(sqlFile, 'utf8').trim();
    // the label a column has in Python is the one the file has, and the one TypeScript writes is what its method is named
    for (const [from, to] of Object.entries(labels)) sql = sql.replaceAll(`"${from}"`, `"${to}"`);
    expected.sql = sql;
  }
  const sparkFile = path.join(sparkSqlDir(), suite, group, `${name}.sql`);
  if (existsSync(sparkFile)) {
    let sql = readFileSync(sparkFile, 'utf8').trim();
    for (const [from, to] of Object.entries(labels)) sql = sql.replaceAll(`\`${from}\``, `\`${to}\``);
    expected.sparkSql = sql;
  }
  const postgresFile = path.join(postgresSqlDir(), suite, group, `${name}.sql`);
  if (existsSync(postgresFile)) {
    let sql = readFileSync(postgresFile, 'utf8').trim();
    for (const [from, to] of Object.entries(labels)) sql = sql.replaceAll(`"${from}"`, `"${to}"`);
    expected.postgresSql = sql;
  }
  if (spec.sql_contains?.duckdb !== undefined) expected.sqlContains = spec.sql_contains.duckdb;
  if (spec.sql_not_contains?.duckdb !== undefined) expected.unexpectedSql = spec.sql_not_contains.duckdb;
  if (spec.skip?.graphql !== undefined) expected.skipGraphql = spec.skip.graphql;
  if (spec.skip?.duckdb !== undefined) expected.skipDuckdb = spec.skip.duckdb;
  if (spec.skip?.spark !== undefined) expected.skipSpark = spec.skip.spark;
  if (spec.comments === true) expected.comments = true;
  if (spec.order_by !== undefined) expected.orderBy = spec.order_by;
  if (spec.approximate === true) expected.approximate = true;
  return { ...expected, ...extra };
}
