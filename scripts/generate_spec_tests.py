"""
Generate TypeScript tests from the language neutral specs of the `data-finder-specs` package.

A suite (`<suite>/`) is the specs that run against one set of tables: `schema.sql` makes them and `suite.json` names the CSV of each table's rows.
A group (`<suite>/<group>/`) is the specs of one finder, each a `<name>.json` with the query as a tree of calls of the finder API (and as Python,
in `query_text`), the finder and mapping it reads, and the checks; `<name>.csv` is the expected result (a row of column names, a row of types, then
the rows) and `<name>.<backend>.sql` the full SQL that a backend must write. This script translates each query to the equivalent call on the
generated TypeScript finders and writes, for each suite:

    tests/specs/cases/<suite>.ts    the queries and what they expect, shared by the DuckDB, GraphQL and Spark tests
    tests/specs/<suite>.test.ts     the DuckDB test
    tests/spark/<suite>.test.ts     the Spark test, for the suites in SPARK_SUITES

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
from specs_source import mappings_dir, specs_dir  # noqa: E402
from mapping_markdown.markdown_mapping import load  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, 'tests', 'specs')

# The suites that also run against Spark (tests/spark/, `npm run test:spark`): each is run against the tables of its schema.sql.
SPARK_SUITES = {'companies', 'positions', 'finance_group_by'}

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

# Result column labels that follow the TypeScript method name where it deliberately differs from Python's
# (strip/lstrip/rstrip are trim/trimStart/trimEnd in TypeScript; fill_null is orElse).
COLUMN_LABELS = {
    'strip': {'Strip Name': 'Trim Name'},
    'lstrip': {'Lstrip Name': 'Trim Start Name'},
    'rstrip': {'Rstrip Name': 'Trim End Name'},
    'fill_null_replaces_a_missing_manager': {'Fill Null Manager Name': 'Or Else Manager Name'},
    'fill_null_leaves_a_value_that_is_there': {'Fill Null Name': 'Or Else Name'},
}

# Specs for features that are not ported yet, by the pattern their names match. Each is generated whole as a skipped test that says why, so a gap
# shows in the test report. A feature's port deletes its line. They are in the order the Python project added them (data-finder after 0.1.23),
# which is the order to port them in.
UNPORTED: list[tuple[str, str]] = [
    (r'^(a_filter_whose_condition_reads_through_another_navigation|a_filter_of_a_column_or_a_column_of_another_navigation)$',
     'a filter of a navigation that reads through another navigation is read from a query of its own (data-finder #305)'),
    (r'^add_weeks$', 'a date moved by days, months or years is a date on every engine: the SQL casts it to DATE (data-finder #316)'),
    (r'^(aggregate_of_an_aggregate_alone_covers_every_employee|an_aggregate_of_the_reports_beside_an_aggregate_of_an_aggregate_of_them'
     r'|average_of_the_counts_of_the_reports_by_manager|join_of_the_joined_names_of_the_reports|sum_of_the_sums_of_the_reports_ids_by_manager)$',
     'an aggregate can be aggregated again over the groups of the query: sum().average(), join().join() (data-finder #315)'),
    (r'^a_query_is_joined_to_a_second_copy_of_itself_through_its_parent$',
     'the query in FROM is numbered before the ones joined to it (the SQL of the whole spec is checked now)'),
    (r'^chain_filter_the_groups', 'a condition on the groups of a grouped result is a HAVING of the select that groups (data-finder #319)'),
    (r'^exists_of_a_filter_reading_through_another_navigation_is_a_person_once$',
     'exists of a step whose filter reads through another step is a DISTINCT sub-select (data-finder #321)'),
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

COMPARE_METHODS = {'==': 'eq', '!=': 'ne', '>': 'gt', '<': 'lt', '>=': 'gte', '<=': 'lte'}
ARITHMETIC_METHODS = {'+': 'plus', '-': 'minus', '*': 'times', '/': 'dividedBy', '%': 'mod', '**': 'power'}
# Keyword arguments of window functions, which become a single options object in TypeScript.
OPTION_KEYS = {'partition_by': 'partitionBy', 'order_by': 'orderBy', 'method': 'method', 'pct': 'pct'}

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

    def visit_list(self, node) -> str:
        return '[' + ', '.join(self.expr(e) for e in node['items']) + ']'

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
        self.model_used.add('DecimalConstantOperation')
        return f"new DecimalConstantOperation({decimal.Decimal(node['value'])})"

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
                left = f'constant({left})'
                self.used.add('constant')
            return f'{left}.{ARITHMETIC_METHODS[op]}({right})'
        raise NotImplementedError(f'a binary {op}')

    def visit_call(self, node) -> str:
        fn = node['fn']
        args = [self.expr(a) for a in node['args']]
        kwargs = node['kwargs']
        if fn['kind'] == 'global':
            name = fn['name']
            if name == 'constant' and isinstance(node['args'][0], dict) and node['args'][0]['kind'] == 'decimal':
                return args[0]   # constant(Decimal("1.5")) is the decimal itself
            if name not in FREE_FUNCTIONS:
                raise NotImplementedError(f'a call of {name}')
            self.used.add(FREE_FUNCTIONS[name])
            assert not kwargs, (name, kwargs)
            return f"{FREE_FUNCTIONS[name]}({', '.join(args)})"
        assert fn['kind'] == 'attr', fn
        owner, name = self.expr(fn['on']), fn['name']
        ts_name = method_name(name)
        values = {k: self.expr(v) for k, v in kwargs.items()}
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


# --- the expected result: a typed CSV ---

def parse_csv(text: str) -> list[list[tuple[str, bool]]]:
    """The rows of a CSV, each cell with whether it was quoted: a missing value is an empty cell with no quotes, and `""` is the empty string."""
    rows: list[list[tuple[str, bool]]] = []
    row: list[tuple[str, bool]] = []
    cell, quoted, in_quotes, i = '', False, False, 0
    while i < len(text):
        c = text[i]
        if in_quotes:
            if c == '"':
                if i + 1 < len(text) and text[i + 1] == '"':
                    cell += '"'
                    i += 1
                else:
                    in_quotes = False
            else:
                cell += c
        elif c == '"':
            in_quotes, quoted = True, True
        elif c == ',':
            row.append((cell, quoted))
            cell, quoted = '', False
        elif c in '\r\n':
            if c == '\r' and i + 1 < len(text) and text[i + 1] == '\n':
                i += 1
            row.append((cell, quoted))
            rows.append(row)
            row, cell, quoted = [], '', False
        else:
            cell += c
        i += 1
    if cell or quoted or row:
        row.append((cell, quoted))
        rows.append(row)
    return rows


_DURATION = re.compile(r'^(-?)P(\d+)D(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)(?:\.(\d+))?S)?)?$')


def duration_ms(text: str) -> float:
    match = _DURATION.match(text)
    assert match is not None, text
    sign, days, hours, minutes, seconds, fraction = match.groups()
    total = ((int(days) * 24 + int(hours or 0)) * 60 + int(minutes or 0)) * 60 + int(seconds or 0) + int((fraction or '0').ljust(6, '0')) / 1e6
    return (-total if sign else total) * 1000


def ts_cell(text: str, quoted: bool, type_name: str) -> str:
    optional = type_name.endswith('[0..1]')
    base = type_name.removesuffix('[0..1]')
    if text == '' and not quoted:
        assert optional, f'a missing value in a column that is not optional: {type_name}'
        return 'null'
    if base == 'Integer':
        return str(int(text))
    if base in ('Double', 'Float'):
        # 15 significant digits: the last digits of a sin, tan or log depend on the platform's math library
        return repr(float(f'{float(text):.15g}'))
    if base == 'Decimal':
        return repr(float(text))
    if base == 'String':
        return js_str(text)
    if base == 'Boolean':
        return {'true': 'true', 'false': 'false'}[text.lower()]
    if base in ('Date', 'DateTime'):
        return f'ts({js_str(text)})'
    if base == 'Interval':
        ms = duration_ms(text)
        return f'new Interval({int(ms) if ms == int(ms) else ms})'
    if base == 'Vector':
        return text
    raise NotImplementedError(f'a result column of type {type_name}')


def expected_result(path: str, labels: dict[str, str]) -> tuple[list[str], str]:
    rows = parse_csv(open(path, encoding='utf-8').read())
    names = [labels.get(name, name) for name, _ in rows[0]]
    types = [type_name for type_name, _ in rows[1]]
    body = rows[2:]
    if not body:
        return names, '[]'
    lines = ''.join('        [' + ', '.join(ts_cell(text, quoted, types[i]) for i, (text, quoted) in enumerate(row)) + '],\n' for row in body)
    return names, '[\n' + lines + '      ]'


# --- the specs of a suite ---

def mapping_dir(mapping_file: str) -> str:
    """The folder of tests/generated_examples/ that a mapping's finders are generated into (example/generate_examples.py)."""
    return mapping_file.replace('.md', '').replace('_mapping', '')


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
            spec['_dir'] = path
            specs.append(spec)
        groups[group] = specs
    return groups


def read_sql(spec: dict, backend: str) -> str | None:
    name = spec.get('sql', {}).get(backend)
    return None if name is None else open(os.path.join(spec['_dir'], name), encoding='utf-8').read().strip()


def generate_suite(suite: str, folder: str) -> tuple[str, str, str | None]:
    """The TypeScript source of a suite: (the cases, the DuckDB test that runs them, the Spark test)."""
    groups = read_specs(suite, folder)
    translator = Translator()
    imports: dict[str, str] = {}   # finder class -> import path, relative to tests/specs/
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
            columns, rows = expected_result(os.path.join(spec['_dir'], spec['result']), COLUMN_LABELS.get(name, {}))
            fields = [f"columns: [{', '.join(js_str(c) for c in columns)}]", f'rows: {rows}']
            sql = read_sql(spec, 'duckdb')
            for old, new in COLUMN_LABELS.get(name, {}).items():
                sql = sql.replace(f'"{old}"', f'"{new}"') if sql is not None else None
            if sql is not None:
                fields.append(f'sql: {js_str(sql)}')
            if 'duckdb' in spec.get('sql_contains', {}):
                fields.append(f"sqlContains: {js_str(spec['sql_contains']['duckdb'])}")
            if 'duckdb' in spec.get('sql_not_contains', {}):
                fields.append(f"unexpectedSql: {js_str(spec['sql_not_contains']['duckdb'])}")
            skip = spec.get('skip', {})
            if 'graphql' in skip:
                fields.append(f"skipGraphql: {js_str(skip['graphql'])}")
            if 'spark' in skip:
                fields.append(f"skipSpark: {js_str(skip['spark'])}")
            if spec.get('approximate'):
                fields.append('approximate: true')
            if reason is not None:   # the whole test is ported and skipped, so the port only has to delete the skip
                fields.append(f'skip: {js_str(reason)}')
            cases.append(f"  {{\n    name: {js_str(name)},\n    query: {query},\n    expected: {{ {', '.join(fields)} }},\n  }},\n")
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
    cases_header = [banner, "import { ts, type SpecCase } from '../../spec-harness';"]
    if any('new Interval(' in block for block in case_blocks):
        translator.model_used.add('Interval')
    if translator.model_used:
        cases_header.append(f"import {{ {', '.join(sorted(translator.model_used))} }} from '../../../src/model/relational';")
    if translator.used:
        cases_header.append(f"import {{ {', '.join(sorted(translator.used))} }} from '../../../src/datafinder';")
    cases_header += [f"import type {{ {name} }} from '../{path}';" for name, path in sorted(imports.items())]
    group_entries = ''.join(f"  {js_str(group)}: {{ finder: {js_str(finder)}, cases: {variable} }},\n" for group, variable, finder in group_infos)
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
    header += [f"import {{ {name} }} from '{path}';" for name, path in sorted(imports.items())]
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
    spark_src = spark_test(suite, banner, imports, side_effects, group_infos) if suite in SPARK_SUITES else None
    return cases_src, test_src, spark_src


def spark_test(suite: str, banner: str, imports: dict[str, str], side_effects: set[str], groups: list[tuple[str, str, str]]) -> str:
    """The test that runs the cases of a suite against Spark over Spark Connect: the same cases, on the same data, with no SQL checked (what is
    written is the SQL of a dialect that is not Spark's)."""
    header = [
        banner,
        "import { describe, it, beforeAll, afterAll } from 'vitest';",
        "import { SparkSeedTarget, registerSpark, sparkSession, type SparkRunner } from '../spark-runner';",
        "import { runExpectation } from '../spec-harness';",
        "import { loadSuite } from '../spec-suites';",
    ]
    header += [f"import {{ {name} }} from '{path}';" for name, path in sorted(imports.items())]
    header += [f"import '{path}';" for path in sorted(side_effects - set(imports.values()))]
    header += [f"import {{ {', '.join(sorted(variable for _, variable, _ in groups))} }} from '../specs/cases/{case_module_name(suite)}';"]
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
    os.makedirs(os.path.join(OUT_DIR, 'cases'), exist_ok=True)
    suites = sorted(s for s in os.listdir(folder) if os.path.isfile(os.path.join(folder, s, 'suite.json')))
    wanted = {case_module_name(s) for s in suites}
    # a suite that is gone, or has another name, leaves nothing behind
    for directory in (os.path.join(OUT_DIR, 'cases'), OUT_DIR, os.path.join(ROOT, 'tests', 'spark')):
        for existing in os.listdir(directory) if os.path.isdir(directory) else []:
            path = os.path.join(directory, existing)
            name = existing.removesuffix('.ts').removesuffix('.test')
            if os.path.isfile(path) and name not in wanted and open(path).read().startswith('// Generated by scripts/generate_spec_tests.py'):
                os.remove(path)
    for suite in suites:
        cases_src, test_src, spark_src = generate_suite(suite, folder)
        name = case_module_name(suite)
        outputs = [(os.path.join(OUT_DIR, 'cases', name + '.ts'), cases_src), (os.path.join(OUT_DIR, name + '.test.ts'), test_src)]
        if spark_src is not None:
            outputs.append((os.path.join(ROOT, 'tests', 'spark', name + '.test.ts'), spark_src))
        for out, src in outputs:
            with open(out, 'w') as f:
                f.write(src)
            print(f'... wrote {os.path.relpath(out, ROOT)}')


if __name__ == '__main__':
    main()
