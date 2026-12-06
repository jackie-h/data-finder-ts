/**
 * The specs whose DuckDB SQL is not yet what Python writes, by the part of the generator that differs (its Postgres SQL is not Python's, and
 * `data-finder-specs-sql-duckdb` is the Postgres translated). A listed spec is run for its rows and not for its SQL; one that now writes
 * Python's SQL fails until it is taken off this list. Each is a change of the generator, and takes its specs off when it is made.
 */
export const KNOWN_SQL_DIFFERENCES: Record<string, string[]> = {
  'order-by-alias': [
    "companies_missing_category > a_sort_by_something_that_is_not_a_column_says_where_a_missing_value_goes",
  ],
  'decimal-constants': [
  ],
  'float-constant-cast': [
  ],
  'not-parenthesised': [
    "company > string_is_not_in",
  ],
  'float-constant-text': [
    "tpch_bih_partsupp > R4",
  ],
  'join-condition-order': [
  ],
  'integer-division': [
    "orgchart > division_of_an_integer_is_a_double",
  ],
  'step-filter-in-subquery': [
    "tpch_bih_partsupp > Q20",
  ],
};

const LISTED = new Set(Object.values(KNOWN_SQL_DIFFERENCES).flat());

/** Whether the SQL of the spec of this name is a known difference. */
export const isKnownSqlDifference = (name: string | undefined): boolean => name !== undefined && LISTED.has(name);
