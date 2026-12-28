/**
 * A query resolved against the tables it reads: `planQuery` turns the class form of `sql-query-builder` into a query whose columns, filter,
 * grouping and sorts are expressions over table-alias columns, with the joins it needs and the relations it reads planned the same way.
 * `sql-strings` writes that query.
 */
import { Attribute } from './attribute';
import { JoinOperation, RelationalOperationElement, Operation, NoOperation, ConstantOperation, LogicalOperation, LogicalOperator, ComparisonOperation, ComparisonOperator, IsNullOperation, IsNotNullOperation, InOperation, NotInOperation, NotOperation, AggregateOperation, AggregateOperator, ScalarFunctionOperation, DateExtractOperation, DateArithmeticOperation, DateDiffOperation, WindowFunction, WindowFunctionOperation, WindowSpecification, Column, ColumnWithJoin, Table, JoinTreeNodeOperation, SortOperation, CountAllOperation, Alias, ExistsOperation, NotExistsOperation, QuerySpecification, OrderedQuerySpecification, QueryExpression, RelationExistsOperation, UnionOperation, BooleanConstantOperation, CaseOperation, ConcatOperation, DateTruncOperation, ArithmeticOperation, IntervalOperation, containsAggregate, containsAggregateOrWindow, Relation, NamedRelation, TableAlias, StepMap, StepSet } from '../model/relational';
import { milestoningColumnsOf } from '../model/milestoning';
import { POSTGRES } from './dialect';
import { andAll, TableAliasColumn, isCondition, embeddedOf, findColumn, walkRefs, askedWithDates, mapOperation, reachesToMany, unaliased } from './sql-query-builder';
import { GUARDED_COMPARISONS, withIntegerOperands, sqlOperationToString } from './sql-strings';

/** The key of the join that a node has for what the query reads outside its WHERE, where the node is joined twice. */
class ProjectionJoin {
  constructor(readonly node: JoinTreeNodeOperation) {}
}

/** The key of the table that a to-many step has inside the subquery of an aggregate of it, apart from any join the query has of that step. */
class CorrelatedStep {
  constructor(readonly node: JoinTreeNodeOperation) {}
}

/**
 * What a join's table alias is kept under: its node, or, for the second join of a node that is joined twice, that node's projection join, or,
 * in the subquery of an aggregate of a to-many step, the step's own key there.
 */
type JoinKey = JoinTreeNodeOperation | ProjectionJoin | CorrelatedStep;

/** A key to hold in a `Map` or `Set` by what it says: steps with the same key are one step, and the others are only themselves. */
function held(key: JoinKey | string): unknown {
  return key instanceof JoinTreeNodeOperation ? 'step ' + key.key() : key;
}

export class QueryPlanner {
  constructor(firstAlias: number = 0) {
    this._tableAliasIncr = firstAlias;
  }

  private _select: Alias[] = [];
  private _from: TableAlias[] = [];
  private _join: JoinOperation[] = [];
  /** What `plan` resolves the query it is given to: see `queryToString`. */
  query?: OrderedQuerySpecification;
  private _tableAliasIncr: number;
  private _tableAliasesByTable = new Map<unknown, TableAlias>();
  private _addedJoinIds = new Set<unknown>();
  private _splitNodes = new StepSet();   // nodes joined once for the WHERE and once for everything else
  private _projectionKeys = new StepMap<ProjectionJoin>();
  private _readingWhere = false;
  private _correlated = new StepMap<CorrelatedStep>();   // a step -> its key, while an aggregate of it is written as a subquery
  private _rootTable?: Relation;
  private _elidableNodes = new StepSet();
  private _joinFilters: ReadonlyMap<JoinTreeNodeOperation, Operation> = new Map();
  private _subSelects: ReadonlyMap<JoinTreeNodeOperation, QuerySpecification> = new Map();
  private _queryJoinTargets = new Set<TableAlias>();

  plan(query: QuerySpecification): OrderedQuerySpecification {
    // a query that is only stored has no order, limit or offset
    const ordered = query instanceof OrderedQuerySpecification ? query : undefined;
    this._rootTable = query.table;
    this._elidableNodes = this._computeElidableNodes(query);
    this._joinFilters = query.joinFilters;
    this._subSelects = query.subSelects;
    if (this._rootTable !== undefined) {
      this._addFrom(this._tableAliasForTable(this._rootTable));
    }
    // the query's own joins, always written: the relations are named in the order they are joined
    for (const join of query.joins) {
      const target = this._tableAliasForTable(join.target);
      this._queryJoinTargets.add(target);
      this._join.push(new JoinOperation(join.name, target, this._condition(join.operation), join.kind));
    }
    const asked = askedWithDates(query);
    this._splitNodes = new StepSet();
    for (const node of this._splitMilestonedJoins(query, asked)) this._splitNodes.add(node);
    this._readingWhere = true;   // the joins of the WHERE come first, as the query's filter is read before its columns
    try {
      for (const node of this._splitNodes) this._addJoin(node);
    } finally { this._readingWhere = false; }
    this.processSelect([...query.columns]);
    this._readingWhere = true;
    let where: RelationalOperationElement;
    try {
      where = this._condition(this._guarded(asked));
    } finally { this._readingWhere = false; }
    const groupByJoins = new StepMap<JoinTreeNodeOperation>();
    for (const expr of query.groupBy) {
      this._collectRequiredJoins(expr, groupByJoins);
    }
    for (const node of groupByJoins.values()) {
      this._addJoin(node);
    }
    const groupBy = this._groupByFor(query);
    let having: Operation | undefined;
    if (query.having !== undefined) {
      const havingJoins = new StepMap<JoinTreeNodeOperation>();
      this._collectRequiredJoins(query.having, havingJoins);
      for (const node of havingJoins.values()) this._addJoin(node);
      // HAVING filters the grouped result, which Legend does not guard: it is a filter on projected columns
      having = this._condition(this._guarded(query.having, false)) as Operation;
    }
    const sorts = (ordered?.orderBy ?? []).map(s => new SortOperation(this._sortExpression(s.column), s.direction, s.nullsFirst));
    // the relations that are not tables are written now, the one that is read from and then each that is joined, in that order
    // (a relation joined on a condition is written in its JOIN, not listed in FROM because a column of it was read)
    const from = this._from.filter(ta => !this._queryJoinTargets.has(ta));
    if (from.length > 1) throw new Error('A query reads from one relation: ' + from.map(ta => ta.name).join(', '));
    const table = from.length > 0 ? this._plannedAlias(from[0]) : undefined;
    const joins = this._join.map(j => new JoinOperation(j.name, this._plannedAlias(j.target as TableAlias), j.operation, j.kind, j.filter));
    const resolved = new OrderedQuerySpecification(this._select, where, sorts, groupBy, ordered?.limit, table, new Map(), query.distinct, ordered?.offset,
      having, new Map(), joins);
    this.query = resolved;
    return resolved;
  }

  /** The alias of a relation as the query that reads it is written with it: a table as it is, any other relation planned as a query of its own. */
  private _plannedAlias(alias: TableAlias): TableAlias {
    if (alias.relation instanceof Table) return alias;
    if (!(alias.relation instanceof QueryExpression)) throw new TypeError('Cannot read ' + alias.relation.constructor.name + ' in a query');
    return new TableAlias(this._planned(alias.relation), alias.name);
  }

  /** A query, or the union of two, resolved by a generator of its own that numbers its aliases after this one's. */
  private _planned(relation: QueryExpression): QueryExpression {
    if (relation instanceof UnionOperation) {
      const left = this._planned(relation.left);
      return new UnionOperation(left, this._planned(relation.right), relation.all);
    }
    if (!(relation instanceof QuerySpecification)) throw new TypeError('Cannot read ' + relation.constructor.name + ' in a query');
    const nested = new QueryPlanner(this._tableAliasIncr);
    const planned = nested.plan(relation);
    this._tableAliasIncr = nested._tableAliasIncr;   // it names its own relations as it is planned, so read its count after
    return planned;
  }

  /**
   * The GROUP BY of a query: the grouping it was given, else the grouping its columns imply.
   *
   * Columns that are not aggregated are what the aggregates are computed for, so a query that selects both is
   * grouped by those columns (as a DataFrame's `groupby(columns).agg(...)` does). An aggregate read through a
   * to-many association is computed for each row of the root table, as Legend does, so the root's primary key
   * is grouped by too. A query that selects only aggregates over the root's own columns is not grouped: the
   * aggregate covers every row. A constant needs no grouping: a bare
   * `GROUP BY 7` would be a column position.
   */
  private _groupByFor(query: QuerySpecification): RelationalOperationElement[] {
    if (query.groupBy.length > 0) {
      return query.groupBy.map(g => this._known(g, this._rewriteOperation(g)));   // a column, or an expression as a year of a date
    }
    const aggregates = query.columns.filter(containsAggregate);
    if (aggregates.length === 0) return [];
    const perRoot = query.table instanceof Table && aggregates.some(reachesToMany);
    const keys = perRoot ? (query.table).columns.filter(c => c.primaryKey).map(c => this._rewriteOperation(c)) : [];
    const grouped = query.columns
      .map((column, i) => ({ column, shown: this._select[i] }))
      .filter(({ column }) => !containsAggregateOrWindow(column) && !(unaliased(column) instanceof ConstantOperation))
      .map(({ shown }) => shown.element);
    const unique = new Map<string, RelationalOperationElement>();
    for (const expression of [...keys, ...grouped]) {
      const text = sqlOperationToString(expression, POSTGRES);
      if (!unique.has(text)) unique.set(text, expression);
    }
    return [...unique.values()];
  }

  /** What a sort orders by: a column, an expression such as an aggregate, or a column of the select by the name it is given there (an `Alias`). */
  private _sortExpression(expression: RelationalOperationElement): RelationalOperationElement {
    if (expression instanceof Alias) return expression;
    if (expression instanceof Attribute) return this._condition(expression.cwj());
    if (expression instanceof ColumnWithJoin) return this._condition(expression);
    return this._rewriteOperation(expression);
  }

  private _collectRequiredJoins(op: RelationalOperationElement | null | undefined, out: Map<JoinTreeNodeOperation, JoinTreeNodeOperation>): void {
    walkRefs(op, ref => {
      const { parent } = this._resolve(ref);
      if (parent !== undefined) out.set(parent, parent);
    });
  }

  /**
   * Determine upfront which join nodes can be satisfied entirely by embedded (join-less) alternates:
   * a node is elidable when every reference to it has an embedded alternate. A reference without one
   * (e.g. a milestoning column) keeps the join for every reference to that node.
   */
  private _computeElidableNodes(query: QuerySpecification): StepSet {
    const refsByNode = new StepMap<(Attribute | ColumnWithJoin)[]>();
    const record = (ref: Attribute | ColumnWithJoin) => {
      const parent = ref instanceof Attribute ? ref.parent() : ref.parent;
      if (parent === undefined) return;
      const refs = refsByNode.get(parent);
      if (refs) refs.push(ref); else refsByNode.set(parent, [ref]);
    };
    for (const col of query.columns) walkRefs(col, record);
    for (const expr of query.groupBy) walkRefs(expr, record);
    for (const sort of query instanceof OrderedQuerySpecification ? query.orderBy : []) walkRefs(sort, record);
    walkRefs(askedWithDates(query), record);

    const elidable = new StepSet();
    for (const [node, refs] of refsByNode) {
      if (refs.every(ref => embeddedOf(ref) !== undefined)) elidable.add(node);
    }
    return elidable;
  }

  /** The (column, parent) a reference should resolve to, substituting its embedded alternate when its join is elided. */
  private _resolve(ref: Attribute | ColumnWithJoin): { column: Column; parent?: JoinTreeNodeOperation } {
    const column = ref instanceof Attribute ? ref.column() : ref.column;
    const parent = ref instanceof Attribute ? ref.parent() : ref.parent;
    if (parent !== undefined && this._elidableNodes.has(parent)) {
      const embedded = embeddedOf(ref);
      if (embedded !== undefined) return this._resolve(embedded);
    }
    return { column, parent };
  }

  /**
   * The condition with an explicit `IS NOT NULL` before each ordering or pattern comparison on a value that can be
   * missing, as Legend writes it for what a query asks of a class. The guard changes no row. A `<>` of a column and a value
   * also matches a missing value, for any column or expression: `<> x OR IS NULL`, and one of two columns that is missing matches the
   * other that is not. An `=` of two columns that can be missing also matches when both are. It is not added to a join's own filter
   * (its milestoning dates and property values), which is not that, so it is never passed through here. HAVING gets the `<>`
   * alternative only (`guard` false): its own ordering comparisons are left as written.
   */
  private _guarded(op: RelationalOperationElement, guard = true): RelationalOperationElement {
    if (op instanceof LogicalOperation) {
      return new LogicalOperation(this._guarded(op.left, guard), op.operator, this._guarded(op.right, guard));
    }
    if (op instanceof NotOperation) {
      const negated = this._negated(op.element);
      return negated === null ? op : this._guarded(negated, guard);
    }
    if (guard && op instanceof ComparisonOperation && GUARDED_COMPARISONS.has(op.operator) && op.left instanceof ColumnWithJoin
      && this._resolveOptional(op.left)) {
      return new LogicalOperation(new IsNotNullOperation(op.left), LogicalOperator.AND, op);
    }
    if (op instanceof ComparisonOperation && op.operator === ComparisonOperator.NOT_EQUAL
      && !(op.left instanceof ConstantOperation) && op.right instanceof ConstantOperation) {
      // a missing value is different from any value, as Legend writes it: <> x OR is null, for a column and for a function or other
      // expression of one, whose value is missing when a column it reads is
      return new LogicalOperation(op, LogicalOperator.OR, new IsNullOperation(op.left));
    }
    if (op instanceof ComparisonOperation && op.operator === ComparisonOperator.NOT_EQUAL
      && !(op.left instanceof ConstantOperation) && !(op.right instanceof ConstantOperation)) {
      // two values are different when one is missing and the other is not, as well as when they differ
      const oneMissing = new LogicalOperation(
        new LogicalOperation(new IsNullOperation(op.left), LogicalOperator.AND, new IsNotNullOperation(op.right)),
        LogicalOperator.OR,
        new LogicalOperation(new IsNotNullOperation(op.left), LogicalOperator.AND, new IsNullOperation(op.right)));
      return new LogicalOperation(op, LogicalOperator.OR, oneMissing);
    }
    if (op instanceof ComparisonOperation && op.operator === ComparisonOperator.EQUAL
      && !(op.left instanceof ConstantOperation) && !(op.right instanceof ConstantOperation)
      && this._mayBeMissing(op.left) && this._mayBeMissing(op.right)) {
      // two missing values are the same: a = b OR both are missing, as IS NOT DISTINCT FROM is
      return new LogicalOperation(op, LogicalOperator.OR, new LogicalOperation(new IsNullOperation(op.left), LogicalOperator.AND, new IsNullOperation(op.right)));
    }
    return op;
  }

  /**
   * `NOT op` as a condition with no NOT, when it can be, or null. `NOT (a = b)` is `a <> b`, so that a missing value is different, as the
   * `<>` says; `NOT (a <> b)` is `a = b`, `NOT (a IN ...)` is `a NOT IN ...`, and a NOT over AND or OR is pushed in to what they join. A NOT over an ordering or a pattern is
   * left as it is: a missing value is not less than anything, and not greater either.
   */
  private _negated(op: RelationalOperationElement): RelationalOperationElement | null {
    if (op instanceof ComparisonOperation && (op.operator === ComparisonOperator.EQUAL || op.operator === ComparisonOperator.NOT_EQUAL)) {
      return new ComparisonOperation(op.left, op.operator === ComparisonOperator.EQUAL ? ComparisonOperator.NOT_EQUAL : ComparisonOperator.EQUAL, op.right);
    }
    if (op instanceof NotOperation) return op.element;
    // NOT (a IN ...) is a NOT IN, which has the missing value too, as Legend writes it
    if (op instanceof InOperation) return new NotInOperation(op.element, op.values);
    if (op instanceof NotInOperation) return new InOperation(op.element, op.values);
    if (op instanceof LogicalOperation) {
      const left = this._negated(op.left);
      const right = this._negated(op.right);
      if (left === null && right === null) return null;
      return new LogicalOperation(left ?? new NotOperation(op.left), op.operator === LogicalOperator.AND ? LogicalOperator.OR : LogicalOperator.AND,
        right ?? new NotOperation(op.right));
    }
    return null;
  }

  /**
   * Whether a condition can be neither true nor false, because a value it compares is missing (SQL gives NULL). As a column of the result a condition is true or
   * false for every row, so one that can be unknown is written `CASE WHEN c THEN TRUE ELSE FALSE END`: a missing value is not equal to a value, and is not less
   * or greater than one, as it is not in a filter, where such a row is left out.
   */
  private _mayBeUnknown(op: RelationalOperationElement): boolean {
    if (op instanceof LogicalOperation) return this._mayBeUnknown(op.left) || this._mayBeUnknown(op.right);
    if (op instanceof NotOperation) return this._mayBeUnknown(op.element);
    if (op instanceof ComparisonOperation) return this._valueMayBeMissing(op.left) || this._valueMayBeMissing(op.right);
    if (op instanceof InOperation || op instanceof NotInOperation) return this._valueMayBeMissing(op.element);
    return false;   // an EXISTS, a test of a null, a boolean column read as it is
  }

  /** Whether a value compared can be missing: a constant cannot, and a condition is missing when it is unknown. */
  private _valueMayBeMissing(op: RelationalOperationElement): boolean {
    if (op instanceof ConstantOperation) return false;
    return isCondition(op) ? this._mayBeUnknown(op) : this._mayBeMissing(op);
  }

  /** `planned` (the planned form of the condition `original`) as `CASE WHEN planned THEN TRUE ELSE FALSE END` when it can be unknown. */
  private _known(original: RelationalOperationElement, planned: RelationalOperationElement): RelationalOperationElement {
    return isCondition(original) && this._mayBeUnknown(original)
      ? new CaseOperation(planned, new BooleanConstantOperation(true), new BooleanConstantOperation(false)) : planned;
  }

  /** Whether `op` can be missing: a column that is nullable, or read through a join that can leave it out, can; a count cannot; anything else is taken to. */
  private _mayBeMissing(op: RelationalOperationElement): boolean {
    if (op instanceof CountAllOperation
      || (op instanceof AggregateOperation && (op.operator === AggregateOperator.COUNT || op.operator === AggregateOperator.COUNT_DISTINCT))) {
      return false;
    }
    return op instanceof ColumnWithJoin ? this._resolve(op).column.nullable || this._resolveOptional(op) : true;
  }

  /** Whether the value `op` reads can be missing, in the join or embedded form that is used for it. */
  private _resolveOptional(op: ColumnWithJoin): boolean {
    if (op.parent !== undefined && this._elidableNodes.has(op.parent) && op.embedded !== undefined) {
      return this._resolveOptional(op.embedded);
    }
    return op.optional;
  }

  private _rewriteOperation<T extends RelationalOperationElement | SortOperation | WindowSpecification>(op: T): T {
    return mapOperation(op, part => this._rewritten(part));
  }

  /** What takes the place of a column, a CASE or a condition in a SELECT or a WHERE; undefined for any other expression, which is rewritten by what it is made of. */
  private _rewritten(op: unknown): RelationalOperationElement | undefined {
    if (op instanceof Attribute || op instanceof ColumnWithJoin) {
      const { column, parent } = this._resolve(op);
      return new TableAliasColumn(column, this._tableAliasForTable(column.ownerRelation, this._joinTargetKey(parent)));
    }
    if (op instanceof Column) return new TableAliasColumn(op, this._tableAliasForTable(op.ownerRelation));
    if (op instanceof CaseOperation) {
      const condition = this._condition(this._guarded(op.condition));
      const then = op.then instanceof ConstantOperation ? op.then : this._rewriteOperation(op.then);
      const fallback = op.fallback === undefined || op.fallback instanceof ConstantOperation ? op.fallback : this._rewriteOperation(op.fallback);
      return new CaseOperation(condition, then, fallback, op.displayName);
    }
    if (isCondition(op)) return this._condition(op as Operation); // a condition inside an expression, such as the argument of an aggregate
    return undefined;
  }

  private processSelect(cols: (Attribute | RelationalOperationElement)[]): void {
    const requiredJoins = new StepMap<JoinTreeNodeOperation>();

    // each column is read before any join is added, so the table a column is read from is named before the tables
    // the join to it passes through
    for (const col of cols) {
      this._collectRequiredJoins(col, requiredJoins);
      // Python rewrites the column as a whole, then reads what it is: an alias or a condition is planned twice, and the first is thrown away. It
      // matters for the names of the tables of a subquery (an exists in a CASE), which number on from the ones the first took.
      if (col instanceof Alias || isCondition(col)) this._rewriteOperation(col);
      this._selectColumn(col);
    }
    for (const node of requiredJoins.values()) {
      this._addJoin(node);
    }
  }

  /** The name of the column an expression reads, for the label it has when it is not named: an expression of no column (text joined) has none, and an alias names it anyway. */
  private _nameOfColumnRead(col: RelationalOperationElement): string {
    try {
      return findColumn(col).column.name;
    } catch {
      return '';
    }
  }

  /** Add one column to the select list. An alias reads the column it wraps, then names the entry. */
  private _selectColumn(col: Attribute | RelationalOperationElement): void {
    if (col instanceof Alias) {
      this._selectColumn(col.element);
      const read = this._select.pop()!;
      this._select.push(new Alias(read.element, col.name));
    } else if (col instanceof Attribute) {
      const { column, parent: node } = this._resolve(col);
      let ta: TableAlias;
      if (node !== undefined) {
        ta = this._tableAliasForTable(column.ownerRelation, this._joinTargetKey(node));
      } else {
        ta = this._tableAliasForTable(column.ownerRelation);
        this._addFrom(ta);
      }
      this._select.push(new Alias(new TableAliasColumn(column, ta), col.displayName()));
    } else if (col instanceof WindowFunctionOperation) {
      const rewritten = this._rewriteOperation(col);
      let alias: string;
      if (col.displayName) {
        alias = col.displayName;
      } else if ([WindowFunction.ROW_NUMBER, WindowFunction.RANK, WindowFunction.DENSE_RANK].includes(col.func)) {
        alias = col.func.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
      } else if (col.element) {
        alias = col.func + ' ' + findColumn(col).column.name;
      } else {
        alias = col.func;
      }
      this._select.push(new Alias(rewritten, alias));
    } else if (col instanceof AggregateOperation && !(col.element instanceof ColumnWithJoin)) {
      // an aggregate of an expression: rewritten as a whole, so every column in it is resolved
      this._select.push(new Alias(this._rewriteOperation(col), col.displayName ?? 'Expression'));
    } else if (col instanceof AggregateOperation) {
      const colNested = this._resolve(findColumn(col));
      const node = colNested.parent;
      let ta: TableAlias;
      if (node !== undefined) {
        ta = this._tableAliasForTable(colNested.column.ownerRelation, this._joinTargetKey(node));
      } else {
        ta = this._tableAliasForTable(colNested.column.ownerRelation);
        this._addFrom(ta);
      }
      const alias = col.displayName ?? col.operator + ' ' + findColumn(col).column.name;
      const rewrittenAgg = new AggregateOperation(
        new TableAliasColumn(colNested.column, ta), col.operator, undefined,
        col.window ? this._rewriteOperation(col.window) : undefined,
        col.separator, col.orderBy.map(s => new SortOperation(this._rewriteOperation(s.column), s.direction, s.nullsFirst)),
        col.fraction, col.fromLargest,
      );
      this._select.push(new Alias(rewrittenAgg, alias));
    } else if (col instanceof ScalarFunctionOperation) {
      // rewritten as a whole, so a function of a function keeps every step
      this._select.push(new Alias(this._rewriteOperation(col), col.displayName ?? col.func + ' ' + this._nameOfColumnRead(col)));
    } else if (col instanceof DateDiffOperation) {
      // rewritten as a whole: either side may be a column or an expression
      this._select.push(new Alias(this._rewriteOperation(col), col.displayName ?? findColumn(col).column.name));
    } else if (col instanceof Column) {
      const ta = this._tableAliasForTable(col.ownerRelation);
      this._addFrom(ta);
      this._select.push(new Alias(new TableAliasColumn(col, ta), col.name));
    } else if ((col instanceof DateExtractOperation || col instanceof DateArithmeticOperation) && !(col.element instanceof ColumnWithJoin)) {
      // a function of a constant or of an expression: rewritten as a whole
      this._select.push(new Alias(this._rewriteOperation(col), col.displayName ?? 'Expression'));
    } else if (col instanceof DateExtractOperation || col instanceof DateArithmeticOperation) {
      const colNested = this._resolve(findColumn(col));
      const node = colNested.parent;
      let ta: TableAlias;
      if (node !== undefined) {
        ta = this._tableAliasForTable(colNested.column.ownerRelation, this._joinTargetKey(node));
      } else {
        ta = this._tableAliasForTable(colNested.column.ownerRelation);
        this._addFrom(ta);
      }
      const alias = (col as DateExtractOperation).displayName ?? findColumn(col).column.name;
      let aliasedOp: RelationalOperationElement;
      if (col instanceof DateExtractOperation) {
        aliasedOp = new DateExtractOperation(new TableAliasColumn(colNested.column, ta), col.part);
      } else if (col instanceof DateArithmeticOperation) {
        aliasedOp = new DateArithmeticOperation(new TableAliasColumn(colNested.column, ta), col.n, col.unit, col.isAdd, undefined, col.holdsTime);
      } else {
        throw new Error('unreachable');
      }
      this._select.push(new Alias(aliasedOp, alias));
    } else if (col instanceof CaseOperation) {
      this._select.push(new Alias(this._rewriteOperation(col), col.displayName ?? 'Expression'));
    } else if (col instanceof ConcatOperation) {
      this._select.push(new Alias(this._rewriteOperation(col), col.displayName ?? 'Expression'));
    } else if (col instanceof ArithmeticOperation || col instanceof IntervalOperation) {
      this._select.push(new Alias(this._rewriteOperation(col), col.displayName ?? 'Expression'));
    } else if (col instanceof DateTruncOperation) {
      this._select.push(new Alias(this._rewriteOperation(col), col.displayName ?? findColumn(col).column.name));
    } else if (isCondition(col)) {
      this._select.push(new Alias(this._known(col, this._condition(this._guarded(col))), 'Expression'));
    } else if (col instanceof ConstantOperation) {
      this._select.push(new Alias(col, 'Constant'));
    } else if (col instanceof CountAllOperation) {
      if (col.table !== '') this._addFrom(this._tableAliasForTable(new Table(col.table, [])));
      this._select.push(new Alias(col, 'Count'));
    }
  }

  /**
   * The key a node's table alias is kept under: always the node, so the alias in the select matches the alias registered in `_addJoin`. A
   * node that is joined twice is keyed by itself where the WHERE reads it, and by another where anything else does.
   */
  private _joinTargetKey(node: JoinTreeNodeOperation): JoinKey;
  private _joinTargetKey(node: JoinTreeNodeOperation | undefined): JoinKey | undefined;
  private _joinTargetKey(node: JoinTreeNodeOperation | undefined): JoinKey | undefined {
    if (node !== undefined && this._correlated.has(node)) return this._correlated.get(node);
    if (node !== undefined && this._splitNodes.has(node) && !this._readingWhere) {
      let key = this._projectionKeys.get(node);
      if (key === undefined) { key = new ProjectionJoin(node); this._projectionKeys.set(node, key); }
      return key;
    }
    return node;
  }

  /**
   * The steps that are joined once for the WHERE and once for the rest of the query, as Legend joins them.
   *
   * A to-one milestoned step reached through another milestoned step, whose columns the WHERE reads and the select (or a group by, an
   * order or a having) reads too, is two independent joins: the filter holds for one row of the table and the column is read from another.
   * Where the table has several rows for the key, as the sets of a union do, the rows of the query are each of the one multiplied by each
   * of the other. The step it is reached through, and any step that is to-many, not milestoned, or reached through none, stays one join that
   * both read: for a to-many step the filter and the values read are of the same row, as a query over its rows means.
   */
  private _splitMilestonedJoins(query: QuerySpecification, asked: RelationalOperationElement): JoinTreeNodeOperation[] {
    const nodesOf = (...expressions: (RelationalOperationElement | undefined)[]): Set<JoinTreeNodeOperation> => {
      const nodes = new StepSet();
      for (const expression of expressions) {
        walkRefs(expression, ref => { const parent = ref instanceof Attribute ? ref.parent() : ref.parent; if (parent !== undefined) nodes.add(parent); });
      }
      return nodes;
    };
    const inWhere = nodesOf(asked);
    if (inWhere.size === 0) return [];
    const ordered = query instanceof OrderedQuerySpecification ? query : undefined;
    const read = nodesOf(...query.columns, ...query.groupBy, ...(ordered?.orderBy ?? []).map(sort => sort.column), query.having);
    const isMilestonedStep = (node: JoinTreeNodeOperation): boolean => milestoningColumnsOf(node.join.table) !== undefined;
    const split = new StepSet();
    for (const node of inWhere) {
      if (!read.has(node) || this._elidableNodes.has(node) || node.many || !isMilestonedStep(node)) continue;
      if ([...node.ancestors()].some(isMilestonedStep)) split.add(node);
    }
    // a step that is read through a step that is joined twice is joined with that one
    for (let grew = true; grew;) {
      grew = false;
      for (const node of read) {
        if (!split.has(node) && node.parent !== undefined && split.has(node.parent) && !this._elidableNodes.has(node)) { split.add(node); grew = true; }
      }
    }
    return [...split];
  }

  /** The relation a query reads from, once, in the order they are first needed. */
  private _addFrom(alias: TableAlias): void {
    if (!this._from.includes(alias)) this._from.push(alias);
  }

  private _addJoin(node: JoinTreeNodeOperation): void {
    const key = this._joinTargetKey(node);
    if (this._addedJoinIds.has(held(key))) return;
    if (node.parent !== undefined) this._addJoin(node.parent);
    this._addedJoinIds.add(held(key));

    const join = node.join;
    if (node.parent === undefined) {
      const source = join.columns().find(c => !join.isTarget(c));
      if (source === undefined) throw new Error(`Join '${join.name}' reads nothing of what it is joined from`);
      this._addFrom(this._tableAliasForTable(source.ownerRelation));
    }
    const targetAlias = this._tableAliasForTable(join.target, key);
    // a sub-select carries the step's filter itself, so it is not repeated in the ON clause
    const queryFilter = targetAlias.relation instanceof OrderedQuerySpecification ? undefined : this._joinFilters.get(node);
    const filterOp = this._subSelects.has(node) ? undefined
      : join.filter !== undefined && queryFilter !== undefined
        ? new LogicalOperation(join.filter, LogicalOperator.AND, queryFilter)
        : join.filter ?? queryFilter;
    const condition = this._condition(this._sided(join.operation, node));
    this._join.push(new JoinOperation(join.name, targetAlias, condition, join.kind, filterOp === undefined ? undefined : this._condition(filterOp)));
  }

  /**
   * A join's condition with each column under the alias of its side: the joined table's under the step's, any other under the one
   * it is joined from. An equality of two columns has the key first, as Legend writes a join defined as key = foreign key.
   */
  private _sided(op: RelationalOperationElement, node: JoinTreeNodeOperation): RelationalOperationElement {
    const aliasOf = (column: Column): TableAliasColumn =>
      new TableAliasColumn(column, this._tableAliasForTable(column.ownerRelation, this._joinTargetKey(node.join.isTarget(column) ? node : node.parent)));
    const side = (o: RelationalOperationElement): RelationalOperationElement => {
      if (o instanceof Column) return aliasOf(o);
      if (o instanceof ComparisonOperation) return new ComparisonOperation(side(o.left), o.operator, side(o.right));
      if (o instanceof LogicalOperation) return new LogicalOperation(side(o.left), o.operator, side(o.right));
      if (o instanceof NotOperation || o instanceof IsNullOperation || o instanceof IsNotNullOperation) {
        return new (o.constructor as new (e: RelationalOperationElement) => RelationalOperationElement)(side(o.element));
      }
      return o;
    };
    if (op instanceof ComparisonOperation && op.operator === ComparisonOperator.EQUAL && op.left instanceof Column
      && op.right instanceof Column && op.right.primaryKey && !op.left.primaryKey) {
      op = new ComparisonOperation(op.right, op.operator, op.left);
    }
    return side(op);
  }

  /** A condition planned in the query it is a part of: see `planCondition`. */
  planCondition(op: RelationalOperationElement): RelationalOperationElement {
    return this._condition(op);
  }

  /** The column read under the alias of its table, with the join it is read through added to the query. */
  private _columnReference(op: ColumnWithJoin | Column): TableAliasColumn {
    if (op instanceof Column) return new TableAliasColumn(op, this._tableAliasForTable(op.ownerRelation));
    const { column, parent: node } = this._resolve(op);
    let alias: TableAlias;
    if (node !== undefined) {
      alias = this._tableAliasForTable(column.ownerRelation, this._joinTargetKey(node));
      this._addJoin(node);
    } else {
      alias = this._tableAliasForTable(column.ownerRelation);
    }
    return new TableAliasColumn(column, alias);
  }

  /**
   * The condition (or the value in it) with each column read under the alias of its table, each join it needs added to the query, and the parts
   * that depend on the query written out: a missing value that a NOT IN has to match, the relation an EXISTS reads, a to-many aggregate as the
   * subquery that is its value. `sqlConditionToString` writes the result.
   */
  private _condition(op: RelationalOperationElement): RelationalOperationElement {
    if (op instanceof NoOperation) return op;
    if (op instanceof ExistsOperation || op instanceof NotExistsOperation) {
      // a path through tables that is only asked the existence of is the query of its first table, which holds the rest of the path
      const step = [...op.node.ancestors(true)].find(above => this._subSelects.has(above)) ?? op.node;
      const reference = this._columnReference(new ColumnWithJoin(step.join.keys()[1], step));
      return op instanceof ExistsOperation ? new IsNotNullOperation(reference) : new IsNullOperation(reference);
    }
    if (op instanceof RelationExistsOperation) {
      const inner = this._tableAliasForTable(op.relation);
      const relation = this._plannedAlias(inner);
      return new RelationExistsOperation(relation, this._condition(op.condition));
    }
    if (op instanceof InOperation) return new InOperation(this._condition(op.element), op.values);
    if (op instanceof NotInOperation) {
      const element = this._condition(op.element);
      const notIn = new NotInOperation(element, op.values);
      // NULL NOT IN (...) is not true in SQL, so a value that can be missing has to match its NULLs explicitly
      return this._matchesNulls(op) ? new LogicalOperation(notIn, LogicalOperator.OR, new IsNullOperation(element)) : notIn;
    }
    if (op instanceof NotOperation) return new NotOperation(this._condition(op.element));
    if (op instanceof IsNotNullOperation) return new IsNotNullOperation(this._condition(op.element));
    if (op instanceof IsNullOperation) return new IsNullOperation(this._condition(op.element));
    if (op instanceof LogicalOperation) {
      const left = this._condition(op.left);
      return new LogicalOperation(left, op.operator, this._condition(op.right));
    }
    if (op instanceof ComparisonOperation) {
      const left = this._condition(op.left);
      return new ComparisonOperation(left, op.operator, this._condition(op.right));
    }
    if (op instanceof ConstantOperation || op instanceof TableAliasColumn) return op;
    if (op instanceof ColumnWithJoin || op instanceof Column) return this._columnReference(op);
    if (op instanceof ScalarFunctionOperation || op instanceof ArithmeticOperation || op instanceof IntervalOperation
        || op instanceof ConcatOperation || op instanceof DateTruncOperation || op instanceof DateExtractOperation || op instanceof DateArithmeticOperation
        || op instanceof DateDiffOperation || op instanceof AggregateOperation || op instanceof CountAllOperation || op instanceof CaseOperation) {
      // an expression compared in a filter, or a conditional that is the filter, needs its columns' joins, then is written as in a select list
      // (an aggregate of a to-many step is a subquery: a WHERE cannot hold one, and a join would repeat the row)
      if (this._readingWhere) op = this._correlateAggregates(op);
      const required = new StepMap<JoinTreeNodeOperation>();
      this._collectRequiredJoins(op, required);
      for (const node of required.values()) this._addJoin(node);
      return this._rewriteOperation(op);
    }
    throw new Error('Unknown operation in buildFilter: ' + op.constructor.name);
  }

  /**
   * The expression with each aggregate of a to-many step written as the scalar subquery that is its value for the row: it is no join of the
   * step, so the row is not repeated, and no WHERE holds an aggregate.
   */
  private _correlateAggregates(op: RelationalOperationElement): RelationalOperationElement {
    if (op instanceof AggregateOperation && op.window === undefined) {
      const steps = new StepMap<JoinTreeNodeOperation>();
      this._collectRequiredJoins(op, steps);
      if ([...steps.values()].some(step => step.many)) return this._correlatedSubquery(op, [...steps.values()]);   // a query of one column is the value of the aggregate
      return op;
    }
    if (op instanceof ArithmeticOperation) {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument -- an arithmetic of any kind of number
      return withIntegerOperands(new ArithmeticOperation(this._correlateAggregates(op.left), op.operator, this._correlateAggregates(op.right), op.displayName), op);
    }
    if (op instanceof ScalarFunctionOperation && op.element instanceof RelationalOperationElement) {
      return new ScalarFunctionOperation(this._correlateAggregates(op.element), op.func, op.displayName, op.secondArg, op.extraArgs, op.cast);
    }
    return op;
  }

  /**
   * `SELECT <aggregate> FROM <the to-many step> WHERE <its join to the row> AND <its filter and dates>`, a query of one column, which is the
   * value of the aggregate where it is read: the steps the aggregate reads below the first are joined in the subquery, each as it is joined
   * in the query.
   */
  private _correlatedSubquery(aggregate: AggregateOperation, reached: JoinTreeNodeOperation[]): QuerySpecification {
    const steps = new StepSet();
    for (const reachedNode of reached) {
      for (const node of reachedNode.ancestors(true)) steps.add(node);
    }
    const tops = [...steps].filter(node => node.parent === undefined);
    if (tops.length !== 1 || !tops[0].many) {
      throw new Error('An aggregate in a filter has to read through a to-many step from the row being filtered: '
        + 'the first step it follows is to-one, which a subquery of it cannot be correlated to');
    }
    const top = tops[0];
    const depth = (node: JoinTreeNodeOperation): number => [...node.ancestors()].length;
    const ordered = [...steps].sort((a, b) => depth(a) - depth(b));
    const outer = this._correlated;
    this._correlated = new StepMap<CorrelatedStep>();
    for (const [node, key] of [...outer, ...ordered.map(node => [node, new CorrelatedStep(node)] as const)]) this._correlated.set(node, key);
    let value: RelationalOperationElement, first: TableAlias, conditions: Operation | null;
    const joins: JoinOperation[] = [];
    try {
      value = this._rewriteOperation(aggregate);
      first = this._tableAliasForTable(top.join.target, this._correlated.get(top));
      const parts = [this._condition(this._sided(top.join.operation, top))];
      if (top.join.filter !== undefined) parts.push(this._condition(top.join.filter));   // what the step was filtered by
      const topFilter = this._joinFilters.get(top);
      if (topFilter !== undefined) parts.push(this._condition(topFilter));
      conditions = andAll(parts.filter(part => !(part instanceof NoOperation)) as Operation[]);
      for (const node of ordered.slice(1)) {
        const target = this._tableAliasForTable(node.join.target, this._correlated.get(node));
        const condition = this._condition(this._sided(node.join.operation, node));
        const filters = [node.join.filter, this._joinFilters.get(node)].filter((f): f is RelationalOperationElement => f !== undefined);
        const filter = filters.length === 0 ? undefined : filters.map(f => this._condition(f)).reduce((l, r) => new LogicalOperation(l, LogicalOperator.AND, r));
        joins.push(new JoinOperation(node.join.name, target, condition, node.join.kind, filter));
      }
    } finally {
      this._correlated = outer;
    }
    const planned = this._plannedAlias(first);
    return new QuerySpecification([value], conditions ?? new NoOperation(), [], planned, new Map(), false, undefined, new Map(),
      joins.map(j => new JoinOperation(j.name, this._plannedAlias(j.target as TableAlias), j.operation, j.kind, j.filter)));
  }

  /** The alias a relation is read under: one per join node, and one per table (by its qualified name) outside a join. */
  private _tableAliasForTable(table: Relation, key?: JoinKey): TableAlias {
    if (!(table instanceof NamedRelation)) throw new TypeError('A relation read by name needs a name: ' + table.constructor.name);
    const cacheKey = held(key ?? table.qualifiedName);
    if (this._tableAliasesByTable.has(cacheKey)) {
      return this._tableAliasesByTable.get(cacheKey)!;
    }
    const subSelect = key instanceof JoinTreeNodeOperation ? this._subSelects.get(key) : key instanceof ProjectionJoin ? this._subSelects.get(key.node) : undefined;
    // a relation read under a name (a result used as a table): the relation itself is what is written
    const ta = new TableAlias(subSelect ?? (table instanceof TableAlias ? table.relation : table), 't' + this._tableAliasIncr++);
    this._tableAliasesByTable.set(cacheKey, ta);
    return ta;
  }

  /** Whether a NOT IN also matches the rows with no value: a value that can be missing, a nullable column or an expression, as NULL NOT IN (...) is not true in SQL. */
  private _matchesNulls(op: NotInOperation): boolean {
    return op.element instanceof ColumnWithJoin ? this._resolve(op.element).column.nullable : !(op.element instanceof ConstantOperation);
  }
}


/** A query resolved against the tables it reads: see `queryToString` for what it holds. */
export function planQuery(query: QuerySpecification): OrderedQuerySpecification {
  return new QueryPlanner().plan(query);
}

/** A condition resolved as it is in a query of its own: each column read under the alias of its table, and the joins it needs added to that query. */
export function planCondition(condition: RelationalOperationElement): RelationalOperationElement {
  return new QueryPlanner().planCondition(condition);
}

