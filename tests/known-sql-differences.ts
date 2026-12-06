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
    "companies_constant > decimal_constant_functions",
    "account > a_navigation_is_filtered_by_a_decimal",
    "account > a_navigation_is_filtered_by_a_decimal_of_sixteen_digits",
    "account > a_navigation_is_filtered_by_a_decimal_that_no_measure_has",
    "account > a_value_is_read_through_a_navigation_filtered_by_a_decimal",
    "financial_measure > a_decimal_is_equal_to_a_decimal",
    "financial_measure > a_decimal_is_in_a_list_of_decimals",
    "financial_measure > a_sum_of_decimals_has_no_rounding_error",
    "financial_measure > arithmetic_of_a_decimal_with_a_decimal_and_an_integer_is_exact",
    "financial_measure > division_of_a_decimal_by_an_integer_and_by_a_decimal",
    "sql_queries_firm_size > a_filter_on_a_boolean_that_the_query_computes",
    "sql_queries_firm_size > a_filter_on_a_decimal_that_the_query_computes",
    "sql_queries_firm_size > a_query_over_a_query_in_its_from_that_counts_rows_and_has_literals",
  ],
  'float-constant-cast': [
    "companies_constant > float_constant_functions",
    "companies_constant > float_constant_trigonometry",
    "company > constant_number_and_boolean_columns",
  ],
  'not-parenthesised': [
    "company > string_is_not_in",
  ],
  'float-constant-text': [
    "tpch_bih_customer > K6_app",
    "company > sum_of_a_conditional_per_group",
    "trade_group_by > chain_aggregate_the_whole_relation",
    "trade_group_by > chain_extend_an_expression_and_select",
    "tpch_bih_customer > K6_sys",
    "tpch_bih_customer > Q22",
    "tpch_bih_lineitem > Q14",
    "tpch_bih_lineitem > Q17",
    "tpch_bih_lineitem > Q18",
    "tpch_bih_lineitem > Q6",
    "tpch_bih_order > R5",
    "tpch_bih_partsupp > R4",
  ],
  'join-condition-order': [
    "joins_through_tables_employee > a_date_before_any_row_of_the_table_on_the_way_finds_no_country",
    "joins_through_tables_employee > a_date_given_to_a_property_of_the_embedded_address_reaches_the_table_on_the_way",
    "joins_through_tables_employee > a_date_given_to_the_property_reaches_the_table_on_the_way",
    "joins_through_tables_employee > a_filter_on_a_property_mapped_through_another_table",
    "joins_through_tables_employee > a_filter_on_a_property_of_the_embedded_address_that_reaches_another_table",
    "joins_through_tables_employee > a_property_mapped_through_another_table",
    "joins_through_tables_employee > a_property_of_an_embedded_address_that_reaches_another_table",
    "joins_through_tables_employee > the_country_of_the_home_and_of_citizenship_are_read_through_the_same_tables_separately",
    "joins_through_tables_employee > without_a_date_every_version_of_the_table_on_the_way_is_read",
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
