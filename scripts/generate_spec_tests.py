"""
Generate TypeScript tests from the language neutral specs of the `data-finder-specs` package.

A suite (`<suite>/`) is the specs that run against one set of tables: `schema.sql` makes them and `suite.json` names the CSV of each table's rows.
A group (`<suite>/<group>/`) is the specs of one finder, each a `<name>.json` with the query as a tree of calls of the finder API (and as Python,
in `query_text`), the finder and mapping it reads, and the checks; `<name>.csv` is the expected result (a row of column names, a row of types, then
the rows) and `<name>.<backend>.sql` the full SQL that a backend must write. This script translates each query to the equivalent call on the
generated TypeScript finders and writes, for each suite:

    tests/generated_specs/cases/<suite>.ts    the queries, shared by the DuckDB, GraphQL and Spark tests; what a spec expects (its CSV, its SQL, its
                                    skips) is not written here: the test reads the files of the spec (tests/spec-files.ts)
    tests/generated_specs/<suite>.test.ts     the DuckDB test
    tests/generated_specs/spark/<suite>.test.ts     the Spark test

They are not committed (tests/generated_specs/ is ignored): `npm test` and `npm run test:spark` generate them first, as they need the specs.

The package is downloaded from PyPI (scripts/specs_source.py). A spec of a feature the port does not have yet is generated whole and skipped,
with the reason, by UNPORTED.

Usage:
    uv run python example/generate_examples.py     # generated finders must exist first
    uv run python scripts/generate_spec_tests.py
"""
import datetime
import decimal
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from specs_source import mappings_dir, specs_dir, sql_dir  # noqa: E402
from mapping_markdown.markdown_mapping import load  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, 'tests', 'generated_specs')

# Every suite is also run against Spark (tests/generated_specs/spark/, `npm run test:spark`), against the tables of its schema.sql, as the Python project does:
# a spec that does not apply to Spark says so in the `skip` of its JSON.

# Python finder/attribute methods whose TypeScript names aren't a plain snake -> camel conversion.
METHOD_NAMES = {
    'find_all': 'findAll',
    'find_for_date_range': 'findForDateRange',
    'find_for_processing_range': 'findForProcessingRange',
    'and_op': 'and',
    'and_': 'and',
    'or_': 'or',
    'order_by': 'orderBy',
    'group_by': 'groupBy',
    'upper': 'toUpperCase',
    'lower': 'toLowerCase',
    'fill_null': 'orElse',
    'is_none': 'isNull',
    'is_not_none': 'isNotNull',
    'strip': 'trim',
    'lstrip': 'trimStart',
    'rstrip': 'trimEnd',
}

# Specs for features that are not ported yet, by the pattern their names match. Each is generated whole as a skipped test that says why, so a gap
# shows in the test report. A feature's port deletes its line. They are in the order the Python project added them (data-finder after 0.1.23),
# which is the order to port them in.
UNPORTED: list[tuple[str, str]] = [
    (r'^(exists_of_a_bare_boolean_that_no_row_has|filter_by_not_is_settled|filter_by_not_of_a_settled_trade_under_100|join_on_a_bare_boolean|when_of_a_bare_boolean)$',
     'a bare boolean column is a condition: BooleanAttribute is an Operation, and not(), and() and or() work on it (data-finder c028f6ff, b8c1e696, b095320e)'),
    (r'^(expression_is_not_in|is_not_in_on_a_function_matches_a_missing_value|not_over_is_in_matches_a_missing_value|not_over_is_not_in_does_not_match_a_missing_value)$',
     'NOT IN, and a NOT over IN, match a missing value, as in Legend (data-finder 5ed972af)'),
    (r'^(a_datetime_column_is_compared_with_a_datetime_that_has_microseconds|a_timedelta_with_microseconds_is_added_to_a_datetime|add_microseconds_to_a_datetime|the_microsecond_of_a_datetime_column|the_microsecond_of_a_datetime_constant)$',
     'microsecond() of a datetime, and a datetime that keeps its microseconds in the SQL (data-finder cb3d0d3a)'),
    (r'^(the_hour_minute_and_second_of_a_datetime_column|valid_from_second)$',
     'Spark and Oracle read the second of a datetime as a whole second (data-finder cdd78cb4)'),
    (r'^(R2_app|R2_sys|a_function_of_a_datetime_constant_is_ordered_like_a_date|date_constant_difference|date_difference_counts_the_boundaries_crossed_2023-12-31_to_2024-01-01|date_difference_counts_the_boundaries_crossed_2024-02-29_to_2025-02-28|date_difference_counts_the_boundaries_crossed_2024-03-04_to_2024-03-10|date_difference_counts_the_boundaries_crossed_2024-03-04_to_2024-03-31|date_difference_counts_the_boundaries_crossed_2024-03-11_to_2024-03-10|date_difference_counts_the_boundaries_crossed_2024-03-31_to_2024-03-04|date_difference_counts_the_boundaries_crossed_2024-03-31_to_2024-04-01|date_difference_counts_the_boundaries_crossed_2024-06-15_to_2024-06-15|date_difference_counts_the_boundaries_crossed_2025-01-06_to_2025-01-05|datetime_constant_difference|datetime_constant_moved|datetime_constant_parts|datetime_difference_counts_the_boundaries_crossed_080000_to_10_085959|datetime_difference_counts_the_boundaries_crossed_085959_to_10_090000|datetime_difference_counts_the_boundaries_crossed_090100_to_10_085900|datetime_difference_counts_the_boundaries_crossed_235959_to_01_000000|datetime_difference_counts_the_boundaries_crossed_235959_to_11_000000|diff_days|filter_on_a_difference|interval_against_a_datetime|the_date_of_a_datetime|the_hours_minutes_seconds_and_days_from_a_datetime_column_to_a_datetime|valid_from_diff_days|valid_from_diff_hours|valid_from_diff_minutes|valid_from_diff_seconds)$',
     'Spark and Databricks write a datetime as TIMESTAMP_NTZ (data-finder ccd7a321)'),
    (r'^(strip_removes_spaces_and_not_a_tab)$',
     'Spark writes a tab and a quote in a string literal as an escape (data-finder 67ec9872)'),
    (r'^(asin_and_acos_of_an_integer_modulo_two|cosine_distance_of_each_company|decimal_constant_functions|inner_product_of_each_company|integer_constant_functions|l2_distance_of_each_company|mod_of_a_decimal_is_never_negative|mod_of_integers_of_each_sign_is_never_negative|mod_operator|mod_price_by_10|nearest_in_each_category_is_a_rank_within_the_category|nearest_with_its_distance_selected|round_of_a_decimal_halfway_rounds_to_the_even_number|round_of_a_decimal_to_places_that_include_ties_and_tens|round_of_a_value_halfway_rounds_to_the_even_number|round_of_an_integer_to_the_tens|round_price_no_decimals|round_price_one_decimal|the_type_of_a_power_of_an_integer|trigonometric_and_exponential_functions)$',
     'mod is never negative and round goes to the even number on a tie (data-finder 57ea3e1f)'),
    (r'^(a_running_all_and_any_of_booleans_in_each_account|all_and_any_leave_out_a_missing_value|all_and_any_of_a_condition_per_group|all_and_any_of_a_group_of_only_missing_values_are_the_identity|all_and_any_of_no_rows_are_the_identity)$',
     'all() and any() of no rows, or of only missing values, are the identities of AND and OR (data-finder 69395afa)'),
    (r'^(having_on_the_upper_case_of_joined_text|the_upper_case_of_joined_text_in_a_select)$',
     'a function of the joined text of a group, in a HAVING or a column (data-finder d75da572)'),
    (r'^(a_combined_condition_as_a_column|a_comparison_as_a_column|a_comparison_with_a_missing_value_is_false|a_condition_on_a_double_that_is_a_column_of_a_result_is_a_boolean_that_can_be_tested_in_a_list|a_condition_that_is_a_column_of_a_result_is_a_boolean_that_can_be_tested_in_a_list|an_equality_and_an_inequality_of_a_missing_value_are_columns|contains_starts_with_and_ends_with_of_text_with_a_quote|every_kind_of_condition_on_a_missing_value_is_false_as_a_column|two_date_columns_compared|two_datetime_columns_compared|two_decimal_columns_compared|two_double_columns_compared|two_integer_columns_compared|two_integer_columns_compared_as_they_were)$',
     'a condition as a column is true or false for every row, never missing (data-finder ecd7a32a)'),
    (r'^(when_of_an_exists)$',
     'the tables of a subquery in a CASE are numbered after the ones of its outer query'),
    (r'^(an_ancestor_nothing_projects_is_pinned_too|each_trade_sees_the_account_applicable_when_it_was_recorded|filter_on_a_joined_column|filter_on_a_root_column|grouped_view_groups_by_the_validity_columns_too|view_of_root_columns_adds_the_validity_columns)$',
     'the specs of a view record the statements an engine runs to create it, such as CREATE SCHEMA, and not only its SELECT (data-finder f64949b8)'),
]


def unported_reason(name: str) -> str | None:
    return next((reason for pattern, reason in UNPORTED if re.search(pattern, name)), None)


# Spec groups whose specs must also pass when run in a different order, and when every query is built before any is run (the Python project's
# test_trade_specs_do_not_depend_on_order). They share one finder.
ORDER_INDEPENDENT = {
    'finance': ['trade', 'trade_multi_hop', 'trade_exists', 'trade_is_none'],
}

# Keyword arguments that give a navigation the dates it is read at, not property values to filter on.
NAVIGATION_DATES = {'business_date': 'businessDate', 'processing_time': 'processingTime'}

CONDITION_METHODS = {'&': 'and', '|': 'or'}
COMPARE_METHODS = {'==': 'eq', '!=': 'ne', '>': 'gt', '<': 'lt', '>=': 'gte', '<=': 'lte'}
ARITHMETIC_METHODS = {'+': 'plus', '-': 'minus', '*': 'times', '/': 'dividedBy', '%': 'mod', '**': 'power'}
# Keyword arguments of window functions, which become a single options object in TypeScript.
OPTION_KEYS = {'partition_by': 'partitionBy', 'order_by': 'orderBy', 'method': 'method', 'pct': 'pct',
               'ascending': 'ascending', 'fill_value': 'fillValue'}

# Free functions of the Python package that the specs call, and their TypeScript names.
FREE_FUNCTIONS = {'count_all': 'countAll', 'constant': 'constant', 'when': 'when', 'concat': 'concat', 'exists': 'exists',
                  'today': 'today', 'now': 'now', 'first_day_of_this_month': 'firstDayOfThisMonth',
                  'first_day_of_this_quarter': 'firstDayOfThisQuarter', 'first_day_of_this_year': 'firstDayOfThisYear',
                  'most_recent_day_of_week': 'mostRecentDayOfWeek', 'previous_day_of_week': 'previousDayOfWeek'}
# Methods whose result is a number or text, which decides how `+ - * /` between them translates.
NUMBER_METHODS = {'length', 'abs', 'ceil', 'ceiling', 'floor', 'round', 'sqrt', 'power', 'mod', 'sum', 'average',
                  'min', 'max', 'count', 'count_distinct', 'std', 'var', 'year', 'month', 'day', 'hour', 'minute',
                  'second', 'day_of_week', 'day_of_year'}
TEXT_METHODS = {'upper', 'lower', 'strip', 'lstrip', 'rstrip', 'left', 'right', 'substring', 'reverse', 'repeat',
                'concat', 'replace', 'join'}
INTERVAL_UNITS = [('Days', 86_400_000_000), ('Hours', 3_600_000_000), ('Minutes', 60_000_000), ('Seconds', 1_000_000)]


def js_str(value: str) -> str:
    return "'" + value.replace('\\', '\\\\').replace("'", "\\'").replace('\n', '\\n') + "'"


def camel(name: str) -> str:
    name = name.rstrip('_')
    head, *rest = name.split('_')
    return head + ''.join(w.capitalize() for w in rest)


def method_name(name: str) -> str:
    return METHOD_NAMES.get(name) or camel(name)


def to_snake(name: str) -> str:
    return re.sub(r'(?<!^)(?=[A-Z])', '_', name).lower()


def is_identifier(name: str) -> bool:
    return re.fullmatch(r'[A-Za-z_$][\w$]*', name) is not None


class Translator:
    """Translate the query tree of a spec (see query_json.py of the Python project) to a TypeScript expression."""

    def __init__(self) -> None:
        self.properties: dict[str, str] = {}   # finder method -> type name, of the spec's mapping
        self.used: set[str] = set()            # free functions the translated queries call
        self.model_used: set[str] = set()      # model classes the translated queries use
        self.lets: list[str] = []              # the statements that bind the shared parts of the query being translated
        self.in_lambda = 0

    # --- what an expression holds, as far as `+ - * /` needs to know ---

    def kind_of(self, node) -> str | None:
        if isinstance(node, bool):
            return None
        if isinstance(node, str):
            return 'text'
        if isinstance(node, (int, float)):
            return 'number'
        if not isinstance(node, dict):
            return None
        kind = node['kind']
        if kind in ('datetime', 'interval'):
            return kind
        if kind == 'date':
            return 'datetime'
        if kind == 'decimal':
            return 'number'
        if kind == 'attr':   # a column of a row of a result: the specs do arithmetic only on numbers
            return 'number'
        if kind == 'binary':
            left, right = self.kind_of(node['left']), self.kind_of(node['right'])
            if node['op'] == '-' and 'datetime' in (left, right) and 'interval' not in (left, right):
                return 'interval'   # the time between two datetimes
            if node['op'] == '+' and 'text' in (left, right):
                return 'text'
            if node['op'] == '*' and left == 'text':
                return 'text'
            return 'number'
        if kind == 'unary':
            return self.kind_of(node['operand'])
        if kind == 'call':
            fn = node['fn']
            if fn['kind'] == 'global':
                return self.kind_of(node['args'][0]) if fn['name'] == 'constant' else None
            name = fn['name']
            if name in TEXT_METHODS:
                return 'text'
            if name in NUMBER_METHODS:
                return 'number'
            found = self.properties.get(name)
            return {'String': 'text', 'Integer': 'number', 'Float': 'number', 'Decimal': 'number', 'DateTime': 'datetime',
                    'Date': 'datetime'}.get(found)
        return None

    # --- expressions ---

    def expr(self, node) -> str:
        if node is None:
            return 'null'
        if isinstance(node, bool):
            return 'true' if node else 'false'
        if isinstance(node, str):
            return js_str(node)
        if isinstance(node, float) and node.is_integer():   # 5.0 is a float and 5 an integer in Python, and in JavaScript they are the same number
            self.used.add('double')
            return f'double({int(node)})'
        if isinstance(node, (int, float)):
            return repr(node)
        method = getattr(self, 'visit_' + node['kind'], None)
        if method is None:
            raise NotImplementedError(f"a query node of kind {node['kind']}: {json.dumps(node)[:200]}")
        return method(node)

    def visit_finder(self, node) -> str:
        return 'f'

    def visit_param(self, node) -> str:
        return node['name']

    def visit_ref(self, node) -> str:
        return f"v{node['id']}"

    def visit_let(self, node) -> str:
        assert self.in_lambda == 0, 'a shared part of a query inside a lambda'
        value = self.expr(node['value'])
        self.lets.append(f"const v{node['id']} = {value};")
        return f"v{node['id']}"

    def value(self, node) -> str:
        """A value given to a method (a list to test membership of, a filter of a navigation): a Decimal is the decimal it is, from its digits."""
        if isinstance(node, dict) and node['kind'] == 'decimal':
            self.model_used.add('Decimal')
            return f"new Decimal('{node['value']}')"
        if isinstance(node, (int, float)) and not isinstance(node, bool):   # a list of numbers: a vector, or the values of an IN
            return repr(node)
        return self.expr(node)

    def visit_list(self, node) -> str:
        return '[' + ', '.join(self.value(e) for e in node['items']) + ']'

    def visit_lambda(self, node) -> str:
        """A function of a row of a result (`lambda r: r.price > 250.0`), or of a step (`lambda each: each.place().eq('x')`)."""
        self.in_lambda += 1
        try:
            return f"({', '.join(p + ': any' for p in node['params'])}) => {self.expr(node['body'])}"
        finally:
            self.in_lambda -= 1

    def visit_attr(self, node) -> str:
        """A column of a row of a result, `r.price`: its name is kept."""
        return f"{self.expr(node['on'])}.{node['name']}"

    def visit_index(self, node) -> str:
        """Mirror StringAttribute.__getitem__ for a slice, and a column of a result for a name."""
        base = self.expr(node['on'])
        key = node['key']
        if not isinstance(key, dict):
            return f'{base}.column({self.expr(key)})'
        start, stop, step = key['start'], key['stop'], key['step']
        if step == -1 and start is None and stop is None:
            return f'{base}.reverse()'
        if start is not None and start < 0 and stop is None:
            return f'{base}.right({-start})'
        if start is None and stop is not None and stop >= 0:
            return f'{base}.left({stop})'
        if start is not None and start >= 0:
            return f'{base}.substring({start})' if stop is None else f'{base}.substring({start}, {stop - start})'
        raise NotImplementedError(f'a slice {key}')

    def visit_date(self, node) -> str:
        self.model_used.add('DateOnly')
        value = datetime.date.fromisoformat(node['value'])
        return f"new DateOnly('{value.isoformat()}T00:00:00Z')"

    def visit_datetime(self, node) -> str:
        value = datetime.datetime.fromisoformat(node['value'])
        parts = [value.year, value.month - 1, value.day, value.hour, value.minute, value.second]
        if value.microsecond:
            parts.append(value.microsecond // 1000)
        return 'new Date(Date.UTC(' + ', '.join(str(p) for p in parts) + '))'

    def visit_decimal(self, node) -> str:
        self.model_used.update(['Decimal', 'DecimalConstantOperation'])
        return f"new DecimalConstantOperation(new Decimal('{node['value']}'))"

    def visit_enum(self, node) -> str:
        assert node['type'] == 'DayOfWeek', node
        self.model_used.add('DayOfWeek')
        return f"DayOfWeek.{node['name']}"

    def visit_interval(self, node) -> str:
        """A length of time compared with another (`timedelta(days=731)`): a whole number of one unit is that unit."""
        self.model_used.add('Interval')
        microseconds = node['value']
        for unit, scale in INTERVAL_UNITS:
            if microseconds % scale == 0 and microseconds != 0:
                return f'Interval.{unit.lower()}({microseconds // scale})'
        return f'Interval.milliseconds({microseconds / 1000:g})'

    def visit_unary(self, node) -> str:
        if node['op'] == '~':   # ~condition
            return f"{self.expr(node['operand'])}.not()"
        if node['op'] == '-':
            return '-' + self.expr(node['operand'])
        raise NotImplementedError(f"a unary {node['op']}")

    def interval_call(self, left: str, verb: str, microseconds: int) -> str:
        """`left + timedelta(...)`: a whole number of one unit is that unit, anything else is microseconds."""
        for unit, scale in INTERVAL_UNITS:
            if microseconds % scale == 0 and microseconds != 0:
                return f'{left}.{verb}{unit}({microseconds // scale})'
        return f'{left}.{verb}Microseconds({microseconds})'

    def visit_binary(self, node) -> str:
        op, left_node, right_node = node['op'], node['left'], node['right']
        left = self.expr(left_node)
        if isinstance(right_node, dict) and right_node['kind'] == 'interval' and op in ('+', '-'):
            return self.interval_call(left, 'add' if op == '+' else 'subtract', right_node['value'])
        right = self.expr(right_node)
        if op in COMPARE_METHODS:
            return f'{left}.{COMPARE_METHODS[op]}({right})'
        kinds = self.kind_of(left_node), self.kind_of(right_node)
        if op == '-' and 'datetime' in kinds:   # the time between two datetimes, an interval
            if kinds[0] != 'datetime':
                raise NotImplementedError(json.dumps(node)[:200])
            return f'{left}.minus({right})'
        if op == '+' and 'text' in kinds:
            if isinstance(left_node, str):   # "Company: " + f.name(): no column to call concat on
                self.used.add('concat')
                return f'concat({left}, {right})'
            return f'{left}.concat({right})'
        if op == '*' and kinds[0] == 'text':
            return f'{left}.repeat({right})'
        if op in ARITHMETIC_METHODS:
            if isinstance(left_node, (int, float)) and not isinstance(left_node, bool):   # 100 - f.price(): a number is not an expression until it is a constant
                if not left.startswith('double('):
                    left = f'constant({left})'
                    self.used.add('constant')
            return f'{left}.{ARITHMETIC_METHODS[op]}({right})'
        if op in CONDITION_METHODS:   # `a & b` and `a | b` join two conditions: and `a and b` cannot be overloaded in Python
            return f'{left}.{CONDITION_METHODS[op]}({right})'
        raise NotImplementedError(f'a binary {op}')

    def visit_call(self, node) -> str:
        fn = node['fn']
        args = [self.expr(a) for a in node['args']]
        kwargs = node['kwargs']
        if fn['kind'] == 'global':
            name = fn['name']
            if name == 'constant' and isinstance(node['args'][0], dict) and node['args'][0]['kind'] == 'decimal':
                return args[0]   # constant(Decimal("1.5")) is the decimal itself
            if name == 'constant' and isinstance(node['args'][0], float) and node['args'][0].is_integer():
                return args[0]   # constant(5.0) is double(5)
            if name not in FREE_FUNCTIONS:
                raise NotImplementedError(f'a call of {name}')
            self.used.add(FREE_FUNCTIONS[name])
            assert not kwargs, (name, kwargs)
            return f"{FREE_FUNCTIONS[name]}({', '.join(args)})"
        assert fn['kind'] == 'attr', fn
        owner, name = self.expr(fn['on']), fn['name']
        ts_name = method_name(name)
        values = {k: self.expr(v) if isinstance(v, float) else self.value(v) for k, v in kwargs.items()}   # 200.0 is float(200), as the filter of a navigation says
        if name in ('std', 'var') and kwargs:
            assert list(kwargs) == ['ddof'], kwargs   # the degrees of freedom are the one argument
            return f"{owner}.{ts_name}({', '.join(args + [values['ddof']])})"
        if name == 'join' and 'how' in kwargs:
            return f"{owner}.join({', '.join(args + [values['how']])})"
        if name == 'join' and kwargs:
            assert list(kwargs) == ['order_by'], kwargs   # the order the values are joined in is the second argument
            order = values['order_by']
            if not (isinstance(kwargs['order_by'], dict) and kwargs['order_by']['kind'] == 'list'):
                order = f'[{order}]'
            return f"{owner}.{ts_name}({', '.join((args or [chr(39) * 2]) + [order])})"
        if name in ('extend', 'aggregate') and kwargs:
            # extend(top=lambda r: ...): the new columns are one object, by name
            parts = [f"{key if is_identifier(key) else js_str(key)}: {value}" for key, value in values.items()]
            return f"{owner}.{name}({{ {', '.join(parts)} }})"
        if name == 'concatenate' and kwargs:
            assert list(kwargs) == ['all'], kwargs   # UNION ALL, as an option
            return f"{owner}.{ts_name}({', '.join(args + ['{ all: ' + values['all'] + ' }'])})"
        if name in ('ascending', 'descending') and kwargs:
            assert list(kwargs) == ['nulls'], kwargs
            return f"{owner}.{ts_name}({{ nulls: {values['nulls']} }})"
        if name == 'percentile' and kwargs:
            return f"{owner}.{ts_name}({', '.join(args + ['{ ' + ', '.join(f'{k}: {v}' for k, v in values.items()) + ' }'])})"
        if name == 'quantile' and kwargs:
            assert list(kwargs) == ['method'], kwargs
            return f"{owner}.{ts_name}({', '.join(args + ['{ method: ' + values['method'] + ' }'])})"
        if name == 'over' and kwargs:
            # over(partition_by=[...], order_by=[...]): positional in TypeScript
            call = [values.get('partition_by', 'undefined')] + ([values['order_by']] if 'order_by' in values else [])
            return f"{owner}.over({', '.join(call)})"
        if name in ('rank', 'shift', 'qcut', 'first', 'last') and kwargs:
            # window functions take their keyword arguments as one options object
            options = ', '.join(f'{OPTION_KEYS[k]}: {v}' for k, v in values.items())
            return f"{owner}.{ts_name}({', '.join(args + ['{ ' + options + ' }'])})"
        if kwargs:
            # A related-finder accessor given property filters, f.projects(code='ALPHA'), and/or the dates it is read at,
            # f.account(processing_time=...): the filters are the first argument, the dates the second.
            dates = {k: v for k, v in values.items() if k in NAVIGATION_DATES}
            filters = {k: v for k, v in values.items() if k not in NAVIGATION_DATES}
            call = list(args)
            call.append('{ ' + ', '.join(f'{k}: {v}' for k, v in filters.items()) + ' }' if filters else 'undefined')
            if dates:
                call.append('{ ' + ', '.join(f'{NAVIGATION_DATES[k]}: {v}' for k, v in dates.items()) + ' }')
            return f"{owner}.{ts_name}({', '.join(call)})"
        return f"{owner}.{ts_name}({', '.join(args)})"


def query_source(translator: Translator, node: dict, skipped: bool) -> str:
    """`f => <query>`, or a block when the query shares a part of itself."""
    translator.lets = []
    body = translator.expr(node)
    if skipped:   # a method the port does not have yet would not compile on a constant either
        body = re.sub(r'\bconstant\(', '(constant as any)(', body)
    param = '(f: any)' if skipped else 'f'
    if translator.lets:
        statements = ' '.join(translator.lets)
        return f'{param} => {{ {statements} return {body}; }}'
    return f'{param} => {body}'


# --- the specs of a suite ---

def mapping_dir(mapping_file: str) -> str:
    """The folder of tests/generated_examples/ that a mapping's finders are generated into (example/generate_examples.py)."""
    return mapping_file.replace('.md', '').replace('_mapping', '')


# the finder an alias stands for, where two mappings have a class of one name
ALIAS_OF: dict[str, str] = {}


def import_name(name: str) -> str:
    """What an import of a finder says: the finder class, `as` the name it goes by when two mappings have a class of one name."""
    real = ALIAS_OF.get(name, name)
    return name if real == name else f'{real} as {name}'


def case_module_name(suite: str) -> str:
    return suite.replace('_', '-')


def group_variable(group: str) -> str:
    return group.upper()


def read_specs(suite: str, folder: str) -> dict[str, list[dict]]:
    """The specs of a suite by group, each group's in the order of their names."""
    groups: dict[str, list[dict]] = {}
    for group in sorted(os.listdir(os.path.join(folder, suite))):
        path = os.path.join(folder, suite, group)
        if not os.path.isdir(path):
            continue
        specs = []
        for name in sorted(f for f in os.listdir(path) if f.endswith('.json')):
            spec = json.load(open(os.path.join(path, name), encoding='utf-8'))
            specs.append(spec)
        groups[group] = specs
    return groups


def generate_suite(suite: str, folder: str) -> tuple[str, str, str]:
    """The TypeScript source of a suite: (the cases, the DuckDB test that runs them, the Spark test)."""
    groups = read_specs(suite, folder)
    translator = Translator()
    imports: dict[str, str] = {}   # finder class -> import path, relative to tests/generated_specs/
    side_effects: set[str] = set()
    case_blocks, test_blocks = [], []
    group_infos: list[tuple[str, str, str]] = []   # (group, variable, finder class)
    for group, specs in groups.items():
        finder_name = specs[0]['finder']
        mapping_file = specs[0]['mapping']
        assert all(s['finder'] == finder_name and s['mapping'] == mapping_file for s in specs), group
        directory = mapping_dir(mapping_file)
        mapping = load(str(mappings_dir() / mapping_file))
        translator.properties = {}
        for rcm in mapping.mappings:
            # the properties of the class, and the milestoning columns that the mapping gives it
            props = [*rcm.clazz.all_properties().values(), *(pm.property for pm in rcm.property_mappings)]
            for prop in props:
                kind = getattr(prop.type, 'name', None)
                for method in (to_snake(prop.id), to_snake(prop.id) + '_'):
                    translator.properties[method] = kind
        for rcm in mapping.mappings:
            path = f'../generated_examples/{directory}/{rcm.clazz.name}Finder'
            if rcm.clazz.name + 'Finder' == finder_name:
                # two mappings can have a class of one name (orgchart and orgchart_keyless): the second is imported under another name
                taken = imports.get(finder_name)
                if taken is not None and taken != path:
                    alias = finder_name + '_' + ''.join(w.capitalize() for w in directory.split('_'))
                    imports[alias] = path
                    ALIAS_OF[alias] = finder_name
                    finder_name = alias
                else:
                    imports[finder_name] = path
            else:
                side_effects.add(path)   # registers the finder so reverse associations resolve
        cases = []
        for spec in specs:
            name = spec['name']
            reason = unported_reason(name)
            try:
                query = query_source(translator, spec['query'], reason is not None)
            except (NotImplementedError, AssertionError, KeyError, ValueError) as error:
                # not translated yet: the case stays, and fails, until the query can be written
                print(f'!!! {suite}/{group}/{name}: not translated: {type(error).__name__} {str(error)[:150]}')
                query = f"(f: any) => (() => {{ throw new Error({js_str('not translated: ' + str(error)[:200])}); }})()"
            # what it expects is in its files, which the test reads: the columns and rows of its CSV, the whole SQL of its .sql file
            extra = f", {{ skip: {js_str(reason)} }}" if reason is not None else ''
            expected = f"specExpectation({js_str(suite)}, {js_str(group)}, {js_str(name)}{extra})"
            cases.append(f"  {{\n    name: {js_str(name)},\n    query: {query},\n    expected: {expected},\n  }},\n")
        variable = group_variable(group)
        case_blocks.append(f"export const {variable}: SpecCase<{finder_name}>[] = [\n" + ''.join(cases) + '];\n')
        test_blocks.append(
            f"describe({js_str(group)}, () => {{\n  const f = new {finder_name}();\n\n"
            f"  for (const c of {variable}) {{\n"
            f"    (c.expected.skip === undefined ? it : it.skip)(c.name, () => runExpectation(c.query(f), runner, c.expected));\n  }}\n}});\n"
        )
        group_infos.append((group, variable, finder_name))

    ordered = ORDER_INDEPENDENT.get(suite, [])
    harness_extra = ''
    if ordered:
        order_finders = {finder for group, _, finder in group_infos if group in ordered}
        assert len(order_finders) == 1, order_finders
        finder = order_finders.pop()
        names = [group_variable(g) for g in ordered]
        test_blocks.append(f"""// Related finders, and the join nodes under them, are shared between queries. A query that is missing a join
// condition can pass only because an earlier query left its condition on a shared node, so each spec must also
// pass when it runs in a different order.
const ORDER_INDEPENDENT_SPECS: SpecCase<{finder}>[] = [{', '.join('...' + n for n in names)}].filter(c => c.expected.skip === undefined);

describe('trade specs do not depend on order', () => {{
  const orders: [string, SpecCase<{finder}>[]][] = [
    ['reversed', [...ORDER_INDEPENDENT_SPECS].reverse()],
    ['shuffled-1', shuffled(ORDER_INDEPENDENT_SPECS, 1)],
    ['shuffled-2', shuffled(ORDER_INDEPENDENT_SPECS, 2)],
    ['shuffled-3', shuffled(ORDER_INDEPENDENT_SPECS, 3)],
  ];

  it.each(orders)('%s', async (_label, order) => {{
    const f = new {finder}();
    for (const c of order) await runExpectation(c.query(f), runner, c.expected);
  }});

  it('passes when every query is built before any is run', async () => {{
    const f = new {finder}();
    const built = ORDER_INDEPENDENT_SPECS.map(c => ({{ c, result: c.query(f) }}));
    for (const {{ c, result }} of built.reverse()) await runExpectation(result, runner, c.expected);
  }});
}});
""")
        harness_extra = ', shuffled'

    banner = f'// Generated by scripts/generate_spec_tests.py from the {suite} suite of data-finder-specs. Do not edit.'
    cases_header = [banner, "import type { SpecCase } from '../../spec-harness';", "import { specExpectation } from '../../spec-files';"]
    if translator.model_used:
        cases_header.append(f"import {{ {', '.join(sorted(translator.model_used))} }} from '../../../src/model/relational';")
    if translator.used:
        cases_header.append(f"import {{ {', '.join(sorted(translator.used))} }} from '../../../src/datafinder';")
    cases_header += [f"import type {{ {import_name(name)} }} from '../{path}';" for name, path in sorted(imports.items())]
    group_entries = ''.join(f"  {js_str(group)}: {{ finder: {js_str(ALIAS_OF.get(finder, finder))}, cases: {variable} }},\n" for group, variable, finder in group_infos)
    cases_src = ('\n'.join(cases_header) + '\n\n' + '\n'.join(case_blocks)
                 + f"\n/** Every spec group of this suite, with the name of the finder class it runs on. */\n"
                 f"export const SPEC_GROUPS = {{\n{group_entries}}};\n")

    side_effects -= set(imports.values())
    variables = sorted(variable for _, variable, _ in group_infos)
    header = [
        banner,
        "import { describe, it, beforeAll, afterAll } from 'vitest';",
        "import { DuckDBInstance, DuckDBConnection } from '@duckdb/node-api';",
        "import { registerDuckDb, DuckDbRunner } from '../duckdb-runner';",
        f"import {{ runExpectation, type SpecCase{harness_extra} }} from '../spec-harness';",
        "import { loadSuite } from '../spec-suites';",
    ]
    header += [f"import {{ {import_name(name)} }} from '{path}';" for name, path in sorted(imports.items())]
    header += [f"import '{path}';" for path in sorted(side_effects)]
    header += [f"import {{ {', '.join(variables)} }} from './cases/{case_module_name(suite)}';"]
    setup = f"""
let instance: DuckDBInstance;
let conn: DuckDBConnection;
let runner: DuckDbRunner;

beforeAll(async () => {{
  instance = await DuckDBInstance.create(':memory:');
  conn = await instance.connect();
  runner = registerDuckDb(conn);
  await loadSuite(conn, {js_str(suite)});
}});

afterAll(() => {{
  conn.disconnectSync();
  instance.closeSync();
}});
"""
    test_src = '\n'.join(header) + '\n' + setup + '\n' + '\n'.join(test_blocks)
    spark_src = spark_test(suite, banner, imports, side_effects, group_infos)
    return cases_src, test_src, spark_src


def spark_test(suite: str, banner: str, imports: dict[str, str], side_effects: set[str], groups: list[tuple[str, str, str]]) -> str:
    """The test that runs the cases of a suite against Spark over Spark Connect: the same cases, on the same data, with no SQL checked (what is
    written is the SQL of a dialect that is not Spark's)."""
    header = [
        banner,
        "import { describe, it, beforeAll, afterAll } from 'vitest';",
        "import { SparkSeedTarget, registerSpark, sparkSession, type SparkRunner } from '../../spark-runner';",
        "import { runExpectation } from '../../spec-harness';",
        "import { loadSuite } from '../../spec-suites';",
    ]
    header += [f"import {{ {import_name(name)} }} from '../{path}';" for name, path in sorted(imports.items())]
    header += [f"import '../{path}';" for path in sorted(side_effects - set(imports.values()))]
    header += [f"import {{ {', '.join(sorted(variable for _, variable, _ in groups))} }} from '../cases/{case_module_name(suite)}';"]
    blocks = ''.join(
        f"describe({js_str(group)}, () => {{\n  const f = new {finder}();\n\n"
        f"  for (const c of {variable}) {{\n"
        f"    (c.expected.skip === undefined && c.expected.skipSpark === undefined ? it : it.skip)"
        f"(c.name, () => runExpectation(c.query(f), runner, c.expected, 'spark'));\n  }}\n}});\n\n"
        for group, variable, finder in groups)
    setup = f"""
const session = sparkSession();
let runner: SparkRunner;

beforeAll(async () => {{
  runner = registerSpark(session);
  await loadSuite(new SparkSeedTarget(session), {js_str(suite)});
}});

afterAll(async () => {{
  await session.close();
}});
"""
    return '\n'.join(header) + '\n' + setup + '\n' + blocks


def main() -> None:
    folder = str(specs_dir())
    sql_dir('duckdb')   # the tests read the SQL of each spec from it: fetched here, once, and not by each worker of the test run
    sql_dir('spark')    # and the SQL of Spark, which the Spark specs and the DuckDB specs compare ours with
    os.makedirs(os.path.join(OUT_DIR, 'cases'), exist_ok=True)
    os.makedirs(os.path.join(OUT_DIR, 'spark'), exist_ok=True)
    suites = sorted(s for s in os.listdir(folder) if os.path.isfile(os.path.join(folder, s, 'suite.json')))
    wanted = {case_module_name(s) for s in suites}
    # a suite that is gone, or has another name, leaves nothing behind
    for directory in (os.path.join(OUT_DIR, 'cases'), OUT_DIR, os.path.join(OUT_DIR, 'spark')):
        for existing in os.listdir(directory) if os.path.isdir(directory) else []:
            path = os.path.join(directory, existing)
            name = existing.removesuffix('.ts').removesuffix('.test')
            if os.path.isfile(path) and name not in wanted and open(path).read().startswith('// Generated by scripts/generate_spec_tests.py'):
                os.remove(path)
    for suite in suites:
        cases_src, test_src, spark_src = generate_suite(suite, folder)
        name = case_module_name(suite)
        outputs = [(os.path.join(OUT_DIR, 'cases', name + '.ts'), cases_src), (os.path.join(OUT_DIR, name + '.test.ts'), test_src),
                   (os.path.join(OUT_DIR, 'spark', name + '.test.ts'), spark_src)]
        for out, src in outputs:
            with open(out, 'w') as f:
                f.write(src)
            print(f'... wrote {os.path.relpath(out, ROOT)}')


if __name__ == '__main__':
    main()
