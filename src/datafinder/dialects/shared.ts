/** What the dialects share: helpers for the SQL they write. */
import { DatePart, ScalarFunction, SortDirection, SortOperation, VectorValue } from '../../model/relational';
import type { StringAggKey } from '../dialect';

export const doubleQuoted = (name: string): string => '"' + name.replaceAll('"', '""') + '"';
export const quoted = (value: string): string => "'" + value.replaceAll("'", "''") + "'";

/**
 * The days from one date to another, as the DAY of the interval between them: a date minus a date is the number of days in Postgres and DuckDB and an
 * interval in Spark, but a difference of two timestamps is an interval in all of them, and ANSI's EXTRACT takes the DAY of an interval.
 */
export const daysBetween = (start: string, end: string): string => `EXTRACT(DAY FROM (CAST(${end} AS TIMESTAMP) - CAST(${start} AS TIMESTAMP)))`;

export const SECONDS_PER: Partial<Record<DatePart, number>> = { [DatePart.HOUR]: 3600, [DatePart.MINUTE]: 60, [DatePart.SECOND]: 1 };

export const keySql = (key: StringAggKey): string => `${key.expression}${key.descending ? ' DESC' : ' ASC'}${key.nullsFirst ? ' NULLS FIRST' : ' NULLS LAST'}`;

export const number = (value: number): string => (Number.isInteger(value) && Math.abs(value) < 1e21 ? value.toFixed(1) : String(value));

/** A vector as pgvector has it: a list of numbers cast to `VECTOR(n)`. */
export const pgvectorLiteral = (vector: VectorValue): string => `CAST(ARRAY[${vector.values.map(number).join(', ')}] AS VECTOR(${vector.length}))`;

/**
 * ` ASC` or ` DESC` and where a missing value goes, written every time. The SQL is Postgres, where a missing value is the largest, and each
 * database has a default of its own, so the sort says it and the same rows come in the same order everywhere.
 */
export function sortSuffix(sort: SortOperation): string {
  return (sort.direction === SortDirection.ASC ? ' ASC' : ' DESC') + (sort.nullsFirst ? ' NULLS FIRST' : ' NULLS LAST');
}
