/**
 * DuckDB, written by the generator through the hooks of `SqlDialect`, as Databricks is: the SQL is what Python's sqlglot writes for DuckDB, which
 * `data-finder-specs-sql-duckdb` holds for every spec.
 */
import { ScalarFunction, SortDirection } from '../../model/relational';
import type { SqlDialect } from '../dialect';
import { number } from './shared';
import { POSTGRES } from './postgres';

/** The words DuckDB reserves, which a column of that name is quoted for (sqlglot's `DuckDB.Generator.RESERVED_KEYWORDS`). */
const RESERVED = new Set([
  'all', 'analyse', 'analyze', 'and', 'anti', 'any', 'array', 'as', 'asc', 'asof', 'asymmetric', 'at', 'authorization', 'binary', 'both', 'by', 'case',
  'cast', 'check', 'collate', 'collation', 'column', 'columns', 'concurrently', 'constraint', 'create', 'cross', 'current_catalog', 'current_date',
  'current_role', 'current_time', 'current_timestamp', 'current_user', 'default', 'deferrable', 'desc', 'describe', 'distinct', 'do', 'else', 'end',
  'except', 'false', 'fetch', 'for', 'foreign', 'freeze', 'from', 'full', 'generated', 'glob', 'grant', 'group', 'having', 'ilike', 'in', 'initially',
  'inner', 'intersect', 'into', 'is', 'isnull', 'join', 'lambda', 'lateral', 'leading', 'left', 'like', 'limit', 'localtime', 'localtimestamp', 'map',
  'natural', 'not', 'notnull', 'null', 'offset', 'on', 'only', 'or', 'order', 'outer', 'overlaps', 'pivot', 'pivot_longer', 'pivot_wider', 'placing',
  'positional', 'primary', 'qualify', 'references', 'returning', 'right', 'select', 'semi', 'session_user', 'show', 'similar', 'some', 'struct',
  'summarize', 'symmetric', 'table', 'tablesample', 'then', 'to', 'trailing', 'true', 'try_cast', 'tuple', 'union', 'unique', 'unpack', 'unpivot', 'user',
  'using', 'variadic', 'verbose', 'when', 'where', 'window', 'with',
]);

const VECTOR_FUNCTIONS: Partial<Record<ScalarFunction, string>> = {
  [ScalarFunction.COSINE_DISTANCE]: 'ARRAY_COSINE_DISTANCE', [ScalarFunction.L2_DISTANCE]: 'ARRAY_DISTANCE', [ScalarFunction.INNER_PRODUCT]: 'ARRAY_INNER_PRODUCT',
};

export const DUCKDB: SqlDialect = {
  ...POSTGRES,
  name: 'duckdb',
  doubleType: 'DOUBLE',
  integerType: 'INT',
  listSeparator: ', ',
  // a missing value is last in DuckDB, whichever the direction, so a sort that says it is the one that puts it first
  sortSuffix: sort => (sort.direction === SortDirection.ASC ? ' ASC' : ' DESC') + (sort.nullsFirst ? ' NULLS FIRST' : ''),
  dateLiteral: quoted => `CAST(${quoted} AS DATE)`,
  timestampLiteral: quoted => `CAST(${quoted} AS TIMESTAMP)`,
  truncPart: part => part.toUpperCase(),
  exists: select => `EXISTS(${select})`,
  functionName: name => ({ CEILING: 'CEIL', VAR_SAMP: 'VARIANCE' } as Record<string, string>)[name] ?? name,
  mod: (left, right) => (left.includes(' + ') ? `(${left}) % ${right}` : `${left} % ${right}`),
  extractPart: part => (part === 'DOY' ? 'DAYOFYEAR' : part),
  extractSecond: element => `EXTRACT(SECOND FROM ${element})`,
  extractMicrosecond: element => `EXTRACT(MICROSECOND FROM ${element}) % 1000000`,
  notIn: (element, values) => `NOT ${element} IN ${values}`,
  identifier: name => name,
  intervalLiteral: (amount, unit) => `INTERVAL '${amount}' ${unit}`,
  substring: (element, start, length) => `SUBSTRING(${element}, ${start}${length === undefined ? '' : `, ${length}`})`,
  createView: (name, select) => [`CREATE OR REPLACE VIEW ${name} AS ${select}`],
  // DuckDB has no materialized views
  refreshKinds: [],
  createMaterializedView: undefined,
  columnName: name => (RESERVED.has(name.toLowerCase()) ? `"${name}"` : name),
  dateDiff: (unit, from, to) => POSTGRES.dateDiff(unit, from, to).replace(/DATE_TRUNC\('(\w+)'/g, (_, part: string) => `DATE_TRUNC('${part.toUpperCase()}'`),
  regexMatches: (expression, pattern) => `REGEXP_MATCHES(${expression}, ${pattern})`,
  // a VECTOR(n) is DuckDB's FLOAT[n], and its ARRAY_* functions give a missing distance for a missing vector, where the LIST_* functions raise an
  // error; they give a float, which is cast to the double the other engines give
  vectorDistance: (metric, column, vector) =>
    `CAST(${VECTOR_FUNCTIONS[metric]}(${column}, CAST([${vector.values.map(number).join(', ')}] AS FLOAT[${vector.length}])) AS DOUBLE)`,
  // DuckDB's aggregate of a percentile takes the values and the fraction, and orders the values in the group
  percentile: (operator, fraction, values, fromLargest) =>
    `${operator === 'PERCENTILE_CONT' ? 'QUANTILE_CONT' : 'QUANTILE_DISC'}(${values}, ${fraction} ORDER BY ${values}${fromLargest ? ' DESC NULLS FIRST' : ' ASC'})`,
  stringAgg: (expression, separator, orderBy) =>
    `LISTAGG(${expression}, ${separator}${orderBy.length > 0 ? ' ORDER BY ' + orderBy.map(key => key.expression + (key.descending ? ' DESC' : ' ASC') + (key.nullsFirst ? ' NULLS FIRST' : '')).join(', ') : ''})`,
  booleanArgument: comparison => `CAST(${comparison} AS BOOLEAN)`,
};
