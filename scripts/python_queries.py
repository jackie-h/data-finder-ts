"""
Translate the Python queries of the spec modules that are still Python (the TPC-BiH benchmark of the data-finder repository) to TypeScript.

The language neutral specs of `data-finder-specs` hold each query as a tree of calls (see generate_spec_tests.py), but the TPC-BiH cases are
written in Python only (`datafinder_examples_tests.tpch_bih_queries` of the data-finder repository), so `generate_tpch_bih_specs.py`
translates their source with this `Translator`.
"""
import ast
import copy
import datetime
import decimal
import glob
import importlib
import json
import os
import re

import numpy as np
import pandas as pd


ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, 'tests', 'specs')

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
# (strip/lstrip/rstrip are trim/trimStart/trimEnd in TypeScript, see the idiomatic-naming refactor; fill_null is orElse).
COLUMN_LABELS = {
    'strip': {'Strip Name': 'Trim Name'},
    'lstrip': {'Lstrip Name': 'Trim Start Name'},
    'rstrip': {'Rstrip Name': 'Trim End Name'},
    'fill_null_replaces_a_missing_manager': {'Fill Null Manager Name': 'Or Else Manager Name'},
    'fill_null_leaves_a_value_that_is_there': {'Fill Null Name': 'Or Else Name'},
}

# Keyword arguments that give a navigation the dates it is read at, not property values to filter on.
NAVIGATION_DATES = {'business_date': 'businessDate', 'processing_time': 'processingTime'}

COMPARE_METHODS = {ast.Eq: 'eq', ast.NotEq: 'ne', ast.Gt: 'gt', ast.Lt: 'lt', ast.GtE: 'gte', ast.LtE: 'lte'}
TIMEDELTA_UNITS = {'days': 'Days', 'hours': 'Hours', 'minutes': 'Minutes', 'seconds': 'Seconds'}
# Keyword arguments of window functions, which become a single options object in TypeScript.
OPTION_KEYS = {'partition_by': 'partitionBy', 'order_by': 'orderBy', 'method': 'method', 'pct': 'pct'}


def js_str(value: str) -> str:
    return "'" + value.replace('\\', '\\\\').replace("'", "\\'").replace('\n', '\\n') + "'"


def to_snake(name: str) -> str:
    return re.sub(r'(?<!^)(?=[A-Z])', '_', name).lower()


def camel(name: str) -> str:
    name = name.rstrip('_')
    head, *rest = name.split('_')
    return head + ''.join(w.capitalize() for w in rest)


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
ARITHMETIC_METHODS = {ast.Add: 'plus', ast.Sub: 'minus', ast.Mult: 'times', ast.Div: 'dividedBy'}


def method_name(name: str) -> str:
    return METHOD_NAMES.get(name) or camel(name)


class Translator:
    """Translate the expression body of a spec's query lambda to TypeScript."""

    def __init__(self) -> None:
        self.properties: dict[str, str] = {}   # finder method -> type name, of the spec's mapping
        self.helpers: set[str] = set()         # module-level helper functions the queries call
        self.signatures: dict[str, list[str]] = {}   # their parameter names, to give a call's keywords their place
        self.plain: set[str] = set()           # names that are plain values, not expressions (a helper's `quantity: float`)
        self.local_functions: dict[str, tuple[list[str], str | None, list[str]]] = {}   # a helper's own functions: positional, *args, keyword-only
        self.constants: dict[str, list] = {}   # the lists of a module that its queries go over
        self.callables: set[str] = set()       # a helper's parameters that are functions it calls (a `history`)
        self.used: set[str] = set()            # free functions the translated queries call
        self.model_used: set[str] = set()      # model classes the translated queries use
        self.rows: set[str] = set()            # the parameters of lambdas that read a row of a result

    def type_of(self, node: ast.AST) -> str | None:
        """'text', 'number' or None: what an expression holds, as far as `+ - * /` needs to know."""
        if isinstance(node, ast.Constant):
            if isinstance(node.value, str):
                return 'text'
            if isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
                return 'number'
        if isinstance(node, ast.Name) and node.id in self.plain:
            return 'number'
        if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name) and node.value.id in self.rows:
            return 'number'   # a column of a row: the specs do arithmetic only on numbers
        if isinstance(node, ast.UnaryOp):
            return self.type_of(node.operand)
        if isinstance(node, ast.BinOp):
            left, right = self.type_of(node.left), self.type_of(node.right)
            if isinstance(node.op, ast.Sub) and 'datetime' in (left, right) and 'timedelta' not in (left, right):
                return 'interval'   # the time between two datetimes
            if isinstance(node.op, ast.Add) and 'text' in (left, right):
                return 'text'
            if isinstance(node.op, ast.Mult) and left == 'text':
                return 'text'
            return 'number'
        if isinstance(node, ast.Call):
            func = node.func
            if isinstance(func, ast.Name):
                return self.type_of(node.args[0]) if func.id == 'constant' else None
            if isinstance(func.value, ast.Name) and func.value.id == 'datetime':
                return {'datetime': 'datetime', 'timedelta': 'timedelta'}.get(func.attr)
            if func.attr in TEXT_METHODS:
                return 'text'
            if func.attr in NUMBER_METHODS:
                return 'number'
            kind = self.properties.get(func.attr)
            return {'String': 'text', 'Integer': 'number', 'Float': 'number', 'Decimal': 'number', 'DateTime': 'datetime'}.get(kind)
        return None

    def expr(self, node: ast.AST) -> str:
        method = getattr(self, 'visit_' + type(node).__name__, None)
        if method is None:
            raise NotImplementedError(ast.dump(node))
        return method(node)

    def visit_Constant(self, node: ast.Constant) -> str:
        value = node.value
        if value is None:
            return 'null'
        if isinstance(value, bool):
            return 'true' if value else 'false'
        if isinstance(value, str):
            return js_str(value)
        return repr(value)

    def visit_Name(self, node: ast.Name) -> str:
        return node.id

    def visit_List(self, node: ast.List) -> str:
        return '[' + ', '.join(self.expr(e) for e in node.elts) + ']'

    def visit_Starred(self, node: ast.Starred) -> str:
        return '...' + self.expr(node.value)

    def visit_Attribute(self, node: ast.Attribute) -> str:
        """A namespace of the query's own (`q.order`, `p.APP_TIME`): its names are kept."""
        if isinstance(node.value, ast.Name) and node.value.id == 'DayOfWeek':   # a day of the week, from the model
            self.model_used.add('DayOfWeek')
        return f'{self.expr(node.value)}.{node.attr}'

    def visit_ListComp(self, node: ast.ListComp) -> str:
        (gen,) = node.generators
        if isinstance(gen.target, ast.Name) and isinstance(gen.iter, ast.Name) and gen.iter.id in self.constants:
            # over a constant of the module: written out for each value, so what Python does with a value (str(day)) is done here
            values = self.constants[gen.iter.id]
            return '[' + ', '.join(self.expr(_Substitute({gen.target.id: v}).visit(copy.deepcopy(node.elt))) for v in values) + ']'
        assert isinstance(gen.target, ast.Name) and not gen.ifs, ast.dump(node)
        return f'{self.expr(gen.iter)}.map({gen.target.id} => {self.expr(node.elt)})'

    def visit_Tuple(self, node: ast.Tuple) -> str:
        return '[' + ', '.join(self.expr(e) for e in node.elts) + ']'

    def visit_JoinedStr(self, node: ast.JoinedStr) -> str:
        """An f-string, as a template literal."""
        parts = []
        for value in node.values:
            if isinstance(value, ast.Constant):
                parts.append(value.value.replace('\\', '\\\\').replace('`', '\\`').replace('${', '\\${'))
            else:
                parts.append('${' + self.expr(value.value) + '}')
        return '`' + ''.join(parts) + '`'

    def visit_Lambda(self, node: ast.Lambda) -> str:
        """A function of a row of a result (`lambda r: r.price > 250.0`): the row's columns are attributes."""
        names = [a.arg for a in node.args.args]
        self.rows.update(names)
        return f'({", ".join(n + ": any" for n in names)}) => {self.expr(node.body)}'

    def visit_GeneratorExp(self, node: ast.GeneratorExp) -> str:
        (gen,) = node.generators
        assert isinstance(gen.target, ast.Name) and not gen.ifs, ast.dump(node)
        return f'{self.expr(gen.iter)}.map({gen.target.id} => {self.expr(node.elt)})'

    def visit_IfExp(self, node: ast.IfExp) -> str:
        return f'({self.expr(node.test)} ? {self.expr(node.body)} : {self.expr(node.orelse)})'

    def visit_UnaryOp(self, node: ast.UnaryOp) -> str:
        if isinstance(node.op, ast.USub):
            return '-' + self.expr(node.operand)
        if isinstance(node.op, ast.Invert):   # ~condition
            return f'{self.expr(node.operand)}.not()'
        raise NotImplementedError(ast.dump(node))

    def visit_Compare(self, node: ast.Compare) -> str:
        assert len(node.ops) == 1
        if isinstance(node.ops[0], (ast.Is, ast.IsNot)):   # `x is None`, in a helper's own logic
            return f'({self.expr(node.left)} {"===" if isinstance(node.ops[0], ast.Is) else "!=="} {self.expr(node.comparators[0])})'
        return f'{self.expr(node.left)}.{COMPARE_METHODS[type(node.ops[0])]}({self.expr(node.comparators[0])})'

    def visit_BinOp(self, node: ast.BinOp) -> str:
        left, right = self.expr(node.left), node.right
        if isinstance(node.op, (ast.Add, ast.Sub)) and isinstance(right, ast.Call) \
                and getattr(right.func, 'attr', None) == 'timedelta':
            verb = 'add' if isinstance(node.op, ast.Add) else 'subtract'
            if len(right.keywords) > 1 or right.keywords[0].arg == 'microseconds':   # a length with microseconds: all of them are microseconds
                scale = {'days': 86400 * 10**6, 'hours': 3600 * 10**6, 'minutes': 60 * 10**6, 'seconds': 10**6, 'microseconds': 1}
                microseconds = sum(ast.literal_eval(kw.value) * scale[kw.arg] for kw in right.keywords)
                return f'{left}.{verb}Microseconds({microseconds})'
            (kw,) = right.keywords
            return f'{left}.{verb}{TIMEDELTA_UNITS[kw.arg]}({self.expr(kw.value)})'
        try:   # two literals fold, as Python does before the query is built
            return repr(ast.literal_eval(node))
        except (ValueError, TypeError):
            pass
        kinds = self.type_of(node.left), self.type_of(node.right)
        if isinstance(node.op, ast.Sub) and 'datetime' in kinds:   # the time between two datetimes, an interval
            if kinds[0] != 'datetime':
                raise NotImplementedError(ast.dump(node))
            return f'{left}.minus({self.expr(right)})'
        plain = lambda n: isinstance(n, ast.Constant) or (isinstance(n, ast.Name) and n.id in self.plain)  # noqa: E731
        if plain(node.left) and plain(node.right) and any(isinstance(n, ast.Name) for n in (node.left, node.right)):
            # a plain value (a helper's `quantity: float`) with a number: a number, not an expression
            op = {ast.Add: '+', ast.Sub: '-', ast.Mult: '*', ast.Div: '/'}[type(node.op)]
            return f'({left} {op} {self.expr(right)})'
        if isinstance(node.op, ast.Add) and 'text' in kinds:
            if isinstance(node.left, ast.Constant):   # "Company: " + f.name(): no column to call concat on
                self.used.add('concat')
                return f'concat({left}, {self.expr(right)})'
            return f'{left}.concat({self.expr(right)})'
        if isinstance(node.op, ast.Mult) and kinds[0] == 'text':
            return f'{left}.repeat({self.expr(right)})'
        if isinstance(node.op, (ast.BitAnd, ast.BitOr)):   # (a == b) & (c != d): and / or of two comparisons
            return f'{left}.{"and" if isinstance(node.op, ast.BitAnd) else "or"}({self.expr(right)})'
        if type(node.op) in ARITHMETIC_METHODS:
            if kinds[0] is None and not isinstance(node.left, ast.Call):
                raise NotImplementedError('arithmetic on an unknown type: ' + ast.dump(node))
            if isinstance(node.left, ast.Constant):   # 100 - f.price(): a number is not an expression until it is a constant
                left = f'constant({left})'
                self.used.add('constant')
            return f'{left}.{ARITHMETIC_METHODS[type(node.op)]}({self.expr(right)})'
        if isinstance(node.op, ast.Mod):
            return f'{left}.mod({self.expr(right)})'
        if isinstance(node.op, ast.Pow):
            return f'{left}.power({self.expr(right)})'
        raise NotImplementedError(ast.dump(node))

    def visit_Subscript(self, node: ast.Subscript) -> str:
        """Mirror StringAttribute.__getitem__."""
        base = self.expr(node.value)
        sl = node.slice
        if not isinstance(sl, ast.Slice):   # result["name"]: a column of a result
            return f'{base}.column({self.expr(sl)})'
        const = lambda n: None if n is None else ast.literal_eval(n)  # noqa: E731
        start, stop, step = const(sl.lower), const(sl.upper), const(sl.step)
        if step == -1 and start is None and stop is None:
            return f'{base}.reverse()'
        if start is not None and start < 0 and stop is None:
            return f'{base}.right({-start})'
        if start is None and stop is not None and stop >= 0:
            return f'{base}.left({stop})'
        if start is not None and start >= 0:
            return f'{base}.substring({start})' if stop is None else f'{base}.substring({start}, {stop - start})'
        raise NotImplementedError(ast.dump(node))

    def visit_Call(self, node: ast.Call) -> str:
        func = node.func
        if isinstance(func, ast.Name) and func.id in self.local_functions:
            positional, vararg, kwonly = self.local_functions[func.id]
            given = [self.expr(a) for a in node.args]
            args = given[:len(positional)]
            if vararg is not None:   # the rest are the one array the function takes in their place
                args += ['[' + ', '.join(given[len(positional):]) + ']']
            keywords = {k.arg: self.expr(k.value) for k in node.keywords}
            args += [keywords.get(name, 'undefined') for name in kwonly]
            while args and args[-1] == 'undefined':
                args.pop()
            return f'{func.id}({", ".join(args)})'
        if isinstance(func, ast.Name) and func.id in self.callables:   # a function the helper was given
            return f'{func.id}({", ".join(self.expr(a) for a in node.args)})'
        if isinstance(func, ast.Name) and func.id in self.helpers:
            args = [self.expr(a) for a in node.args]
            if node.keywords:   # a keyword is the argument of its name: the helper takes them in order
                given = {k.arg: self.expr(k.value) for k in node.keywords}
                names = self.signatures[func.id]
                args += [given.get(name, 'undefined') for name in names[len(args):]]
                while args and args[-1] == 'undefined':
                    args.pop()
            return f'{func.id}({", ".join(args)})'
        if isinstance(func, ast.Name) and func.id == 'constant' and node.args and isinstance(node.args[0], ast.Call) \
                and getattr(node.args[0].func, 'attr', None) == 'Decimal':   # constant(Decimal("1.5")) is the decimal itself
            return self.expr(node.args[0])
        if isinstance(func, ast.Name) and func.id == 'str' and len(node.args) == 1:   # the text of a date, as Python writes it
            return js_str(str(eval(compile(ast.Expression(node.args[0]), '<spec>', 'eval'), {'datetime': datetime})))
        if isinstance(func, ast.Name):
            if func.id not in FREE_FUNCTIONS:
                raise NotImplementedError(f'a call of {func.id}')
            self.used.add(FREE_FUNCTIONS[func.id])
            return f'{FREE_FUNCTIONS[func.id]}({", ".join(self.expr(a) for a in node.args)})'
        if isinstance(func, ast.Lambda):   # (lambda r: r.order_by(...))(result): a step over a result, written once
            return f'({self.visit_Lambda(func)})({", ".join(self.expr(a) for a in node.args)})'
        assert isinstance(func, ast.Attribute), ast.dump(node)
        owner = func.value
        # decimal.Decimal("1.5"): a decimal, which constant() cannot tell from a float
        if isinstance(owner, ast.Name) and owner.id == 'decimal' and func.attr == 'Decimal':
            self.model_used.add('DecimalConstantOperation')
            return f'new DecimalConstantOperation({ast.literal_eval(node.args[0])})'
        # datetime.timedelta(days=2): a length of time
        if isinstance(owner, ast.Name) and owner.id == 'datetime' and func.attr == 'timedelta':
            self.model_used.add('Interval')
            (kw,) = node.keywords
            return f'Interval.{kw.arg}({self.expr(kw.value)})'
        # datetime.datetime(...) / datetime.date(...)
        if isinstance(owner, ast.Name) and owner.id == 'datetime':
            parts = [ast.literal_eval(a) for a in node.args]
            parts += [0] * (6 - len(parts)) if func.attr == 'datetime' else []
            y, m, d, *rest = parts
            if func.attr == 'date':   # a date, not a timestamp: it is written as a date literal
                self.model_used.add('DateOnly')
                return f"new DateOnly('{y:04d}-{m:02d}-{d:02d}T00:00:00Z')"
            return 'new Date(Date.UTC(' + ', '.join(str(x) for x in [y, m - 1, d, *rest]) + '))'
        args = [self.expr(a) for a in node.args]
        name = method_name(func.attr)
        if func.attr == 'removeprefix':   # str.removeprefix on a parameter of the query
            (prefix,) = args
            return f'((s: string) => s.startsWith({prefix}) ? s.slice({prefix}.length) : s)({self.expr(owner)})'
        if func.attr in ('std', 'var') and node.keywords:
            # std(ddof=0): the degrees of freedom are the one argument
            (kw,) = node.keywords
            assert kw.arg == 'ddof', ast.dump(node)
            return f'{self.expr(owner)}.{name}({", ".join(args + [self.expr(kw.value)])})'
        if func.attr == 'join' and any(k.arg == 'how' for k in node.keywords):
            (how,) = node.keywords
            return f'{self.expr(owner)}.join({", ".join(args + [self.expr(how.value)])})'
        if func.attr == 'join' and node.keywords:
            # join(",", order_by=[...]): the order the values are joined in is the second argument
            (kw,) = node.keywords
            assert kw.arg == 'order_by', ast.dump(node)
            order = self.expr(kw.value)
            if not isinstance(kw.value, ast.List):
                order = f'[{order}]'
            return f'{self.expr(owner)}.{name}({", ".join((args or ["\'\'"]) + [order])})'
        if func.attr in ('extend', 'aggregate') and node.keywords:
            # extend(top=lambda r: ...): the new columns are one object, by name
            parts = []
            for k in node.keywords:
                if k.arg is None and isinstance(k.value, ast.Dict):   # **{name: lambda r: ...}: names worked out at run time
                    parts += [f'[{self.expr(key)}]: {self.expr(value)}' for key, value in zip(k.value.keys, k.value.values)]
                else:
                    parts.append(f'{k.arg}: {self.expr(k.value)}')
            return f'{self.expr(owner)}.{func.attr}({{ {", ".join(parts)} }})'
        if func.attr == 'concatenate' and node.keywords:
            # concatenate(other, all=True): UNION ALL, as an option
            (kw,) = node.keywords
            assert kw.arg == 'all', ast.dump(node)
            return f'{self.expr(owner)}.{name}({", ".join(args + ["{ all: " + self.expr(kw.value) + " }"])})'
        if func.attr == 'over' and node.keywords:
            # over(partition_by=[...], order_by=[...]): positional in TypeScript
            given = {k.arg: self.expr(k.value) for k in node.keywords}
            args = [given.get('partition_by', 'undefined')] + ([given['order_by']] if 'order_by' in given else [])
        # Window functions take their keyword arguments as one options object.
        elif func.attr in ('rank', 'shift', 'qcut', 'first', 'last') and node.keywords:
            opts = ', '.join(f'{OPTION_KEYS[k.arg]}: {self.expr(k.value)}' for k in node.keywords)
            args.append('{ ' + opts + ' }')
        elif node.keywords:
            # A related-finder accessor given property filters, f.projects(code='ALPHA'), and/or the dates it is read
            # at, f.account(processing_time=...): the filters are the first argument, the dates the second.
            dates = [k for k in node.keywords if k.arg in NAVIGATION_DATES]
            filters = [k for k in node.keywords if k.arg not in NAVIGATION_DATES]
            args.append('{ ' + ', '.join(f'{k.arg}: {self.expr(k.value)}' for k in filters) + ' }' if filters else 'undefined')
            if dates:
                args.append('{ ' + ', '.join(f'{NAVIGATION_DATES[k.arg]}: {self.expr(k.value)}' for k in dates) + ' }')
        return f'{self.expr(owner)}.{name}({", ".join(args)})'


def ts_value(value) -> str:
    """Render one expected cell."""
    if value is None or value is pd.NA or (isinstance(value, float) and np.isnan(value)):
        return 'null'
    if isinstance(value, np.datetime64):
        return f"ts({js_str(str(value))})"
    if isinstance(value, (bool, np.bool_)):
        return 'true' if value else 'false'
    if isinstance(value, (int, np.integer)):
        return str(int(value))
    if isinstance(value, (float, np.floating)):
        # 15 significant digits: the last digits of a sin, tan or log depend on the platform's math library
        return repr(float(f'{float(value):.15g}'))
    if isinstance(value, decimal.Decimal):
        return repr(float(value))
    if isinstance(value, str):
        return js_str(value)
    if isinstance(value, datetime.timedelta):
        return f'new Interval({value / datetime.timedelta(milliseconds=1)})'
    if isinstance(value, (datetime.datetime, datetime.date)):
        return f"ts({js_str(value.isoformat())})"
    raise NotImplementedError(repr(value))


def ts_rows(array) -> str:
    arr = np.asarray(array, dtype=object)
    if arr.size == 0:
        return '[]'
    rows = [', '.join(ts_value(v) for v in row) for row in arr.reshape(arr.shape[0], -1)]
    return '[\n' + ''.join(f'        [{r}],\n' for r in rows) + '      ]'


def finder_spec_nodes(tree: ast.Module) -> list[tuple[str, ast.Call]]:
    """Top-level `NAME = FinderSpec(...)` assignments, in source order."""
    result = []
    for stmt in tree.body:
        if isinstance(stmt, ast.Assign) and isinstance(stmt.value, ast.Call) \
                and getattr(stmt.value.func, 'id', None) == 'FinderSpec':
            result.append((stmt.targets[0].id, stmt.value))
    return result


def kwarg(call: ast.Call, name: str) -> ast.AST:
    return next(k.value for k in call.keywords if k.arg == name)


class _Substitute(ast.NodeTransformer):
    """The names of a comprehension's target replaced by the values of one of its iterations."""

    def __init__(self, values: dict):
        self.values = values

    def visit_Name(self, node: ast.Name):
        if node.id in self.values and isinstance(node.ctx, ast.Load):
            return ast.parse(repr(self.values[node.id]), mode='eval').body
        return node

    def visit_Lambda(self, node: ast.Lambda):
        # `lambda f, a=a, b=b: ...`: the parameters a comprehension binds are given by its values instead
        kept = [(a, d) for a, d in zip(node.args.args, [None] * (len(node.args.args) - len(node.args.defaults)) + node.args.defaults)
                if a.arg not in self.values]
        node.args.args = [a for a, _ in kept]
        node.args.defaults = [d for _, d in kept if d is not None]
        node.body = self.visit(node.body)
        return node


class _Bind(ast.NodeTransformer):
    """A factory function's parameters replaced by the arguments it is called with; a parameter that is a lambda is inlined where it is called."""

    def __init__(self, arguments: dict[str, ast.AST]):
        self.arguments = arguments

    def visit_Call(self, node: ast.Call):
        if isinstance(node.func, ast.Name) and isinstance(self.arguments.get(node.func.id), ast.Lambda):
            lam = self.arguments[node.func.id]
            inner = {a.arg: self.visit(arg) for a, arg in zip(lam.args.args, node.args)}
            return _Bind(inner).visit(copy.deepcopy(lam.body))
        return self.generic_visit(node)

    def visit_Name(self, node: ast.Name):
        if node.id in self.arguments and isinstance(node.ctx, ast.Load):
            return copy.deepcopy(self.arguments[node.id])
        return node


def _walk_outside_functions(node: ast.AST):
    yield node
    for child in ast.iter_child_nodes(node):
        if not isinstance(child, ast.FunctionDef):
            yield from _walk_outside_functions(child)


def expectation_call_nodes(expectations: ast.AST, tree: ast.Module, module) -> dict[str, ast.Call]:
    """Each `TestExpectation(...)` of a module by name; one a comprehension makes is made once for each of its iterations,
    and one a factory function returns once for each call of it."""
    calls: dict[str, ast.Call] = {}
    handled: set[int] = set()
    env = dict(vars(module))
    factories = {stmt.name: stmt for stmt in tree.body if isinstance(stmt, ast.FunctionDef)
                 and isinstance(stmt.body[-1], ast.Return) and isinstance(stmt.body[-1].value, ast.Call)
                 and getattr(stmt.body[-1].value.func, 'id', None) == 'TestExpectation'}
    assigned = {stmt.targets[0].id: stmt.value for stmt in tree.body
                if isinstance(stmt, ast.Assign) and isinstance(stmt.targets[0], ast.Name)}
    nodes: list[ast.AST] = []   # the spec's expectations, and those of a list it names: `*_PERCENTILE_EXPECTATIONS`
    pending, seen = [expectations], set()
    while pending:
        for node in _walk_outside_functions(pending.pop()):
            nodes.append(node)
            if isinstance(node, ast.Name) and node.id in assigned and node.id not in seen:
                seen.add(node.id)
                pending.append(assigned[node.id])
    for node in nodes:
        if isinstance(node, ast.ListComp) and isinstance(node.elt, ast.Call) \
                and getattr(node.elt.func, 'id', None) == 'TestExpectation':
            (gen,) = node.generators
            targets = [gen.target.id] if isinstance(gen.target, ast.Name) else [t.id for t in gen.target.elts]
            handled.add(id(node.elt))
            for item in eval(compile(ast.Expression(gen.iter), '<spec>', 'eval'), env):
                values = dict(zip(targets, item if isinstance(gen.target, ast.Tuple) else [item]))
                call = _Substitute(values).visit(copy.deepcopy(node.elt))
                name = eval(compile(ast.Expression(kwarg(node.elt, 'name')), '<spec>', 'eval'), {**env, **values})
                calls[name] = call
        elif isinstance(node, ast.Call) and getattr(node.func, 'id', None) in factories:
            factory = factories[node.func.id]
            params = [a.arg for a in factory.args.args]
            arguments = dict(zip(params, node.args)) | {k.arg: k.value for k in node.keywords}
            call = _Bind(arguments).visit(copy.deepcopy(factory.body[-1].value))
            calls[ast.literal_eval(kwarg(call, 'name'))] = call
            handled.add(id(call))
    for node in nodes:
        if isinstance(node, ast.Call) and getattr(node.func, 'id', None) == 'TestExpectation' and id(node) not in handled:
            calls[ast.literal_eval(kwarg(node, 'name'))] = node
    return calls


def mapping_dir(mapping_file: str) -> str:
    """Directory under tests/generated_examples/ that example/generate_examples.py writes to."""
    return mapping_file.replace('.md', '').replace('_mapping', '')


def translate_helper(translator: 'Translator', stmt: ast.FunctionDef) -> str:
    """A module-level helper function of a spec module as a TypeScript function."""
    args = ', '.join([f'{a.arg}: any' for a in stmt.args.args] + ([f'...{stmt.args.vararg.arg}: any[]'] if stmt.args.vararg else []))
    lines = []
    params = {a.arg for a in stmt.args.args}
    translator.callables |= {n.func.id for n in ast.walk(stmt) if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id in params}
    for inner in stmt.body:
        if isinstance(inner, ast.Expr) and isinstance(inner.value, ast.Constant):
            continue   # a docstring
        if isinstance(inner, ast.Expr):
            lines.append(f'  {translator.expr(inner.value)};')
        elif isinstance(inner, ast.Assign) and len(inner.targets) == 1 and isinstance(inner.targets[0], ast.Name):
            lines.append(f'  const {inner.targets[0].id} = {translator.expr(inner.value)};')
        elif isinstance(inner, ast.Assign) and len(inner.targets) == 1 and isinstance(inner.targets[0], ast.Tuple):
            names = ', '.join(t.id for t in inner.targets[0].elts)
            lines.append(f'  const [{names}] = {translator.expr(inner.value)};')
        elif isinstance(inner, ast.Return):
            lines.append(f'  return {translator.expr(inner.value)};')
        else:
            raise NotImplementedError(ast.dump(inner))
    return f'export function {stmt.name}({args}) {{\n' + '\n'.join(lines) + '\n}'
