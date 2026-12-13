/** PostgreSQL: the SQL the generator writes, which the other dialects adjust. */
import { DatePart, ScalarFunction } from '../../model/relational';
import type { SqlDialect } from '../dialect';
import { SECONDS_PER, daysBetween, sortSuffix, doubleQuoted, keySql, pgvectorLiteral, quoted } from './shared';

const PGVECTOR_FUNCTIONS: Partial<Record<ScalarFunction, string>> = {
  [ScalarFunction.COSINE_DISTANCE]: 'COSINE_DISTANCE', [ScalarFunction.L2_DISTANCE]: 'L2_DISTANCE', [ScalarFunction.INNER_PRODUCT]: 'INNER_PRODUCT',
};

export const POSTGRES: SqlDialect = {
  name: 'postgres',
  quoteIdentifier: doubleQuoted,
  stringLiteral: quoted,
  doubleType: 'DOUBLE PRECISION',
  integerType: 'INTEGER',
  currentTimestamp: 'CURRENT_TIMESTAMP',
  columnName: name => name,
  extractPart: part => part,
  extractSecond: element => `EXTRACT(SECOND FROM ${element})`,
  // the microseconds of the seconds as well, in DuckDB and PostgreSQL: the part after the second is the remainder of them
  extractMicrosecond: element => `EXTRACT(MICROSECOND FROM ${element}) % 1000000`,
  percentile: (operator, fraction, values, fromLargest) => `${operator}(${fraction}) WITHIN GROUP (ORDER BY ${values}${fromLargest ? ' DESC' : ' ASC'})`,
  booleanArgument: comparison => comparison,
  notIn: (element, values) => `${element} NOT IN ${values}`,
  listSeparator: ',',
  sortSuffix,
  dateLiteral: quoted => `DATE ${quoted}`,
  timestampLiteral: quoted => `TIMESTAMP ${quoted}`,
  truncPart: part => part.toLowerCase(),
  exists: select => `EXISTS (${select})`,
  functionName: name => name,
  mod: (left, right) => `MOD(${left}, ${right})`,
  isoDayOfWeek: expression => `EXTRACT(ISODOW FROM ${expression})`,
  dateDiff(unit, from, to) {
    // the number of `unit` boundaries from `from` to `to` (a year is a change of year, a day a change of date, a week the start of a week, on a
    // Monday, an hour a change of hour), as DuckDB's DATE_DIFF counts them for all but a week, in standard operators and EXTRACT, DATE_TRUNC
    // and CAST, which Postgres and the other databases all have, where DATE_DIFF is DuckDB's own
    if (unit === DatePart.YEAR || unit === DatePart.MONTH) {
      const a = `CAST(${from} AS DATE)`;
      const b = `CAST(${to} AS DATE)`;
      const years = `(EXTRACT(YEAR FROM ${b}) - EXTRACT(YEAR FROM ${a}))`;
      if (unit === DatePart.YEAR) return years;
      return `(${years} * 12 + EXTRACT(MONTH FROM ${b}) - EXTRACT(MONTH FROM ${a}))`;
    }
    if (unit === DatePart.DAY) return daysBetween(`CAST(${from} AS DATE)`, `CAST(${to} AS DATE)`);
    if (unit === DatePart.WEEK) {   // the Mondays between: the days from the Monday of one week to the Monday of the other, in weeks
      const monday = (date: string) => `CAST(DATE_TRUNC('week', CAST(${date} AS DATE)) AS DATE)`;
      return `CAST(${daysBetween(monday(from), monday(to))} / 7 AS BIGINT)`;
    }
    const seconds = SECONDS_PER[unit];
    if (seconds === undefined) {
      throw new Error(`A difference between dates is counted in years, months, weeks, days, hours, minutes or seconds, not ${unit}`);
    }
    const part = unit.toLowerCase();
    return `CAST(EXTRACT(EPOCH FROM (DATE_TRUNC('${part}', CAST(${to} AS TIMESTAMP)) - DATE_TRUNC('${part}', CAST(${from} AS TIMESTAMP)))) / ${seconds} AS BIGINT)`;
  },
  regexMatches: (expression, pattern) => `${expression} ~ ${pattern}`,
  // pgvector's functions of that name
  vectorDistance: (metric, column, vector) => `${PGVECTOR_FUNCTIONS[metric]}(${column}, ${pgvectorLiteral(vector)})`,
  stringAgg: (expression, separator, orderBy) =>
    `STRING_AGG(${expression}, ${separator}${orderBy.length > 0 ? ' ORDER BY ' + orderBy.map(keySql).join(', ') : ''})`,
  distinctOrderedByName: false,
};
