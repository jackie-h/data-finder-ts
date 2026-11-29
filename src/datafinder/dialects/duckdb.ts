/** DuckDB: Postgres but for the double type, the regular expression match and its vector functions. */
import { ScalarFunction } from '../../model/relational';
import type { SqlDialect } from '../dialect';
import { number } from './shared';
import { POSTGRES } from './postgres';

export const DUCKDB: SqlDialect = {
  ...POSTGRES,
  name: 'duckdb',
  doubleType: 'DOUBLE',
  regexMatches: (expression, pattern) => `REGEXP_MATCHES(${expression}, ${pattern})`,
  // a VECTOR(n) is DuckDB's FLOAT[n], and its ARRAY_* functions give a missing distance for a missing vector, where the LIST_* functions raise an
  // error; they give a float, which is cast to a double as the other engines give
  vectorDistance(metric, column, vector) {
    const fn = { [ScalarFunction.COSINE_DISTANCE]: 'ARRAY_COSINE_DISTANCE', [ScalarFunction.L2_DISTANCE]: 'ARRAY_DISTANCE', [ScalarFunction.INNER_PRODUCT]: 'ARRAY_INNER_PRODUCT' }[metric as never];
    return `CAST(${fn}(${column}, CAST(ARRAY[${vector.values.map(number).join(', ')}] AS FLOAT[${vector.length}])) AS DOUBLE)`;
  },
};
