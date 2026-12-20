# Agent Instructions

Guidance for coding agents (Claude Code and others) working in this repository.

## Conventions

- **Keep in step with the Python `data-finder`** (the sibling checkout `../data-finder`): the same SQL, the same behaviour, and its features ported one at a time in the order Python added them, one pull request each, tests first.
- **The model keeps Python's shape; the API is idiomatic TypeScript.** The class hierarchy and names of `src/model/` (`relational.ts` and the rest: operations, columns, relations, schemas, milestoning) stay as in Python, so a change there ports directly. The API a user writes against (finders, attributes, expressions, the query builder) is idiomatic TypeScript: camelCase, `number` rather than `int` and `float` (a double is `double()` and `DoubleConstantOperation`), methods in place of operator overloading, names TypeScript can have (a field and a method of one name cannot both exist). Where the API departs from Python's name, say why in a comment; both names are kept when both are common terms that help users of the library (`percentile` and `quantile`, for example).
- **Specs are full translated tests**, generated from `data-finder-specs`. A spec of a feature not yet ported is skipped through the `UNPORTED` list of `scripts/generate_spec_tests.py`, never stubbed or left out.
- **The specs are the primary tests.** A behaviour that a query returns rows for belongs in `data-finder-specs` (and so runs here as a generated spec), not in a hand-written test that seeds DuckDB and compares rows. Hand-written tests are for what a spec cannot say: compile-time typing, errors thrown, the shape of the SQL without a database, the SQL of the other dialects, the model API, and what only TypeScript has (the query builder, the Databricks and GraphQL runners, views, timeouts).
- **Write correctness tests as spec tests, not unit tests**, as the Python project does. A spec is a finder query with its expected columns and rows in a CSV and, where the SQL itself matters, the full SQL in a `.sql` file, in `data-finder-specs`. Compute the expected rows independently of the code under test (by hand, or in a scratch script), never from what the engine returned, and check the cases that break a function, not only the one that works: boundaries, a missing value, each variant of an option. Reuse and extend the existing models, mappings, data and specs instead of making new ones. A feature that is not specced here is a spec to add to `data-finder-specs` (in the Python repository), not a test to write here.
- **A unit test is only for what no finder query can show**: an error that is thrown, the type an expression has (compile-time typing included), or the SQL written for an engine that has no live runner (Databricks). Say in its comment where the behaviour itself is specced. A test that only checks the shape of generated SQL that a spec already holds in full is superfluous: remove it.
- **A unit test is in the test file of the source file it tests**: `tests/<module>.test.ts` for `src/datafinder/<module>.ts` or `src/model/<module>.ts` (`typed-attributes.test.ts` for `typed-attributes.ts`, `relational.test.ts` for `model/relational.ts`, `runner.test.ts`, `expressions.test.ts`, `graphql-runner.test.ts`, `dialect.test.ts` for `dialect.ts` and `dialects/`), not in a file named for the feature. A test that spans several modules, such as `timeout.test.ts` (it mocks the SQL generator for the whole file), is the exception.
- **Never mention numpy or pandas** in the TypeScript code, its comments or the docs.
- **Spark without Docker:** use `npm run test:spark`, which starts a Spark Connect server from PySpark's launcher.
- **Each SQL dialect is in its own file** in `src/datafinder/dialects/`.
- **Git:** do not rebase pull requests unless asked, and do not force-push; merge the parent branch forward instead. The user merges pull requests, so never merge one. Do not make a version bump or a release unless asked.

## Python project

The Python generator and its dependencies are managed by `uv` via `pyproject.toml` in the repo root. The `data-finder` package (published to PyPI) provides the model classes; the language neutral specs come from `data-finder-specs` (same version as data-finder; data only, an sdist on PyPI that `scripts/specs_source.py` downloads into `.specs/`, ignored): the example models and mappings (`models/`, `mappings/`), the CSV rows (`data/`) and the finder specs of each suite (`<suite>/`: `schema.sql`, `suite.json`, and for each spec a JSON query, a typed CSV result and `.sql` files).

## Commands

```bash
uv sync                                               # install Python deps (first time / after pulling)

npm test                                              # run all tests
npm run build                                         # tsc type-check
npm run lint                                          # eslint (typescript-eslint, type-checked rules) of src/, the hand-written tests and er-diagram/; the generated finders and specs need generating first
npm run lint:query-ui                                 # eslint of query-ui/ (with the rules of hooks); needs query-ui's dependencies (npm ci --prefix query-ui) and its generated mappings (npm run generate --prefix query-ui)
npx vitest run tests/having.test.ts                   # run a single test file

# Regenerate TypeScript finders from all the example mappings of data-finder-specs
npm run generate:examples

# Regenerate TypeScript GraphQL finders from the example GraphQL mappings of data-finder-specs
npm run generate:graphql

# Generate tests/generated_specs/ (the DuckDB and Spark tests and their cases) from the specs of data-finder-specs; npm test and npm run test:spark do it first
npm run generate:specs

# Regenerate the TPC-BiH cases from a checkout of the data-finder repository (../data-finder, or DATA_FINDER_CHECKOUT): they are Python only and not published
npm run generate:tpch

# Run the specs of tests/generated_specs/spark/ against a local Spark (starts and stops a Spark Connect server; needs Java and `uv sync --extra spark`)
npm run test:spark
```

Finder output (`tests/generated_examples/`, `tests/generated_graphql/`) is gitignored and must be regenerated before running tests on a fresh clone. `tests/generated_specs/` (the spec tests) is gitignored too: `npm test` and `npm run test:spark` generate it first (`npm run generate:specs`), and CI generates it before the type-check. Only the TPC-BiH cases, which need a checkout of the Python repository to generate, are committed (`tests/specs/`).

## Architecture

### TypeScript library (`src/`)

**`src/model/`** — core data model, no dependencies on datafinder:
- `relational.ts` — operation tree (`ComparisonOperation`, `LogicalOperation`, `AggregateOperation`, `ColumnWithJoin`, `JoinOperation`, `JoinTreeNodeOperation`, …), `Column`, `Relation`/`NamedRelation`/`Table`/`TableAlias`, `Schema`, `MilestoningScheme`. A query a class is mapped to is a `TableAlias` of a `QueryExpression` (`queryOf` says so, `tablesReadBy` and `schemaOf` follow what it reads), with the `sql` it was read from, its `reads` and its milestoning scheme, as in Python. A column's `owner` is a Relation, never a name. Uses `instanceof` checks throughout (mirrors Python's `isinstance`). `Operation.and()` replaces Python's `__and__`.
- `milestoning.ts` — temporal types: `ProcessingTemporalColumns`, `SingleBusinessDateColumn`, `BusinessDateAndProcessingTemporalColumns`, `BiTemporalColumns`, `MilestonedTable`.

**`src/datafinder/`** — query building and execution:
- `attribute.ts` — base `Attribute` wrapping a `Column`; parent/join-node tracking for JOIN resolution.
- `typed-attributes.ts` — `StringAttribute`, `IntegerAttribute`, `DoubleAttribute`, `DateAttribute`, `DateTimeAttribute`, `BooleanAttribute`, `DecimalAttribute`. Operator methods (`eq`, `gt`, `lt`, …) replace Python operator overloading. They are typed: a comparison takes a value or an expression of the same type (`Equatable<T>`, `Orderable<T>` in `relational.ts`), so `name.eq(age)` does not compile.
- `sql-query-builder.ts` — the query as a class form, as in Python's `sql_query_builder`: it writes no SQL. `buildMilestoningFilterOperation()` makes the temporal WHERE clauses; `buildQuerySpecification()` resolves JOINs from the `JoinTreeNodeOperation` chain.
- `sql-strings.ts` — the SQL string of a node of a query: the spelling of operators, literals, dates, intervals and functions, `sqlOperationToString`, `sqlConditionToString` and `queryToString`.
- `sql-planner.ts` — `planQuery` and `planCondition` (the `QueryPlanner` class), which resolve a query against the tables it reads: each column read under the alias of its table, the joins it needs, the relations it reads planned the same way.
- `sql-generator.ts` — the entry points (`toSql`, `querySqlToString`, `viewSqlToString`): the query is planned, then written by `sql-strings`. Dates are always formatted in UTC (`getUTCFullYear` etc.) — date-only strings like `'2023-01-15'` parse as UTC midnight so UTC formatting avoids timezone-shift bugs.
- `runner.ts` — `QueryRunner` interface, module-level singleton registry (`registerRunner`/`clearRunner`/`getRunner`), `FinderResult` (lazy `toSql()` + async `toRows()`), `convertInputsAndSelect()`. A `FinderResult` holds an `OrderedQuerySpecification` (`query()`) and the relation a step reads it as; a step (`orderBy`, `limit`, `offset`, `distinct`, `groupBy`, `having`, `filter`, `extend`, `select`, …) returns a new result and leaves its own as it was, as in Python. `sql-query-builder.ts` has what folds a step into a SELECT or writes a select over it (`stage`, `withClauses`, `selectOver`, `sortedBy`, `taken`, `dropped`, `madeDistinct`), and a query keeps the dates it is read as of apart from what was asked of its rows (`query.asOf`, `AsOf` in `milestoning.ts`).
- `view.ts` (in `src/model/`) — `View`, a `QuerySpecification` with a name and schema: the projection plus the root's milestoning columns. `FinderResult.toView(name, schema)` makes a `ViewDefinition` (DDL through `toSql()`, rows through `result()`, a `ViewResult`); `buildAsOfJoinCondition` / `checkViewJoins` / `viewSqlToString` (in `sql-query-builder.ts` and `sql-generator.ts`) pin each joined milestoned table to the root row's own point in time. A runner reads a view with the optional `createView` / `selectView`.
- `dialect.ts` — `SqlDialect` (where a database's SQL differs from the Postgres the generator writes), `dialectOf` and `sortSuffix`; each database is its own file in `dialects/` (`postgres.ts`, `duckdb.ts`, `databricks.ts`, with what they share in `shared.ts`). A new database is a new file there and an entry in `dialectOf`. The default is Postgres, and the other dialects are written by the generator itself through the hooks of `SqlDialect`, not translated from the Postgres as Python does with sqlglot (no SQL translator is a dependency): the specs compare the SQL of PostgreSQL, DuckDB and Spark with what Python sends to each, to the character (`data-finder-specs-sql-postgres`, `-duckdb` and `-spark`; nothing is run on a PostgreSQL), so a hook is added where a spec shows a difference. The SQL of PostgreSQL is the Python SQL as its translation writes it, every identifier in double quotes (`"t0"."id"`), which is what `toSql()` gives.
- `finder-registry.ts` — module-level `Map` for reverse-association lazy lookup; avoids ESM circular import issues. Each generated `*Finder.ts` calls `registerRelatedFinderClass(key, cls)` at module load, with the key `<Mapping>Context.<Class>` so that two mappings with a class of one name (`orgchart` and `orgchart_keyless`) do not replace each other; reverse association methods call `getRelatedFinderClass(key)`.

Path aliases: `@model/*` → `src/model/*`, `@datafinder/*` → `src/datafinder/*`, resolved by `vite-tsconfig-paths` in Vitest.

### Python generator (`generator/`)

`generator/src/ts_generator/generator.py` — reads a `Mapping` object (from `../data-finder`'s model layer) and renders three Jinja2 templates into a flat output directory:

- `finder_base_template.txt` → `{ClassName}FinderBase.ts` (abstract base classes)
- `finder_template.txt` → `{ClassName}Finder.ts` (concrete classes + self-registration)
- `context_template.txt` → `{MappingName}Context.ts` (instantiates all finders)

Key generator behaviours:
- `to_ts_name(prop)` gives a property's camelCase id (`legalName`). **Only actual JS/TS reserved words** trigger a trailing `_` — type names like `symbol`, `string`, `number` are intentionally excluded.
- Reverse associations use `getRelatedFinderClass` (not `require`/`import`) to avoid circular ESM imports. The source finder's module must be imported before the reverse method is called — in tests, import the source finder explicitly first.
- All output lands in a single flat directory regardless of class packages.

### GraphQL (`src/datafinder/graphql-runner.ts`, `generator/src/ts_generator/graphql_generator.py`)

`GraphQLConnect` pushes filters, sorts and limits to the server using the endpoint's `GraphQLFilterConvention`, and expands to-many relations (a `[]` in the field path) into rows. It never compensates on the client: what it can't push or compute throws `GraphQLPushdownError` / `GraphQLUnsupportedError`. `graphql_generator.py` renders `graphql_finder_template.txt` for each `GraphQLClassMapping`; it reuses the helpers in `datafinder_graphql.generator`.

### Finders are generated from the markdown mappings

The finders the tests use are generated from the `data-finder-specs` markdown mappings (`example/generate_examples.py` → `tests/generated_examples/<name>/`, and `example/generate_graphql_examples.py` for GraphQL), the same mappings the specs are written against. There is no separate path from Python mapping objects: the generator takes a `Mapping` however it was built, and the markdown loaders build it. Two associations from one class to another (`Person` to `Firm` in `join_conditions`, `Employee` to `Country` in `joins_through_tables`) are specced, so the finder generator is checked against them.

### Tests (`tests/`)

- `duckdb-runner.ts` — `DuckDbRunner implements QueryRunner` using `@duckdb/node-api`; row retrieval via `result.getChunk(i).getRows()`.
- `generated_specs/*.test.ts` — **generated, not committed** by `scripts/generate_spec_tests.py` (`npm run generate:specs`) from the specs of `data-finder-specs`, one file per suite, so every spec has a TypeScript equivalent (the JSON query tree translated to a finder query, and nothing else: what the spec expects is read from its files when the test runs, by `spec-files.ts` as Python's `spec_files` does: the columns and values of the typed CSV, the full SQL of the spec's `.sql` file in the `data-finder-specs-sql-duckdb` package (downloaded into `.specs/sql/duckdb` by `scripts/specs_source.py`; each engine's SQL is a package of its own), compared exactly with `toSql('duckdb')` (see `spec-harness.ts`; no spec is excused, so a difference in the SQL is a change to make in the generator), and the skips and `approximate` of the JSON). A spec of a feature the port does not have yet is generated whole and skipped by the `UNPORTED` list of the generator. A spec of a call that the types of TypeScript refuse (`name[1]` and `name[::2]` of a text: an attribute has no `at`, and `slice` has no step) is generated under `@ts-expect-error` and runs nothing: `tsc` checks that the compiler refuses it (`refusedByTypes`). Don't edit by hand; they are made again each time. The tables are made by `spec-suites.ts` from each suite's `schema.sql` and `suite.json`, the runner is in `spec-harness.ts`. Accepted deviations, where the TS name is the idiomatic one (`tests/spec-files.ts` maps the labels): `strip`/`lstrip`/`rstrip` are `trim`/`trimStart`/`trimEnd` (labels `Trim Name`, `Trim Start Name`, `Trim End Name`), and `fill_null` is `orElse` (label `Or Else Name`); no `strip` alias, as JavaScript has no `strip`.
- `generated_specs/cases/*.ts` — the generated queries and their expectations, shared by the DuckDB tests (`generated_specs/*.test.ts`) and the GraphQL tests. Each group is a `SpecCase[]`; `SPEC_GROUPS` names the finder it runs on.
- `graphql-specs.test.ts` — runs those same cases against `GraphQLConnect` and `csv-graphql-server.ts` (a mock server seeded from the example CSVs, supporting `where`/`order_by`/`limit`/`asOf`/`businessDate`, and the dates a nested relation is given), using the finders in `tests/generated_graphql/`. Strict mode: a case with `skipGraphql` (from Python's `skip_backends`) is skipped, as is one that needs client-side computation (`GraphQLClientComputationError`: aggregates, scalar/window functions, group by). Anything else the server can't do is a failure.
- `tpch-bih-specs.test.ts` — the TPC-BiH benchmark (`tpch_bih_specs`): the cases in `specs/cases/tpch-bih.ts` and `specs/tpch-bih-tables.ts` (committed) are generated by `scripts/generate_tpch_bih_specs.py` (`npm run generate:tpch`, which needs a checkout of the data-finder repository: ../data-finder or `DATA_FINDER_CHECKOUT`, as the TPC-BiH cases are Python only and not published), the data by the Python project's generator through `scripts/tpch_bih_data.py` the first time a test asks (into `tests/.tpch-bih-data/`, ignored; without the checkout the TPC-BiH specs are skipped). It needs `duckdb` below 2: DuckDB 2's TPC-H extension writes other text than the expected rows were made with. A case no finder query can ask as the report does is skipped with its reason. Every case also runs as the report's SQL (`TPCH_BIH_SQL_CASES`: the statements `tpch_bih_sql.to_duckdb_statements` writes for DuckDB, generated, with the rows they must return), as Python's `test_tpch_bih_sql` does.
- `generated_specs/spark/*.test.ts` — **generated** with `generated_specs/` for every suite (as the Python project runs every suite on Spark; a spec that does not apply to Spark says so in the `skip` of its JSON, which the cases carry as `skipSpark`): the same cases against a local Spark over Spark Connect (gRPC) with the Databricks SQL: the rows are compared with the spec's CSV, and our Databricks SQL with the SQL Python sends to Spark (the `.sql` of `data-finder-specs-sql-spark`, downloaded into `.specs/sql/spark`), to the character (the DuckDB specs check it too, as it needs no Spark). No SQL fragments are checked. `spark-runner.ts` is the `QueryRunner` (the `ts-spark-connector` client) and `SparkSeedTarget`, which loads the suite of `spec-suites.ts` into Spark (the DDL of its `schema.sql` as Spark spells it, the CSV read by the server). `scripts/spark-connect.sh` starts the server with the Spark that PySpark ships (`uv sync --extra spark`, Java 17, the Connect jar is fetched from Maven the first time). They are excluded from `npm test` and run by `npm run test:spark`.
- Other `*.test.ts` — hand-written unit tests, one file for each source file (see Conventions), most of them against `tests/generated_examples/` finders; `timeout.test.ts` is about one behaviour across modules.

`tests/**/*` in `tsconfig.json` covers `tests/generated_examples/`.

### ER diagram viewer (`er-diagram/`)

Mermaid diagrams of the `data-finder-specs` models and mappings, built to static HTML (see `er-diagram/README.md`). data-finder's `mapping_markdown.export_json` (Python repo) parses the markdown with its loaders into JSON and `generate.mjs` draws it; `data-finder.config.json` says which models and mappings to show. It has its own `package.json` and tests (`npm test --prefix er-diagram`) and is excluded from vitest. The export needs data-finder >= 0.1.18; if its JSON changes, update `er-diagram/data.mjs` and `generate.mjs`. CI builds it and uploads `er-diagram/out` as the `er-diagrams` artifact. It is also published to npm as `data-finder-er-diagram` (a `data-finder-er-diagram` command) by `release.yml`, at the same version as the library: bump `er-diagram/package.json` and its lock file with the root version.

### Query UI (`query-ui/`)

A Vite + React app that builds SQL from a mapping, runs it on Databricks and keeps the rows in an in-page DuckDB (see `query-ui/README.md`). It is published to npm as `data-finder-query-ui` (by `release.yml`, at the same version as the library: bump `query-ui/package.json` and its lock file with the root version) in two forms: the `data-finder-query-ui` command (`bin/cli.mjs`: `build --mappings <folder>` copies `src/` into `.data-finder-query-ui/` in the user's project and builds it against their `node_modules`, writing `src/lib/app-mappings.ts` with an import for each mapping and aliasing `@datafinder/*` and `@model/*` to data-finder-ts's subpath exports; `serve` is `server/proxy.mjs`'s `startProxy` with the built page) and a React library (`src/index.ts`, built by `npm run build:lib --prefix query-ui` into `dist/lib` and `dist/types`; its declarations are made against the library's `dist`, so build that first). The app imports the library as `data-finder-ts` (aliased to `../src` in this repository). `scripts/smoke.sh` installs both tarballs into an empty project and runs the CLI; CI runs it. The generator writes `<Mapping>Metadata.ts` beside each context (`mapping_metadata` in `generator.py`, the shape in `src/datafinder/metadata.ts`), and `buildQuery` (`src/datafinder/query-builder.ts`) turns a plain `QuerySpec` into a finder query, so the UI needs no finder source of its own. It has its own `package.json`; `npm run generate --prefix query-ui` writes the example mappings to `query-ui/src/mappings/` (ignored). Its logic tests (`query-ui/tests/`) run with the root `npm test`; the page itself is only type-checked and built (CI job "Query UI"). `server/proxy.mjs` forwards the Statement Execution API with the token and refuses anything but a read-only SELECT; `DEMO=1` answers from DuckDB with the example data.
