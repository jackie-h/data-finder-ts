/** PostgreSQL: the SQL the generator writes, which the other dialects adjust. */
import { DatePart, ScalarFunction, SortDirection } from '../../model/relational';
import type { SqlDialect } from '../dialect';
import { SECONDS_PER, daysBetween, doubleQuoted, keySql, pgvectorLiteral, quoted } from './shared';

const PGVECTOR_FUNCTIONS: Partial<Record<ScalarFunction, string>> = {
  [ScalarFunction.COSINE_DISTANCE]: 'COSINE_DISTANCE', [ScalarFunction.L2_DISTANCE]: 'L2_DISTANCE', [ScalarFunction.INNER_PRODUCT]: 'INNER_PRODUCT',
};

export const POSTGRES: SqlDialect = {
  name: 'postgres',
  quoteIdentifier: doubleQuoted,
  stringLiteral: quoted,
  doubleType: 'DOUBLE PRECISION',
  integerType: 'INT',
  currentTimestamp: 'CURRENT_TIMESTAMP',
  identifier: doubleQuoted,
  intervalLiteral: (amount, unit) => `INTERVAL '${amount} ${unit}'`,
  substring: (element, start, length) => `SUBSTRING(${element} FROM ${start}${length === undefined ? '' : ` FOR ${length}`})`,
  createView: (name, select) => [`DROP VIEW IF EXISTS ${name}`, `CREATE VIEW ${name} AS ${select}`],
  // a refresh is REFRESH MATERIALIZED VIEW, run when it is wanted: PostgreSQL has no schedule of its own
  refreshKinds: ['manual'],
  // a materialized view of that name is dropped, and a plain view of that name is not (DROP MATERIALIZED VIEW refuses it): drop it first to change the kind
  createMaterializedView: (name, select) => [`DROP MATERIALIZED VIEW IF EXISTS ${name}`, `CREATE MATERIALIZED VIEW ${name} AS ${select} WITH DATA`],
  commentStatements: (name, comments) => [...comments].map(([column, text]) => `COMMENT ON COLUMN ${name}.${doubleQuoted(column)} IS ${quoted(text)}`),
  columnName: doubleQuoted,
  extractPart: part => part,
  extractSecond: element => `EXTRACT(SECOND FROM ${element})`,
  // the microseconds of the seconds as well, in DuckDB and PostgreSQL: the part after the second is the remainder of them
  extractMicrosecond: element => `CAST(EXTRACT(MICROSECOND FROM ${element}) AS DECIMAL) % 1000000`,
  percentile: (operator, fraction, values, fromLargest) => `${operator}(${fraction}) WITHIN GROUP (ORDER BY ${values}${fromLargest ? ' DESC' : ' ASC'})`,
  booleanArgument: comparison => comparison,
  notIn: (element, values) => `NOT ${element} IN ${values}`,
  listSeparator: ', ',
  // a missing value is last when ascending and first when descending in PostgreSQL, so a sort that says so says nothing
  sortSuffix: sort => (sort.direction === SortDirection.ASC ? ' ASC' + (sort.nullsFirst ? ' NULLS FIRST' : '') : ' DESC' + (sort.nullsFirst ? '' : ' NULLS LAST')),
  dateLiteral: quoted => `CAST(${quoted} AS DATE)`,
  timestampLiteral: quoted => `CAST(${quoted} AS TIMESTAMP)`,
  truncPart: part => part.toUpperCase(),
  exists: select => `EXISTS(${select})`,
  functionName: name => ({ CEILING: 'CEIL' } as Record<string, string>)[name] ?? name,
  mod: (left, right) => `CAST(${left.includes(' + ') ? `(${left})` : left} AS DECIMAL) % ${right}`,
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
      const monday = (date: string) => `CAST(DATE_TRUNC('WEEK', CAST(${date} AS DATE)) AS DATE)`;
      return `CAST(${daysBetween(monday(from), monday(to))} / 7 AS BIGINT)`;
    }
    const seconds = SECONDS_PER[unit];
    if (seconds === undefined) {
      throw new Error(`A difference between dates is counted in years, months, weeks, days, hours, minutes or seconds, not ${unit}`);
    }
    const part = unit.toUpperCase();
    return `CAST(EXTRACT(EPOCH FROM (DATE_TRUNC('${part}', CAST(${to} AS TIMESTAMP)) - DATE_TRUNC('${part}', CAST(${from} AS TIMESTAMP)))) / ${seconds} AS BIGINT)`;
  },
  regexMatches: (expression, pattern) => `${expression} ~ ${pattern}`,
  // pgvector's functions of that name
  vectorDistance: (metric, column, vector) => `${PGVECTOR_FUNCTIONS[metric]}(${column}, ${pgvectorLiteral(vector)})`,
  stringAgg: (expression, separator, orderBy) =>
    `STRING_AGG(${expression}, ${separator}${orderBy.length > 0 ? ' ORDER BY ' + orderBy.map(keySql).join(', ') : ''})`,
  distinctOrderedByName: false,
};
