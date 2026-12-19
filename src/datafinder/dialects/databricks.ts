/** Databricks (Spark SQL): where Spark spells or does a thing other than Postgres. */
import { DatePart, ScalarFunction, SortDirection } from '../../model/relational';
import type { SqlDialect } from '../dialect';
import { SECONDS_PER, keySql, number } from './shared';
import { POSTGRES } from './postgres';

const EVERY_LIMITS = { hour: 72, day: 31, week: 8 } as const;

const databricksLiteral = (text: string): string => "'" + text.replaceAll('\\', '\\\\').replaceAll("'", "\\'") + "'";

function intervalOf(milliseconds: number): string {
  const seconds = Math.trunc(milliseconds / 1000);
  for (const [unit, size] of [['DAY', 86_400], ['HOUR', 3_600], ['MINUTE', 60]] as const) {
    if (seconds % size === 0) return `INTERVAL ${seconds / size} ${unit}`;
  }
  return `INTERVAL ${seconds} SECOND`;
}

export const DATABRICKS: SqlDialect = {
  name: 'databricks',
  // a double-quoted token is a string in Databricks; identifiers take backticks
  quoteIdentifier: name => '`' + name.replaceAll('`', '``') + '`',
  // a backslash starts an escape in a Databricks string literal, and a doubled quote is not one: Spark reads
  // 'it''s' as the two literals 'it' and 's' and joins them, losing the quote. A quote is escaped with a backslash.
  // A tab is written as the escape \t, as Spark SQL from the Python generator has it.
  stringLiteral: value => "'" + value.replaceAll('\\', '\\\\').replaceAll("'", "\\'").replaceAll('\t', '\\t') + "'",
  doubleType: 'DOUBLE',
  integerType: 'INT',
  currentTimestamp: 'CURRENT_TIMESTAMP()',
  identifier: name => name,
  intervalLiteral: (amount, unit) => `INTERVAL '${amount}' ${unit}`,
  substring: (element, start, length) => `SUBSTRING(${element}, ${start}${length === undefined ? '' : `, ${length}`})`,
  // Spark has no COMMENT ON COLUMN for a view: the comments are in the column list of the CREATE, which then names each column
  createView: (name, select, columns = [], comments = new Map()) => {
    const listed = comments.size === 0 ? '' : ` (${columns.map(c => '`' + c + '`' + (comments.has(c) ? ` COMMENT ${databricksLiteral(comments.get(c)!)}` : '')).join(', ')})`;
    return [`CREATE OR REPLACE VIEW ${name}${listed} AS ${select}`];
  },
  // a column of a materialized view is commented with ALTER
  commentStatements: (name, comments, materialized) => (materialized
    ? [...comments].map(([column, text]) => `ALTER MATERIALIZED VIEW ${name} ALTER COLUMN \`${column}\` COMMENT ${databricksLiteral(text)}`)
    : []),
  refreshKinds: ['manual', 'every', 'cron', 'on_update'],
  createMaterializedView: (name, select, refresh) => {
    let schedule = '';
    if (refresh.kind === 'every') {
      const [count, unit] = refresh.period!;
      if (count > EVERY_LIMITS[unit]) throw new Error(`A Databricks schedule is at most ${EVERY_LIMITS[unit]} ${unit}s, but ${count} was given`);
      schedule = ` SCHEDULE EVERY ${count} ${unit.toUpperCase()}${count !== 1 ? 'S' : ''}`;
    } else if (refresh.kind === 'cron') {
      schedule = ` SCHEDULE CRON ${databricksLiteral(refresh.cron ?? '')} AT TIME ZONE ${databricksLiteral(refresh.timeZone ?? '')}`;
    } else if (refresh.kind === 'on_update') {
      schedule = ' TRIGGER ON UPDATE' + (refresh.atMostEveryMs !== undefined ? ` AT MOST EVERY ${intervalOf(refresh.atMostEveryMs)}` : '');
    }
    return [`CREATE OR REPLACE MATERIALIZED VIEW ${name}${schedule} AS ${select}`];
  },
  columnName: name => name,
  extractPart: part => part,
  // Spark's SECOND is an exact DECIMAL(8, 6) with the fraction (59.5): the second of the time is the whole second, as it is elsewhere
  extractSecond: element => `FLOOR(EXTRACT(SECOND FROM ${element}))`,
  // Spark cannot extract the microseconds, so the whole microseconds of its SECOND, with its fraction, are taken and the part after the second is the remainder
  extractMicrosecond: element => `CAST((EXTRACT(SECOND FROM ${element}) * 1000000) AS BIGINT) % 1000000`,
  percentile: (operator, fraction, values, fromLargest) => `${operator}(${fraction}) WITHIN GROUP (ORDER BY ${values}${fromLargest ? ' DESC NULLS FIRST' : ' ASC NULLS LAST'})`,
  booleanArgument: comparison => comparison,
  notIn: (element, values) => `NOT ${element} IN ${values}`,
  listSeparator: ', ',
  // Spark puts a missing value first in an ascending order and last in a descending one, so that is said only where it is not the case
  sortSuffix: sort => (sort.direction === SortDirection.ASC ? ' ASC' + (sort.nullsFirst ? '' : ' NULLS LAST') : ' DESC' + (sort.nullsFirst ? ' NULLS FIRST' : '')),
  dateLiteral: quoted => `CAST(${quoted} AS DATE)`,
  timestampLiteral: quoted => `CAST(${quoted} AS TIMESTAMP_NTZ)`,
  truncPart: part => part.toUpperCase(),
  exists: select => `EXISTS(${select})`,
  functionName: name => ({ CEILING: 'CEIL', VAR_SAMP: 'VARIANCE' } as Record<string, string>)[name] ?? name,
  mod: (left, right) => (left.includes(' + ') ? `(${left}) % ${right}` : `${left} % ${right}`),
  // Spark spells the ISO day of the week DOW_ISO
  isoDayOfWeek: expression => `EXTRACT(DOW_ISO FROM ${expression})`,
  // the Postgres forms, where Spark does what Postgres does not: the seconds between two timestamps are UNIX_SECONDS (a timestamp minus a
  // timestamp is an interval, which EXTRACT(EPOCH) cannot read)
  dateDiff(unit, from, to) {
    // a datetime has no zone, and Spark's TIMESTAMP is the one of the session's time zone: the casts are to TIMESTAMP_NTZ
    const withoutZone = (sql: string) => sql.replaceAll('AS TIMESTAMP)', 'AS TIMESTAMP_NTZ)');
    if (unit === DatePart.YEAR || unit === DatePart.MONTH || unit === DatePart.DAY) return withoutZone(POSTGRES.dateDiff(unit, from, to));
    if (unit === DatePart.WEEK) return withoutZone(POSTGRES.dateDiff(unit, from, to)).replaceAll("DATE_TRUNC('week'", "DATE_TRUNC('WEEK'");
    const seconds = SECONDS_PER[unit];
    if (seconds === undefined) {
      throw new Error(`A difference between dates is counted in years, months, weeks, days, hours, minutes or seconds, not ${unit}`);
    }
    const part = unit.toUpperCase();
    const epoch = (time: string) => `UNIX_SECONDS(DATE_TRUNC('${part}', CAST(${time} AS TIMESTAMP_NTZ)))`;
    return `CAST((${epoch(to)} - ${epoch(from)}) / ${seconds} AS BIGINT)`;
  },
  // REGEXP_LIKE searches anywhere in the text
  regexMatches: (expression, pattern) => `${expression} RLIKE ${pattern}`,
  // Spark orders a SELECT DISTINCT by the names it selects the columns under
  distinctOrderedByName: true,
  // Spark 3.5 has no vector functions: a distance is computed over the arrays (a VECTOR(n) is an ARRAY<FLOAT>)
  vectorDistance(metric, column, vector) {
    const literal = `CAST(ARRAY(${vector.values.map(number).join(', ')}) AS ARRAY<FLOAT>)`;
    const dot = (a: string, b: string) => `AGGREGATE(ZIP_WITH(${a}, ${b}, (x, y) -> CAST(x AS DOUBLE) * y), CAST(0 AS DOUBLE), (acc, v) -> acc + v)`;
    if (metric === ScalarFunction.INNER_PRODUCT) return dot(column, literal);
    if (metric === ScalarFunction.L2_DISTANCE) {
      return `SQRT(AGGREGATE(ZIP_WITH(${column}, ${literal}, (x, y) -> POWER(CAST(x AS DOUBLE) - y, 2)), CAST(0 AS DOUBLE), (acc, v) -> acc + v))`;
    }
    return `(1 - ${dot(column, literal)} / (SQRT(${dot(column, column)}) * SQRT(${dot(literal, literal)})))`;
  },
  // Spark 3.5 has no LISTAGG (4.0 has): the values are collected, sorted by the keys with a comparator, and joined. A null value is left out, as
  // STRING_AGG leaves it, and a null key is ordered as the sort says. Over a window it is the aggregate of Databricks.
  stringAgg(expression, separator, orderBy, windowed) {
    if (windowed) {
      return `LISTAGG(${expression}, ${separator})${orderBy.length > 0 ? ' WITHIN GROUP (ORDER BY ' + orderBy.map(keySql).join(', ') + ')' : ''}`;
    }
    if (orderBy.length === 0) return `ARRAY_JOIN(COLLECT_LIST(${expression}), ${separator})`;
    const fields = [`${expression} AS v`, ...orderBy.map((key, i) => `${key.expression} AS k${i}`)].join(', ');
    const comparisons = orderBy.map((key, i) => {
      const [before, after] = key.descending ? ['1', '-1'] : ['-1', '1'];
      const [first, last] = key.nullsFirst ? ['-1', '1'] : ['1', '-1'];
      const [l, r] = [`l.k${i}`, `r.k${i}`];
      return `NULLIF(CASE WHEN ${l} IS NULL AND ${r} IS NULL THEN 0 WHEN ${l} IS NULL THEN ${first} WHEN ${r} IS NULL THEN ${last} `
        + `WHEN ${l} < ${r} THEN ${before} WHEN ${l} > ${r} THEN ${after} ELSE 0 END, 0)`;
    });
    return `ARRAY_JOIN(TRANSFORM(ARRAY_SORT(COLLECT_LIST(CASE WHEN NOT ${expression} IS NULL THEN STRUCT(${fields}) END), `
      + `(l, r) -> COALESCE(${comparisons.join(', ')}, 0)), s -> s.v), ${separator})`;
  },
};
