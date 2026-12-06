/**
 * DuckDB: the Postgres the generator writes, translated as Python's `sql_for_dialect` does with sqlglot (here the Rust port, polyglot), and then
 * spelled as sqlglot spells DuckDB where polyglot does not yet, which is what `data-finder-specs-sql-duckdb` holds for every spec.
 *
 * The spelling is done on the tokens of the translated SQL, so a string that holds `NULLS LAST` is never touched.
 */
import { Dialect, tokenize, transpile } from '@polyglot-sql/sdk';
import type { SqlDialect } from '../dialect';
import { POSTGRES } from './postgres';

/** A change of the SQL text: the characters from `start` to `end` are `text` (an insertion has `start === end`). */
interface Edit { start: number; end: number; text: string }

interface Tok { type: string; text: string; start: number; end: number }

/** pgvector's functions, and the DuckDB functions of an array that give a missing distance for a missing vector (the LIST_* ones raise an error). */
const VECTOR_FUNCTIONS: Record<string, string> = {
  COSINE_DISTANCE: 'ARRAY_COSINE_DISTANCE', L2_DISTANCE: 'ARRAY_DISTANCE', INNER_PRODUCT: 'ARRAY_INNER_PRODUCT',
};

const COMPARISONS = new Set(['EQ', 'NEQ', 'LT', 'LTE', 'GT', 'GTE']);

/** The index of the token that closes the bracket opened by `tokens[open]`. */
function closing(tokens: Tok[], open: number): number {
  let depth = 0;
  for (let i = open; i < tokens.length; i++) {
    if (tokens[i].type === 'L_PAREN') depth++;
    else if (tokens[i].type === 'R_PAREN' && --depth === 0) return i;
  }
  throw new Error('An opening bracket with no closing one in: ' + tokens.map(t => t.text).join(' '));
}

/** Where sqlglot's DuckDB differs from what polyglot writes, as the edits that make it so. */
function spelling(tokens: Tok[]): Edit[] {
  const edits: Edit[] = [];
  const word = (i: number): string => (tokens[i]?.type === 'STRING' || tokens[i]?.type === 'QUOTED_IDENTIFIER' ? '' : tokens[i]?.text.toUpperCase() ?? '');
  tokens.forEach((token, i) => {
    const name = word(i);
    const opens = tokens[i + 1]?.type === 'L_PAREN';
    if (name === 'DATE_TRUNC' && opens && tokens[i + 2]?.type === 'STRING') {   // the part is upper case
      const part = tokens[i + 2];
      edits.push({ start: part.start, end: part.end, text: `'${part.text.toUpperCase()}'` });
    } else if (name === 'DOUBLE' && word(i + 1) === 'PRECISION') {
      edits.push({ start: token.start, end: tokens[i + 1].end, text: 'DOUBLE' });
    } else if (name === 'NULLS' && word(i + 1) === 'LAST') {   // a missing value is last in DuckDB, so the sort need not say it
      edits.push({ start: tokens[i - 1].end, end: tokens[i + 1].end, text: '' });
    } else if (name === 'VECTOR' && opens) {   // a VECTOR(n) is DuckDB's FLOAT[n]
      const end = closing(tokens, i + 1);
      edits.push({ start: token.start, end: tokens[end].end, text: `FLOAT[${tokens.slice(i + 2, end).map(t => t.text).join('')}]` });
    } else if (VECTOR_FUNCTIONS[name] !== undefined && opens) {   // the distance is a float, which is cast to the double the other engines give
      edits.push({ start: token.start, end: token.end, text: `CAST(${VECTOR_FUNCTIONS[name]}` });
      const end = closing(tokens, i + 1);
      edits.push({ start: tokens[end].start, end: tokens[end].end, text: ') AS DOUBLE)' });
    } else if ((name === 'BOOL_AND' || name === 'BOOL_OR') && opens) {   // a condition is cast to the boolean the aggregate takes
      const end = closing(tokens, i + 1);
      let depth = 0;
      let compares = false;
      for (let j = i + 2; j < end; j++) {
        if (tokens[j].type === 'L_PAREN') depth++;
        else if (tokens[j].type === 'R_PAREN') depth--;
        else if (depth === 0 && COMPARISONS.has(tokens[j].type)) compares = true;
      }
      if (compares) {
        edits.push({ start: tokens[i + 1].end, end: tokens[i + 1].end, text: 'CAST(' });
        edits.push({ start: tokens[end].start, end: tokens[end].start, text: ' AS BOOLEAN)' });
      }
    }
  });
  return edits;
}

/** The translated SQL with the edits made; its byte offsets are those of the tokenizer. */
function edited(sql: string, edits: Edit[]): string {
  const bytes = Buffer.from(sql, 'utf8');
  const parts: Buffer[] = [];
  let at = 0;
  for (const edit of [...edits].sort((a, b) => a.start - b.start || a.end - b.end)) {
    parts.push(bytes.subarray(at, edit.start), Buffer.from(edit.text, 'utf8'));
    at = edit.end;
  }
  parts.push(bytes.subarray(at));
  return Buffer.concat(parts).toString('utf8');
}

function translate(postgresSql: string): string {
  const translated = transpile(postgresSql, Dialect.PostgreSQL, Dialect.DuckDB);
  if (!translated.success) throw new Error(`The SQL could not be translated to DuckDB: ${translated.error}\n${postgresSql}`);
  const sql = translated.sql?.[0] ?? '';
  const tokens = tokenize(sql, Dialect.DuckDB);
  if (!tokens.success || tokens.tokens === undefined) throw new Error(`The SQL of DuckDB could not be read: ${tokens.error}\n${sql}`);
  return edited(sql, spelling(tokens.tokens.map(t => ({
    type: (t as unknown as { token_type: string }).token_type, text: t.text, start: t.span.start, end: t.span.end,
  }))));
}

export const DUCKDB: SqlDialect = { ...POSTGRES, name: 'duckdb', translate };
