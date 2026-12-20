import json
import os
import re

from jinja2 import Environment, FileSystemLoader

from model.m3 import PrimitiveType, Property, Association
from model.mapping import (
    Mapping,
    MilestonePropertyMapping,
    ProcessingDateMilestonesPropertyMapping,
    SingleBusinessDateMilestonePropertyMapping,
    BusinessDateAndProcessingMilestonePropertyMapping,
    BiTemporalMilestonePropertyMapping,
    BusinessDateRangeMilestonePropertyMapping,
    SingleProcessingDatetimeMilestonePropertyMapping,
)
from model.relational import (
    AggregateOperation, Alias, ArithmeticOperation, BooleanConstantOperation, CaseOperation, Column, ComparisonOperation,
    ConcatOperation, CountAllOperation, DecimalConstantOperation, DoubleConstantOperation, InOperation,
    IntegerConstantOperation, IsNotNullOperation, IsNullOperation, LogicalOperation, NamedRelation, NoOperation,
    NotInOperation, NotOperation, QueryExpression, QuerySpecification, ScalarFunctionOperation, StringConstantOperation,
    Database, Table, TableAlias, UnionOperation, query_of,
)
from model.query_sets import merge_set_navigations
from model.relational_mapping import Join, EmbeddedSetMapping

_TS_RESERVED = {
    # JavaScript reserved words — cannot be used as identifiers
    'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default',
    'delete', 'do', 'else', 'export', 'extends', 'false', 'finally', 'for',
    'function', 'if', 'import', 'in', 'instanceof', 'let', 'new', 'null', 'return',
    'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'while',
    'with', 'yield',
    # TypeScript strict-mode reserved
    'enum', 'implements', 'interface', 'package', 'private', 'protected', 'public', 'static',
}


def is_primitive(prop: Property) -> bool:
    return isinstance(prop.type, PrimitiveType)


def has_processing_temporal(mapping: MilestonePropertyMapping) -> bool:
    return isinstance(mapping, ProcessingDateMilestonesPropertyMapping)


def has_uni_business_temporal(mapping: MilestonePropertyMapping) -> bool:
    return isinstance(mapping, SingleBusinessDateMilestonePropertyMapping)


def has_business_date_and_processing(mapping: MilestonePropertyMapping) -> bool:
    return isinstance(mapping, BusinessDateAndProcessingMilestonePropertyMapping)


def has_bitemporal(mapping: MilestonePropertyMapping) -> bool:
    return isinstance(mapping, BiTemporalMilestonePropertyMapping)


def has_business_date_range(mapping: MilestonePropertyMapping) -> bool:
    return isinstance(mapping, BusinessDateRangeMilestonePropertyMapping) and not isinstance(mapping, BiTemporalMilestonePropertyMapping)


def has_processing_snapshot(mapping: MilestonePropertyMapping) -> bool:
    return isinstance(mapping, SingleProcessingDatetimeMilestonePropertyMapping)


def _query_constant(alias: TableAlias) -> str:
    """The name, in a generated finder module, of the query a class is mapped to."""
    return "_QUERY_" + re.sub(r"\W", "_", alias.name).upper()


def owner_code(table) -> str:
    """TypeScript source for the relation a column or an attribute belongs to: a table of that name, whose columns this
    finder does not need to know; or, for a query a class is mapped to, the query, which has to be known to be written."""
    if (query := query_of(table)) is not None:
        return _query_constant(query)
    return f"new Table('{table_qualified_name(table)}', [])"


def column_code(column: Column, keyed: bool = True) -> str:
    """TypeScript source that builds ``column`` in a generated finder. ``keyed`` False leaves out its primary key flag."""
    key = ", true" if column.primary_key and keyed else ""
    return f"new Column('{column.name}', '{column.type}', {owner_code(column.table)}{key})"


def _bitemporal_infinities(scheme) -> str:
    """The infinite datetimes of a bitemporal scheme's two axes, as the trailing arguments of its constructor: the
    processing one (``undefined`` when that axis ends in NULL) and then the business one."""
    if not (scheme.processing_infinite_datetime or scheme.business_infinite_datetime):
        return ""
    processing = f"'{scheme.processing_infinite_datetime}'" if scheme.processing_infinite_datetime else "undefined"
    business = f", '{scheme.business_infinite_datetime}'" if scheme.business_infinite_datetime else ""
    return f", {processing}{business}"


def _is_self_join(lhs: Column, rhs: Column) -> bool:
    """Whether a hop joins a table to itself, so a condition on it needs to say which side each column is on."""
    return lhs.table is not None and rhs.table is not None and lhs.table.qualified_name == rhs.table.qualified_name


def condition_code(op, self_join: bool = False) -> str:
    """TypeScript source that builds the condition ``op`` of a join in a generated finder. For a join of a table to itself it
    is a function of the two sides, ``(plain, target) => ...``, which tell the columns of the two ends apart."""
    def code(node) -> str:
        if isinstance(node, Column):
            if not self_join:
                return column_code(node, False)
            side = "target" if isinstance(node.owner, TableAlias) and node.owner.name == "{target}" else "plain"
            return f"{side}.column('{node.name}', '{node.type}')"
        if isinstance(node, ComparisonOperation):
            return f"new ComparisonOperation({code(node.left)}, ComparisonOperator.{node.operator.name}, {code(node.right)})"
        if isinstance(node, LogicalOperation):
            return f"new LogicalOperation({code(node.left)}, LogicalOperator.{node.operator.name}, {code(node.right)})"
        if isinstance(node, (IsNullOperation, IsNotNullOperation, NotOperation)):
            return f"new {type(node).__name__}({code(node.element)})"
        if isinstance(node, (StringConstantOperation,)):
            return f"new StringConstantOperation({js_string(node.value)})"
        if isinstance(node, DecimalConstantOperation):   # from its digits, as text
            return f"new DecimalConstantOperation(new Decimal('{node.value:f}'))"
        if isinstance(node, (IntegerConstantOperation, DoubleConstantOperation)):
            return f"new {type(node).__name__}({node.value})"
        raise ValueError(f"A join condition cannot be generated from {node!r}")

    return ("(plain, target) => " if self_join else "") + code(op)


_OPERATORS = {'+': 'ADD', '-': 'SUBTRACT', '*': 'MULTIPLY', '/': 'DIVIDE'}


class _QueryCode:
    """TypeScript source for a query model read from SQL: a query specification or a union, with the aliases it reads under
    made once each, so that what is read twice is one object."""

    def __init__(self, known: list[TableAlias]):
        self.definitions: list[str] = []
        self._names: dict[int, str] = {}
        # the queries of the mapping, each a constant of its own; any other alias of a query is a derived table written in a FROM
        self._known = known

    def relation(self, relation) -> str:
        if (query := query_of(relation)) is not None and any(query is k for k in self._known):
            return _query_constant(query)
        if isinstance(relation, TableAlias):
            if id(relation) not in self._names:
                inner = self.relation(relation.relation) if not isinstance(relation.relation, QueryExpression) \
                    else self.query(relation.relation)
                name = f"a{len(self._names) + 1}"
                self._names[id(relation)] = name
                self.definitions.append(f"const {name} = new TableAlias({inner}, '{relation.name}');")
            return self._names[id(relation)]
        if isinstance(relation, Table):
            return f"new Table('{table_qualified_name(relation)}', [])"
        raise ValueError(f"A relation of a query cannot be generated from {relation!r}")

    def query(self, query) -> str:
        if isinstance(query, UnionOperation):
            return f"new UnionOperation({self.query(query.left)}, {self.query(query.right)}, {'true' if query.all else 'false'})"
        assert isinstance(query, QuerySpecification), f"Not a query: {query!r}"
        columns = ", ".join(self.value(c) for c in query.columns)
        group_by = ", ".join(self.value(g) for g in query.group_by)
        joins = ", ".join(
            f"new JoinOperation('{j.name}', {self.relation(j.target)}, {self.value(j.operation)}, JoinKind.{j.kind.name})"
            for j in query.joins)
        having = self.value(query.having) if query.having is not None else "undefined"
        return (f"new QuerySpecification([{columns}], {self.value(query.filter)}, [{group_by}], {self.relation(query.table)}, "
                f"new Map(), {'true' if query.distinct else 'false'}, {having}, new Map(), [{joins}])")

    def value(self, node) -> str:
        if isinstance(node, Column):
            owner = node.owner if node.owner is not None else node.table
            return f"new Column('{node.name}', '{node.type}', {self.relation(owner)})"
        if isinstance(node, Alias):
            return f"new Alias({self.value(node.element)}, {js_string(node.name)})"
        if isinstance(node, NoOperation):
            return "new NoOperation()"
        if isinstance(node, ComparisonOperation):
            return f"new ComparisonOperation({self.value(node.left)}, ComparisonOperator.{node.operator.name}, {self.value(node.right)})"
        if isinstance(node, LogicalOperation):
            return f"new LogicalOperation({self.value(node.left)}, LogicalOperator.{node.operator.name}, {self.value(node.right)})"
        if isinstance(node, (IsNullOperation, IsNotNullOperation, NotOperation)):
            return f"new {type(node).__name__}({self.value(node.element)})"
        if isinstance(node, (InOperation, NotInOperation)):
            return f"new {type(node).__name__}({self.value(node.element)}, [{', '.join(self.value(v) for v in node.values)}])"
        if isinstance(node, ArithmeticOperation):
            return f"new ArithmeticOperation({self.value(node.left)}, ArithmeticOperator.{node.operator.name}, {self.value(node.right)})"
        if isinstance(node, ConcatOperation):
            return f"new ConcatOperation([{', '.join(self.value(p) for p in node.parts)}])"
        if isinstance(node, ScalarFunctionOperation):
            return f"new ScalarFunctionOperation({self.value(node.element)}, ScalarFunction.{node.function.name})"
        if isinstance(node, CaseOperation):
            default = self.value(node.default) if node.default is not None else "undefined"
            return f"new CaseOperation({self.value(node.condition)}, {self.value(node.then)}, {default})"
        if isinstance(node, CountAllOperation):
            return "new CountAllOperation('')"
        if isinstance(node, AggregateOperation):
            return f"new AggregateOperation({self.value(node.element)}, AggregateOperator.{node.operator.name})"
        if isinstance(node, StringConstantOperation):
            return f"new StringConstantOperation({js_string(node.value)})"
        if isinstance(node, BooleanConstantOperation):
            return f"new BooleanConstantOperation({'true' if node.value else 'false'})"
        if isinstance(node, DecimalConstantOperation):   # from its digits, as text
            return f"new DecimalConstantOperation(new Decimal('{node.value:f}'))"
        if isinstance(node, (IntegerConstantOperation, DoubleConstantOperation)):
            return f"new {type(node).__name__}({node.value})"
        raise ValueError(f"A query cannot be generated from {node!r}")


def _queries_of(mapping) -> list[TableAlias]:
    """The queries classes of the mapping are mapped to, and those they read, each after the queries it reads."""
    found: list[TableAlias] = []

    def add(alias: TableAlias) -> None:
        if any(alias is f for f in found):
            return
        for read in alias.reads:
            if (read_query := query_of(read)) is not None:
                add(read_query)
        found.append(alias)

    for rcm in mapping.mappings:
        query = query_of(rcm.main_relation)
        if query is not None:
            add(query)
    return found


def _read_code(read) -> str:
    """What a query reads, as the relation it is: another query of the mapping, or a table of the data store."""
    if (query := query_of(read)) is not None:
        return _query_constant(query)
    assert isinstance(read, Table), f"A query reads a table or a query, not {read!r}"
    return f"new Table('{table_name_code(read)}', []{schema_kw(read)})"


def _scheme_code(scheme) -> str:
    """TypeScript source for a milestoning scheme: its columns and infinities, in the order of the constructor."""
    values = [scheme.processing_start, scheme.processing_end, scheme.business_date, scheme.business_date_from, scheme.business_date_to,
              scheme.processing_infinite_datetime, scheme.processing_datetime, scheme.business_infinite_datetime]
    args = [js_string(v) if v is not None else "undefined" for v in values]
    while args and args[-1] == "undefined":
        args.pop()
    return f"new MilestoningScheme({', '.join([js_string(scheme.name), *args])})"


def query_definitions(mapping) -> str:
    """TypeScript source for the module of the queries the mapping's classes are mapped to: each is built where it is imported, from
    the query model the loader read its SQL into, and a query over the class writes it as a derived table."""
    blocks = []
    known = _queries_of(mapping)
    for alias in known:
        code = _QueryCode(known)
        query = code.query(alias.relation)
        columns = ", ".join(
            f"new Column('{c.name}', '{c.type}', undefined{', true' if c.primary_key else ', false'}"
            f"{'' if c.nullable or c.primary_key else ', false'})" for c in alias.columns if isinstance(c, Column))
        constant = _query_constant(alias)
        lines = [*("  " + d for d in code.definitions)]
        body = "\n".join(lines + [f"  return new TableAlias({query}, '{alias.name}', [{columns}]);"])
        block = f"export const {constant} = (() => {{\n{body}\n}})();"
        if alias.sql is not None:
            block += f"\n{constant}.sql = {js_string(alias.sql)};"
        if alias.reads:
            block += f"\n{constant}.reads = [{', '.join(_read_code(r) for r in alias.reads)}];"
        if alias.milestoning_scheme is not None:
            block += f"\n{constant}.milestoningScheme = {_scheme_code(alias.milestoning_scheme)};"
            block += f"\n{constant}.milestoningColumns = {_scheme_columns_code(alias, constant)};"
        blocks.append(block)
    return "\n\n".join(blocks)


def has_queries(mapping) -> bool:
    return bool(_queries_of(mapping))


def query_constants(mapping) -> list[str]:
    return [_query_constant(a) for a in _queries_of(mapping)]


def main_query(rcm) -> str:
    """The name of the query a class is mapped to, or an empty string for a class mapped to a table."""
    query = query_of(rcm.main_relation)
    return _query_constant(query) if query is not None else ""


def js_string(value: str) -> str:
    return "'" + value.replace('\\', '\\\\').replace("'", "\\'").replace('\n', '\\n').replace('\r', '\\r') + "'"


def condition_args(join: Join, *rest) -> str:
    """The trailing arguments that give a related finder the condition of the join it follows: ``given`` arguments are already
    passed before ``condition``, which is the tenth. ``reverse`` is that the finder is the one the join is followed to from its
    other end, which matters only to a join of a table to itself. Nothing when the join has no condition."""
    if join.condition is None:
        return ""
    *flags, given = rest
    reverse = bool(flags and flags[0])
    self_join = _is_self_join(join.lhs, join.rhs)
    return (", undefined" * (9 - given) + f", {condition_code(join.condition, self_join)}"
            + (", true" if reverse and self_join else ""))


def _scheme_columns_code(table, owned_by: str | None = None) -> str:
    """TypeScript source for the milestoning columns of a table a join passes through, from its milestoning scheme. For a query
    that a class is mapped to the columns are the query's own, which the constant ``owned_by`` gives."""
    scheme = table.milestoning_scheme
    assert scheme is not None
    by_name = {c.name: c for c in table.columns if isinstance(c, Column)}

    def col(name: str | None) -> str:
        column = by_name.get(name or "")
        if column is None:
            raise ValueError(f"Table '{table.name}': milestoning column '{name}' of scheme '{scheme.name}' is not a column")
        if owned_by is not None:
            return f"{owned_by}.column('{column.name}', '{column.type}')"
        return f"new Column('{column.name}', '{column.type}')"

    processing_infinite = f", '{scheme.processing_infinite_datetime}'" if scheme.processing_infinite_datetime else ""
    business_infinite = f", '{scheme.business_infinite_datetime}'" if scheme.business_infinite_datetime else ""
    if scheme.processing_datetime:
        return f"new SingleProcessingDatetimeColumn({col(scheme.processing_datetime)})"
    if scheme.processing_start and (scheme.business_date_from or scheme.business_date_to):
        return (f"new BiTemporalColumns({col(scheme.business_date_from)}, {col(scheme.business_date_to)}, "
                f"{col(scheme.processing_start)}, {col(scheme.processing_end)}{_bitemporal_infinities(scheme)})")
    if scheme.processing_start and scheme.business_date:
        return (f"new BusinessDateAndProcessingTemporalColumns({col(scheme.business_date)}, {col(scheme.processing_start)}, "
                f"{col(scheme.processing_end)}{processing_infinite})")
    if scheme.processing_start:
        return f"new ProcessingTemporalColumns({col(scheme.processing_start)}, {col(scheme.processing_end)}{processing_infinite})"
    if scheme.business_date_from or scheme.business_date_to:
        return f"new BusinessDateRangeColumns({col(scheme.business_date_from)}, {col(scheme.business_date_to)}{business_infinite})"
    if scheme.business_date:
        return f"new SingleBusinessDateColumn({col(scheme.business_date)})"
    raise ValueError(f"Milestoning scheme '{scheme.name}' has no columns")


def table_code(table) -> str:
    """TypeScript source that builds ``table`` in a generated finder."""
    if isinstance(table, TableAlias):
        return _query_constant(table)
    qualified = table_name_code(table)
    if table.milestoning_scheme is not None:
        milestoned = {c.name for c in _scheme_milestoning_columns(table)}
        columns = ", ".join(column_code(c) for c in table.columns if c.name not in milestoned)
        return f"new MilestonedTable('{qualified}', [{columns}], {_scheme_columns_code(table)}{schema_kw(table)})"
    columns = ", ".join(column_code(c) for c in table.columns)
    return f"new Table('{qualified}', [{columns}]{schema_kw(table)})"


def _scheme_milestoning_columns(table: Table) -> list:
    scheme = table.milestoning_scheme
    names = {scheme.processing_start, scheme.processing_end, scheme.business_date, scheme.business_date_from,
             scheme.business_date_to, scheme.processing_datetime} - {None}
    return [c for c in table.columns if c.name in names]


def parent_expr(join: Join, parent: str, with_dates: bool = False) -> str:
    """The parent step of the join to a property's class: ``parent`` itself, or, when the property is mapped through
    other tables first, ``parent`` followed by a step through each of them. ``with_dates`` gives each of those steps the
    ``dates`` the property was asked for with."""
    if not join.via:
        return parent
    hops = ", ".join(
        f"[{column_code(lhs)}, {table_code(rhs.table)}, {column_code(rhs)}"
        + (f", {condition_code(condition, _is_self_join(lhs, rhs))}" if condition is not None else "") + "]"
        for (lhs, rhs), condition in zip(join.via, join.via_conditions))
    dates = (", dates?.businessDate == null ? null : convertDate(dates.businessDate)"
             ", dates?.processingTime == null ? null : convertProcessingDate(dates.processingTime)") if with_dates else ""
    return f"viaJoins({parent}, [{hops}]{dates})"


def display_name(prop: Property) -> str:
    return prop.name


def get_doc(obj) -> str:
    """Return the doc tagged value text, or empty string if absent."""
    tv = getattr(obj, 'tagged_values', {}).get('doc')
    return tv.value if tv else ''


def description_code(prop: Property) -> str:
    """The TypeScript for the description of a property (its doc in the model), `undefined` when it has none: the text of a view's column comment."""
    doc = get_doc(prop)
    return json.dumps(doc) if doc.strip() else 'undefined'


def prop_jsdoc(prop: Property) -> str:
    """Return a JSDoc line for a property method: friendly name + optional description."""
    doc = get_doc(prop)
    if doc:
        return f'/** {prop.name} — {doc} */'
    return f'/** {prop.name} */'


def to_ts_name(prop: Property) -> str:
    """The TypeScript method name of a property: its camelCase id (``legalName``)."""
    result = prop.id
    if result in _TS_RESERVED:
        result += '_'
    return result


def to_camel_case(name: str) -> str:
    """Convert PascalCase to camelCase for property names in context class."""
    if not name:
        return name
    return name[0].lower() + name[1:]


def table_qualified_name(table) -> str:
    return table.qualified_name


_SCHEMAS: dict = {}  # the schemas that the tables written so far are in, by data store and name: the mapping's stores module makes each once


def _schema_key(table) -> str | None:
    """How the stores module names the schema of a table, when the table is in a schema of a data store; none otherwise."""
    schema = getattr(table, "schema", None)
    if not isinstance(table, Table) or schema is None or schema.datastore is None:
        return None
    key = f"{schema.datastore.name}.{schema.name}"
    _SCHEMAS[key] = schema
    return key


def table_name_code(table) -> str:
    """The name a generated table is given: its own, when its schema is given as well (the qualified name is both), and otherwise the qualified name."""
    return table.name if _schema_key(table) is not None else table_qualified_name(table)


def schema_kw(table) -> str:
    """The argument that gives a generated table the schema of the stores module that it is in (``, SCHEMAS['finance_db.trading']``), so that the data
    store of the table is known; none for a table that is in no schema of a data store."""
    key = _schema_key(table)
    return "" if key is None else f", SCHEMAS[{key!r}]"


def stores_module_name(mapping_name: str) -> str:
    """The module of the data stores of a mapping, which its finders import: ``Finance Mapping`` has ``FinanceMappingStores``."""
    return _mapping_to_filename(mapping_name).replace("Context.ts", "Stores")


def stores_module_code(mapping_name: str) -> str:
    """The module that has the name of the mapping and the schemas of its data stores, as the finders written so far use them: the finders hold the name of
    the mapping, and the schema of each table says which data store it is in, so that a query is run on the connection of that store."""
    stores = {schema.datastore.name: schema.datastore for schema in _SCHEMAS.values() if schema.datastore is not None}
    lines = ["/** The data stores of the mapping, as its finders use them. */",
             "import { DataCatalog, Database, Schema } from '@model/relational';", "",
             f"export const MAPPING = {json.dumps(mapping_name)};", "", "export const DATA_STORES = {"]
    for name, store in stores.items():
        if isinstance(store, Database):
            location = "" if store.location is None else f", {json.dumps(store.location)}"
            lines.append(f"  {json.dumps(name)}: new Database({json.dumps(name)}{location}),")
        else:
            lines.append(f"  {json.dumps(name)}: new DataCatalog({json.dumps(name)}),")
    lines += ["};", "", "export const SCHEMAS = {"]
    for key, schema in _SCHEMAS.items():
        lines.append(f"  {json.dumps(key)}: new Schema({json.dumps(schema.name)}, DATA_STORES[{json.dumps(schema.datastore.name)}]),")
    return "\n".join(lines + ["};", ""])


def flatten_embedded(join: Join) -> list:
    """Flatten a Join's embedded EmbeddedSetMapping (if any) into (dotted_path, leaf_property, column)
    triples, relative to the related class (e.g. 'name', 'branch.city' — not 'account.name').

    Returns [] when the join has no embedded mapping, so templates can gate codegen on it.
    """
    if join is None or join.embedded is None:
        return []
    result: list[tuple[str, Property, Column]] = []

    def _walk(esm: EmbeddedSetMapping, prefix: str):
        for pm in esm.property_mappings:
            dotted = f'{prefix}.{pm.property.id}' if prefix else pm.property.id
            if isinstance(pm.target, Column):
                result.append((dotted, pm.property, pm.target))
            elif isinstance(pm.target, EmbeddedSetMapping):
                _walk(pm.target, dotted)

    _walk(join.embedded, '')
    return result


def embedded_optional(join: Join) -> dict[str, bool]:
    """For each dotted path ``flatten_embedded`` gives, whether the value can be missing because the leaf property or
    one of the embedded properties on the way to it is optional (its multiplicity starts at 0)."""
    result: dict[str, bool] = {}
    if join is None or join.embedded is None:
        return result

    def _walk(esm: EmbeddedSetMapping, prefix: str, optional: bool):
        for pm in esm.property_mappings:
            dotted = f'{prefix}.{pm.property.id}' if prefix else pm.property.id
            here = optional or pm.property.multiplicity.lower == 0
            if isinstance(pm.target, Column):
                result[dotted] = here
            elif isinstance(pm.target, EmbeddedSetMapping):
                _walk(pm.target, dotted, here)

    _walk(join.embedded, '', False)
    return result


class _ClassView:
    """A class mapping as the finder templates see it: the properties reached by a join or held in a column, with the
    embedded (join-less) ones apart in ``embedded_mappings``."""

    def __init__(self, rcm):
        self.clazz = rcm.clazz
        self.milestone_mapping = rcm.milestone_mapping
        self.main_relation = rcm.main_relation
        # a navigation between sets is mapped for each pair of them, and is one join to the finder
        self.property_mappings = [pm for pm in merge_set_navigations(rcm) if not isinstance(pm.target, EmbeddedSetMapping)]
        self.embedded_mappings = [pm for pm in rcm.property_mappings if isinstance(pm.target, EmbeddedSetMapping)]


class EmbeddedClass:
    """A class embedded in its owner's row: its properties are columns of the owner's table, so it needs no join."""

    def __init__(self, name: str, label: str, columns: list, children: list, optional: bool = False,
                 joins: list | None = None):
        self.name = name
        self.label = label
        self.columns = columns
        self.children = children
        # the properties of this class that reach another table, each with the join that does
        self.joins = joins or []
        # whether the embedded property that holds this class, or one above it, is optional
        self.optional = optional


def embedded_classes(rcm: _ClassView) -> list[EmbeddedClass]:
    """The embedded classes of a class mapping, nested ones before the classes that hold them."""
    found: list[EmbeddedClass] = []

    def _walk(esm: EmbeddedSetMapping, stem: str, label: str, optional: bool) -> str:
        columns, children, joins = [], [], []
        for pm in esm.property_mappings:
            if isinstance(pm.target, Column):
                columns.append((pm.property, pm.target))
            elif isinstance(pm.target, Join):
                joins.append((pm.property, pm.target))
            elif isinstance(pm.target, EmbeddedSetMapping):
                child = _walk(pm.target, stem + pm.property.id[:1].upper() + pm.property.id[1:], f"{label} {pm.property.name}",
                              optional or pm.property.multiplicity.lower == 0)
                children.append((pm.property, child))
        found.append(EmbeddedClass(stem + "Embedded", label, columns, children, optional, joins))
        return stem + "Embedded"

    for pm in rcm.embedded_mappings:
        _walk(pm.target, f"_{rcm.clazz.name}{pm.property.id[:1].upper()}{pm.property.id[1:]}", pm.property.name,
              pm.property.multiplicity.lower == 0)
    return found


_FILTER_TS_TYPES = {
    'String': 'string', 'Integer': 'number', 'Float': "number | import('@model/relational').DoubleConstantOperation", 'Double': "number | import('@model/relational').DoubleConstantOperation", 'Decimal': "number | import('@model/relational').Decimal",
    'Boolean': 'boolean', 'Date': 'Date', 'DateTime': 'Date',
}


def filter_ts_type(prop: Property) -> str:
    """TypeScript type of the value a related-finder filter accepts for a primitive property."""
    return _FILTER_TS_TYPES.get(prop.type.name, 'string')


def get_used_attr_types(rcm) -> list:
    """Return ordered list of TypeScript attribute type names used in this mapping."""
    seen = set()
    result = []

    def _add(prop):
        t = prop.type.name + 'Attribute'
        if t not in seen:
            seen.add(t)
            result.append(t)

    for rpm in rcm.property_mappings:   # a _ClassView's, which has the navigations between sets merged
        if is_primitive(rpm.property):
            _add(rpm.property)
        elif rpm.property.type.name != rcm.clazz.name:
            for _, leaf_prop, _ in flatten_embedded(rpm.target):
                _add(leaf_prop)
    for ec in embedded_classes(rcm):
        for prop, _ in ec.columns:
            _add(prop)
    return result


def _mapping_to_class_name(name: str) -> str:
    parts = re.split(r'[\W_]+', name)
    return ''.join(p[0].upper() + p[1:] for p in parts if p) + 'Context'


def _mapping_to_filename(name: str) -> str:
    parts = re.split(r'[\W_]+', name)
    return ''.join(p[0].upper() + p[1:] for p in parts if p) + 'Context.ts'


def _build_association_lookup(mapping: Mapping) -> dict:
    result = {}
    seen_assocs = set()
    for rcm in mapping.mappings:
        if rcm.clazz.package:
            for child in rcm.clazz.package.children:
                if isinstance(child, Association) and id(child) not in seen_assocs:
                    seen_assocs.add(id(child))
                    result[(child.source, child.target, child.source_property.id)] = child
    return result


def _build_reverse_assoc_map(mapping: Mapping, assoc_lookup: dict) -> dict:
    reverse_map = {}
    for rcm in mapping.mappings:
        for rpm in merge_set_navigations(rcm):
            if is_primitive(rpm.property) or not isinstance(rpm.target, Join) or rpm.target.via:
                continue
            target_cls = rpm.property.type
            assoc = assoc_lookup.get((rcm.clazz.name, target_cls.name, rpm.property.id))
            if assoc is None:
                continue
            if assoc.target_property is None:
                continue  # a one-way association gives the target class no accessor back
            reverse_name = assoc.target_property.id
            reverse_map.setdefault(target_cls.name, []).append((rcm, rpm, assoc, reverse_name))
    return reverse_map


def humanize(name: str) -> str:
    """A class name as words: ``LegalEntity`` is ``Legal Entity``."""
    return re.sub(r'(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])', ' ', name)


def milestone_dates(mapping: MilestonePropertyMapping | None) -> dict | None:
    """Which dates a query of a milestoned class is given (``None`` when the class has no milestoning): the business
    date for a class with a business date, the processing time for one with a processing time, as findAll takes them."""
    if mapping is None:
        return None
    business = any(f(mapping) for f in (has_uni_business_temporal, has_business_date_and_processing, has_bitemporal,
                                       has_business_date_range))
    processing = any(f(mapping) for f in (has_processing_temporal, has_business_date_and_processing, has_bitemporal,
                                         has_processing_snapshot))
    return {'businessDate': business, 'processingTime': processing}


def mapping_metadata(mapping: Mapping, reverse_assoc_map: dict) -> dict:
    """What a query tool needs to know about a mapping without its finders' source: for each class its display name,
    the properties it holds and the relations it reaches, by the name of the accessor that gives each."""
    classes = []
    for rcm in mapping.mappings:
        view = _ClassView(rcm)
        properties, relations = [], []
        for pm in view.property_mappings:
            prop = pm.property
            doc = get_doc(prop)
            if is_primitive(prop):
                entry = {'id': prop.id, 'accessor': to_ts_name(prop), 'label': prop.name, 'type': prop.type.name,
                         'optional': prop.multiplicity.lower == 0}
                if isinstance(pm.target, Column) and pm.target.nullable:
                    entry['optional'] = True
                target_list = properties
            elif isinstance(pm.target, Join):
                entry = {'id': prop.id, 'accessor': to_ts_name(prop), 'label': prop.name, 'target': prop.type.name,
                         'many': prop.multiplicity.is_many(), 'optional': prop.multiplicity.lower == 0}
                target_list = relations
            else:
                continue
            if doc:
                entry['description'] = doc
            target_list.append(entry)
        for source_rcm, _, assoc, reverse_name in reverse_assoc_map.get(rcm.clazz.name, []):
            relations.append({'id': reverse_name, 'accessor': reverse_name, 'label': assoc.target_property.name,
                              'target': source_rcm.clazz.name, 'many': assoc.target_multiplicity.is_many(),
                              'optional': assoc.target_multiplicity.lower == 0})
        entry = {'name': rcm.clazz.name, 'label': humanize(rcm.clazz.name), 'properties': properties, 'relations': relations,
                 'dates': milestone_dates(view.milestone_mapping)}
        doc = get_doc(rcm.clazz)
        if doc:
            entry['description'] = doc
        classes.append(entry)
    return {'name': mapping.name, 'context': _mapping_to_class_name(mapping.name), 'classes': classes}


def generate(mapping: Mapping, output_directory: str):
    templates_dir = os.path.join(os.path.dirname(__file__), 'templates')
    environment = Environment(
        loader=FileSystemLoader(templates_dir),
        trim_blocks=True,
        lstrip_blocks=True,
    )
    finder_template = environment.get_template('finder_template.txt')
    base_template = environment.get_template('finder_base_template.txt')
    context_template = environment.get_template('context_template.txt')

    os.makedirs(output_directory, exist_ok=True)
    _SCHEMAS.clear()

    class_module_map = {}
    class_module_map_base = {}
    for rcm in mapping.mappings:
        class_module_map[rcm.clazz.name] = f'./{rcm.clazz.name}Finder'
        class_module_map_base[rcm.clazz.name] = f'./{rcm.clazz.name}Finder'

    assoc_lookup = _build_association_lookup(mapping)
    reverse_assoc_map = _build_reverse_assoc_map(mapping, assoc_lookup)

    queries_module = _mapping_to_filename(mapping.name).replace('Context.ts', 'Queries')
    shared_context = dict(
        registry_scope=_mapping_to_class_name(mapping.name),
        queries_module=queries_module if has_queries(mapping) else '',
        query_constants=query_constants(mapping),
        main_query=main_query,
        class_module_map=class_module_map,
        class_module_map_base=class_module_map_base,
        is_primitive=is_primitive,
        has_processing_temporal=has_processing_temporal,
        has_uni_business_temporal=has_uni_business_temporal,
        has_business_date_and_processing=has_business_date_and_processing,
        has_bitemporal=has_bitemporal,
        has_business_date_range=has_business_date_range,
        has_processing_snapshot=has_processing_snapshot,
        parent_expr=parent_expr,
        condition_args=condition_args,
        column_code=column_code,
        display_name=display_name,
        to_ts_name=to_ts_name,
        to_camel_case=to_camel_case,
        table_qualified_name=table_qualified_name,
        table_name_code=table_name_code,
        schema_kw=schema_kw,
        stores_module=stores_module_name(mapping.name),
        owner_code=owner_code,
        description_code=description_code,
        get_used_attr_types=get_used_attr_types,
        get_doc=get_doc,
        prop_jsdoc=prop_jsdoc,
        flatten_embedded=flatten_embedded,
        filter_ts_type=filter_ts_type,
        embedded_classes=embedded_classes,
        embedded_optional=embedded_optional,
    )

    for rcm in mapping.mappings:
        reverse_assocs = reverse_assoc_map.get(rcm.clazz.name, [])
        render_ctx = dict(shared_context, rcm=_ClassView(rcm), reverse_assocs=reverse_assocs)

        base_filename = f'{rcm.clazz.name}FinderBase.ts'
        base_filepath = os.path.join(output_directory, base_filename)
        with open(base_filepath, mode='w', encoding='utf-8') as f:
            f.write(base_template.render(**render_ctx))
            print(f'... wrote {base_filename}')

        impl_filename = f'{rcm.clazz.name}Finder.ts'
        impl_filepath = os.path.join(output_directory, impl_filename)
        with open(impl_filepath, mode='w', encoding='utf-8') as f:
            f.write(finder_template.render(**render_ctx))
            print(f'... wrote {impl_filename}')

    context_filename = _mapping_to_filename(mapping.name)
    context_class_name = _mapping_to_class_name(mapping.name)
    context_filepath = os.path.join(output_directory, context_filename)
    with open(context_filepath, mode='w', encoding='utf-8') as f:
        f.write(context_template.render(
            **shared_context,
            mapping=mapping,
            context_class_name=context_class_name,
        ))
        print(f'... wrote {context_filename}')

    metadata_filename = _mapping_to_filename(mapping.name).replace('Context.ts', 'Metadata.ts')
    metadata_class = _mapping_to_class_name(mapping.name).replace('Context', 'Metadata')
    with open(os.path.join(output_directory, metadata_filename), mode='w', encoding='utf-8') as f:
        f.write("import type { MappingMetadata } from '@datafinder/metadata';\n\n"
                f"export const {metadata_class}: MappingMetadata = "
                f"{json.dumps(mapping_metadata(mapping, reverse_assoc_map), indent=2, ensure_ascii=False)};\n")
        print(f'... wrote {metadata_filename}')

    if has_queries(mapping):
        definitions = query_definitions(mapping)
        stores_import = f"import {{ SCHEMAS }} from './{stores_module_name(mapping.name)}';\n" if "SCHEMAS[" in definitions else ""
        with open(os.path.join(output_directory, queries_module + '.ts'), mode='w', encoding='utf-8') as f:
            f.write(
                "import {\n  AggregateOperation, AggregateOperator, Alias, ArithmeticOperation, ArithmeticOperator, BooleanConstantOperation,\n"
                "  CaseOperation, Column, ComparisonOperation, ComparisonOperator, ConcatOperation, CountAllOperation,\n"
                "  Decimal, DecimalConstantOperation, DoubleConstantOperation, InOperation, IntegerConstantOperation, IsNotNullOperation,\n"
                "  IsNullOperation, JoinKind, LogicalOperation, LogicalOperator, NoOperation, NotInOperation, NotOperation,\n"
                "  JoinOperation, MilestoningScheme, QuerySpecification, ScalarFunction, ScalarFunctionOperation, StringConstantOperation, Table, TableAlias,\n"
                "  UnionOperation,\n} from '@model/relational';\n"
                "import {\n  BiTemporalColumns, BusinessDateAndProcessingTemporalColumns, BusinessDateRangeColumns, ProcessingTemporalColumns,\n"
                "  SingleBusinessDateColumn, SingleProcessingDatetimeColumn,\n} from '@model/milestoning';\n" + stores_import + "\n"
                "/** The queries the classes of the mapping are mapped to: each is built where this module is imported. */\n"
                + definitions + "\n")
        print(f'... wrote {queries_module}.ts')

    stores_filename = stores_module_name(mapping.name) + '.ts'
    with open(os.path.join(output_directory, stores_filename), mode='w', encoding='utf-8') as f:
        f.write(stores_module_code(mapping.name))
        print(f'... wrote {stores_filename}')
