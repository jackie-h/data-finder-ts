# Using Generated Finders

Generated finders provide a type-safe API for querying database tables without writing SQL.

## Setup

```ts
import { registerRunner } from 'data-finder-ts/datafinder/runner';
import { AccountFinder } from './generated/AccountFinder';
import { TradeFinder } from './generated/TradeFinder';

registerRunner(myRunner); // register once at app startup: a session of one runtime that serves any mapping
// to keep a runner for each environment, or to run on two at once, use a Session:
//   new Session(new MappingRuntime('qa', FinanceMappingStores, qaRunner), new MappingRuntime('uat', FinanceMappingStores, uatRunner));
//   await trade.findAll([...]).using('uat').toRows();   // or session.each(runtime => query.using(runtime).toRows())
```

## Query

```ts
const af = new AccountFinder();

const result = af.findAll(
  [af.id(), af.name()],  // columns to SELECT
  af.id().eq(42),         // optional WHERE filter
);

const sql: string        = result.toSql();
const rows: unknown[][]  = await result.toRows();
// rows[i] aligns to displayColumns order
```

A class with no milestoning has no dates to give. A milestoned class takes them first:

```ts
const tf = new TradeFinder();

tf.findAll(
  businessDate,           // Date | string | null  (null = not milestoned)
  processingDate,         // Date | string | null  (null = not milestoned); a 'YYYY-MM-DD' string or a DateOnly is a date literal, a Date or 'YYYY-MM-DD HH:MM:SS' a timestamp
  [tf.id(), tf.symbol()],
  tf.id().eq(42),
);
```

To read a milestoned class from one that has no milestoning, give the dates to the property that reaches it
(see Dates for a navigation): `af.findAll([af.name(), af.trades(undefined, { processingTime }).symbol()])`.

## Milestoning (temporal filtering)

Pass dates to `findAll` to snapshot data at a point in time. Temporal WHERE clauses are injected automatically.

| Type | `businessDate` | `processingTime` |
|---|---|---|
| None | optional | optional |
| Processing temporal | `null` | required |
| Processing snapshot (one datetime column) | `null` | required, equal to the time a row was taken |
| Single business date | required | optional |
| Business date range (`from`/`to` columns) | required | optional |
| Business date + processing | required | required |
| Bi-temporal | required | required |

A class with no milestoning of its own has no dates for a query: `findAll(columns, filter)` on `BranchFinder` takes none. The dates are given to the property that reaches a milestoned class, `branch.accounts(undefined, { processingTime }).name()` (see Dates for a navigation), as Legend's `branch.accounts(%time)`.

A business date range holds a row from its `from` date up to, but not including, its `to` date; a `NULL` end is open.

### Date ranges

Finders for tables with a business date (single business date, business date range, business date + processing, bi-temporal) also have `findForDateRange(from, to, processingTime, columns, filter?)`. It returns every record whose business date falls in the inclusive range; for tables with a business date range, records whose business-date interval overlaps it. The processing time is still a point-in-time filter, and `null` for a table that has no processing columns.

```ts
cpf.findForDateRange('2023-01-15', '2023-01-16', new Date(), [cpf.quantity()])
```

### Processing ranges

A processing snapshot finder also has `findForProcessingRange(from, to, businessDate, columns, filter?)`: the rows taken at any processing time from `from` up to and including `to`. A table joined from it with a processing range is read over the same range. The GraphQL runner has no processing range.

## SQL dialects

`toSql()` writes Postgres. Ask for another database's SQL with `toSql('duckdb')` or `toSql('databricks')`, and a runner that executes SQL declares its own with a `dialect` property (the DuckDB test runner is `'duckdb'`).

```ts
tf.findAll(null, null, [tf.symbol().alias('Symbol')]).orderBy(tf.symbol().descending()).toSql('databricks')
// SELECT t0.sym AS `Symbol` FROM … ORDER BY t0.sym DESC NULLS FIRST
```

The SQL the generator writes is Postgres, which is ANSI SQL wherever ANSI has the construct, as in Python: an interval is in the ANSI units (a week is 7 days and a microsecond a millionth of a second; a quarter is not a length of time), the name of a day is a `CASE` over its ISO number, and a difference between dates is written with `EXTRACT`, `DATE_TRUNC` and `CAST` and not a function of one database. A difference counts the boundaries crossed (a day is a change of date, an hour a change of hour, a month a change of month: January 31st to February 1st is one month, and a week is a change of week, which starts on a Monday); microseconds and quarters are refused. DuckDB runs the Postgres SQL as it is, apart from what the table below lists. Only what differs is written per dialect; everything the databases share is written once:

| | Postgres | DuckDB | Databricks |
|---|---|---|---|
| a result column's name | `"Name"` | `"Name"` | `` `Name` `` |
| a quote or backslash in a string | `'it''s'` | `'it''s'` | `'it\'s'` (a doubled quote would be lost, and `\` starts an escape) |
| join a group's values | `STRING_AGG(x, ',' ORDER BY …)` | same | `ARRAY_JOIN(TRANSFORM(ARRAY_SORT(COLLECT_LIST(…), comparator), …), ',')`: Spark 3.5 has no `LISTAGG` |
| ISO day of the week (Monday is 1) | `EXTRACT(ISODOW FROM x)` | same | `EXTRACT(DOW_ISO FROM x)` |
| a distance of a vector | pgvector's `COSINE_DISTANCE(x, CAST(ARRAY[…] AS VECTOR(n)))` | `ARRAY_COSINE_DISTANCE` over a `FLOAT[n]`, cast to a double | arithmetic over `ARRAY<FLOAT>` |
| `diffDays` and the others | `EXTRACT`, `DATE_TRUNC` and `CAST`; the days are the `DAY` of the interval between the dates as timestamps | same | the same, with `UNIX_SECONDS` for hours, minutes and seconds (a timestamp minus a timestamp is an interval, which `EXTRACT(EPOCH)` cannot read) |
| a date moved by days, months or years | `CAST(x + INTERVAL '7' DAY AS DATE)` (a date moved is a timestamp in Postgres and DuckDB, so it is cast back) | same | same |
| the order of a percentile's values | `ASC`, `DESC` | same | `ASC NULLS LAST`, `DESC NULLS FIRST`: where a missing value goes in Postgres |
| a regular expression | `x ~ p` | `REGEXP_MATCHES(x, p)` | `REGEXP_LIKE(x, p)` |
| a selected float | `CAST(1.5 AS DOUBLE PRECISION)` | `CAST(1.5 AS DOUBLE)` | `CAST(1.5 AS DOUBLE)` |

Every sort says where a missing value goes, `NULLS FIRST` or `NULLS LAST`, in every dialect (see [Sorting](#sorting)), so the same query gives the same order everywhere. `npm run check:dialects` parses the SQL the finders write in each dialect with sqlglot and lists where it differs from what sqlglot would write; a parse is weak evidence, though, since sqlglot accepts constructs a database does not. The dates in a difference are counted the same way in every dialect.

## Databricks

`DatabricksConnect` runs a query on a Databricks SQL warehouse through the SQL Statement Execution REST API. It writes Databricks SQL (`dialect` is `'databricks'`) and works from a browser, because the API is plain HTTPS.

```ts
import { DatabricksConnect, registerRunner } from 'data-finder-ts';

registerRunner(new DatabricksConnect({
  host: 'https://my-gateway.example.com',   // a server in front of the workspace; see below
  warehouseId: '1234567890abcdef',
  token: () => getAccessToken(),            // optional; a function is asked for every request
  catalog: 'main', schema: 'sales',         // optional: where unqualified tables resolve
}));

const rows = await new TradeFinder().findAll(null, null, [tf.symbol(), tf.price()]).limit(100).toRows();
```

- **Browsers need a gateway.** A Databricks workspace does not send CORS headers, so a page cannot call it directly. `host` is a server of yours that forwards `/api/2.0/sql/statements` to the workspace, and it can add the credentials itself (then pass no `token`), so no secret reaches the browser.
- **Results** come back inline as JSON (up to about 25 MiB; larger results fail in Databricks). Values are converted from their column types: `INT` and `DOUBLE` to numbers, `BIGINT` to a number or, when too large to be exact, a `bigint`, `DATE` to a `DateOnly`, `TIMESTAMP` to a `Date`, `BOOLEAN`, text as text, `NULL` as `null`. Structured values (arrays, maps, structs) come back as the JSON text Databricks sends.
- **Timeouts:** `.timeout(ms)` applies. A statement that outlasts it is cancelled in Databricks and a `QueryTimeoutError` thrown. A statement Databricks fails throws `DatabricksQueryError`, with Databricks' `code` and message.
- **SQL:** see "SQL dialects". `result.toSql('databricks')` shows exactly what is sent.

## Query timeout

Queries time out after 60 seconds by default. Override per query with `.timeout(ms)`; a runner that exceeds it rejects with `QueryTimeoutError`.

```ts
await af.findAll([af.name()]).timeout(5_000).toRows();
```

Custom `QueryRunner`s receive the timeout as the last argument to `select`.

## Filter operators

| Type | Methods |
|---|---|
| `StringAttribute` | `.eq(v)` `.contains(v)` `.startsWith(v)` `.endsWith(v)` |
| `IntegerAttribute` `DoubleAttribute` `DecimalAttribute` | `.eq(v)` `.gt(v)` `.lt(v)` `.gte(v)` `.lte(v)` |
| `DateAttribute` `DateTimeAttribute` | `.eq(v)` `.gt(v)` `.lt(v)` `.gte(v)` `.lte(v)` |
| `BooleanAttribute` | `.eq(v)` |

`.ne(v)` (not equal) is on every type, and it matches a row with no value, as Legend writes it: `category.ne('Finance')` is `category <> 'Finance' OR category IS NULL`, whatever the column. `.eq` never matches a missing value. Ordering comparisons on an optional property are written with an `IS NOT NULL` guard, which changes no row.

Combine with `.and()` and `.or()`. A chain reads left to right, each call taking everything before it as its left side, so the first line below is `(name is Acme or name is Beta) and id > 100` and the second is `(name is Acme and id > 100) or name is Beta`:

```ts
af.name().eq('Acme').or(af.name().eq('Beta')).and(af.id().gt(100))
af.name().eq('Acme').and(af.id().gt(100)).or(af.name().eq('Beta'))
```

To group differently, build the part that should bind first and combine it on the other side, e.g. `a.or(b.and(c))`.

### Functions of functions, and comparing them

The result of a function has the functions of its type, so they chain: `cf.name().toUpperCase().length()` is labelled "Length Upper Name", and `price().sqrt().floor()` works the same way. An expression can be compared like a column, with a value or with another expression: `cf.name().toUpperCase().eq('ACME CORP')`, `cf.name().length().gt(cf.category().length())`. The GraphQL runner does not compute either on the client.

### Trigonometric and exponential functions

A numeric column or expression has `.sin()`, `.cos()`, `.tan()`, `.asin()`, `.acos()`, `.atan()`, `.atan2(x)`, `.exp()` and `.log()` (the natural logarithm, `LN` in SQL). Angles are in radians. They are named "Sin Price" and so on, and chain like any other function.

`.power(n)` of an integer column by a whole, non-negative `n` is an integer (SQL's `POWER` gives a double, so it is written `CAST(POWER(id, 2) AS BIGINT)`); `abs`, `ceil`, `floor` and `mod` keep an integer an integer and so does `length()`. Any other power is a double.

### A missing value in a comparison

A missing value is different from any value, so a `ne` also matches it, whatever it compares: a column and a value (`f.category().ne('Finance')` is `category <> 'Finance' OR category IS NULL`), a function or expression of a column (`f.category().toUpperCase().ne('FINANCE')`), two columns (also true when one is missing and the other is not), and in a `having`. Two missing values are the same, so an `eq` of two columns that can be missing is also true when both are. `not()` of an equality is the other equality, and a `not()` over `and`/`or` is pushed in to what they join. The ordering comparisons (`lt`, `gt`, ...) are never true of a missing value. A count is never missing, so two counts compared are not widened.

### Comparing with another column

A column's comparisons (`eq`, `ne`, `gt`, `lt`, `gte`, `lte`) take another column or an expression as well as a value: `tf.price().gt(tf.cost().times(1.075))`, `tf.commitDate().lt(tf.receiptDate())`. `ne` is on every type. The date differences (`diffDays`, `diffMonths`, `diffYears`, and `diffHours`, `diffMinutes` and `diffSeconds` on a timestamp) take a column too: `tf.startDate().diffDays(tf.endDate())`.

### Arithmetic

A numeric column, aggregate, number function or another calculation has `.plus()`, `.minus()`, `.times()` and `.dividedBy()`, with a number or another numeric expression on the other side: `tf.price().times(tf.quantity())`, `tf.price().plus(1.5)`. A number on the left is a constant: `constant(100).minus(tf.price())`. Parentheses are written only where the meaning needs them, so `tf.price().plus(1).times(2)` is `(t0.price + 1) * 2` and `a.minus(b.minus(1))` keeps its brackets. A result is named "Expression" unless `.alias()` names it, and can be compared (`tf.price().times(2).gte(8)`), sorted and aliased. A query that holds an aggregate in a calculation is grouped like any other aggregate. The GraphQL runner does not compute it on the client.

### Joining text

`.concat(...parts)` on a text column or a function that gives text joins text, where Python writes `+`: `cf.name().concat(' (', cf.category(), ')')`. A part is a string, a text column, a function that gives text, or another concatenation, and `concat(...)` starts one from anything: `concat('Company: ', cf.name())`. Concatenations join into one, so `a.concat('-').concat(b)` is `a || '-' || b`. A NULL in any part makes the whole result NULL, as with SQL's `||`. The result is named "Expression" unless `.alias()` names it, and can be compared, sorted and aliased. The GraphQL runner does not compute it on the client.

### First day of a period

`.firstDayOfWeek()` (a Monday), `.firstDayOfMonth()`, `.firstDayOfQuarter()` and `.firstDayOfYear()` on a date or timestamp attribute give the date the period starts, as a date: `pf.tradeDate().firstDayOfMonth()`. The result is named after the function and the column (`First Day Of Month Trade Date`), and can be compared (`.eq(new DateOnly('2024-07-01'))`), sorted and aliased.

### Today, now, and the days of the week

`today()` and `now()` are the date and the time the query runs (`CURRENT_DATE`, `CURRENT_TIMESTAMP`): `pf.tradeDate().lt(today())`, `pf.settledAt().lt(now())`. They have the functions of a date and a timestamp, and `firstDayOfThisMonth()`, `firstDayOfThisQuarter()` and `firstDayOfThisYear()` are the first day of the period today is in. `mostRecentDayOfWeek(DayOfWeek.MONDAY)` is that day on or before today, and `previousDayOfWeek(DayOfWeek.MONDAY)` is that day before today (a week ago, if today is a Monday); both are also methods of a date or timestamp (`pf.tradeDate().previousDayOfWeek(DayOfWeek.FRIDAY)`). A date or timestamp also has `.weekOfYear()` (the ISO week, 1 to 53, a week starting on a Monday), `.dayOfWeek()` (the ISO day: Monday is 1 and Sunday is 7), `.diffWeeks(other)` (the weeks that start between the two: from a Sunday to the next day is 1, and from a Monday to the Sunday after it is 0), `.dayOfYear()`, `.dayOfWeekName()` (`Monday` ... `Sunday`), `.date()` (a timestamp without its time of day), `.addWeeks(n)` and `.subtractWeeks(n)`; a timestamp has `.addMicroseconds(n)` and `.subtractMicroseconds(n)`. Microseconds are not an interval unit in Databricks.

### The time between two timestamps

`a.minus(b)` on a timestamp (a column, an expression or a constant) is `a - b`, an interval, as Python's `datetime - datetime` is a `timedelta`: `tf.validTo().minus(tf.validFrom())`. `b` is another timestamp column or expression, or a `Date`. An interval is compared with an `Interval` (`Interval.days(731)`, `Interval.hours(36)`, `Interval.seconds(1.5)`) or another interval, sorted and aliased, and its `min()` and `max()` are intervals. It is not a number, so it has no arithmetic, `sum` or `average` (use `diffDays` or `diffSeconds` for a number). `constant(Interval.days(1))` and `when(...).then(Interval.days(1))` take one too, and `IntervalAttribute` is a column that holds one. The SQL is the difference of the two timestamps, compared with `INTERVAL '<seconds>' SECOND`. The DuckDB runner gives an interval as the value its driver gives (days and microseconds); an interval of months has no fixed length. The GraphQL runner does not compute it on the client.

## Concatenating results

`a.concatenate(b)` is the rows of two results that have the same columns, `UNION` (each distinct row once), and `a.concatenate(b, { all: true })` is `UNION ALL`, as Legend's `concatenate`. It is a result like any other: order it, limit it, offset it, or concatenate it again (`a.concatenate(b).concatenate(c)` is one flat chain of unions). A column of a result is named as `alias()` names it, or by its display name in snake_case (`Category` is `category`); `result.columnNames()` lists them and `result.column('category')` is the column as a typed attribute, to order a concatenated result by:

```ts
const rows = low.concatenate(high);
rows.orderBy(rows.column('category').ascending()).offset(1).limit(3);
```

The two results need the same column names, in the same order, each named once (name a repeated column with `alias()`). A side keeps its own `orderBy` and `limit` (in brackets in the SQL). The GraphQL runner has no union.

## Steps give a result of their own

`orderBy`, `limit`, `offset`, `slice`, `distinct`, `groupBy` and `having`, like `filter`, `extend`, `select` and `concatenate`, return a new result and leave the one they are written after as it was (`timeout` is the exception: it sets the timeout of the result it is called on). Keep what is returned: `rows.limit(3)` alone changes nothing.

A SELECT applies DISTINCT, then the order, then the offset, then the limit, in that order only. A step that comes next, or again, is folded into the SELECT it is written after (`orderBy(...).limit(3)` is one SELECT, `offset(1).limit(3)` is `LIMIT 3 OFFSET 1`, `limit(5).limit(2)` is `LIMIT 2` and `offset(2).offset(3)` is `OFFSET 5`). One that comes earlier than the last clause applied is a SELECT over the rows that SELECT gives: `limit(3).orderBy(...)` orders the three rows taken, and `limit(3).offset(1)` skips one of them. A sort after a limit or an offset is of the columns the result shows (`rows.column('name').ascending()`). `groupBy` and `having` apply to the rows a finder reads, so they come before a distinct, an order, an offset and a limit.

## Steps over a result: filter, extend, select

A result can be read as a relation, and each step is a query over the one before it, as Legend's relation functions are. A step takes functions of a row, whose columns are attributes (`r.price`, as Legend's `$r.price`): a column that is not there is refused when the query is built, with the columns there are.

```ts
const trades = tf.findAll(null, at, [tf.account().name().alias('account'), tf.symbol().alias('sym'), tf.price().alias('price')]);

trades.filter(r => r.price.gt(250));                                   // the rows for which every condition holds
trades.extend({ double: r => r.price.times(2) });                      // more columns, each from a row
trades.extend({ top: r => r.price.max().over([r.account]) })          // a window, then filter on it:
  .filter(r => r.price.eq(r.top)).select('account', 'sym', 'price');  //   what a WHERE over the rows cannot do
trades.select('sym', 'price');                                         // some columns, by name
```

`groupBy` and `aggregate` are steps too, as Legend's `groupBy` and `aggregate`:

```ts
trades.groupBy(r => r.account).aggregate({ total: r => r.price.sum(), n: r => r.price.count() });   // the keys, and an aggregate of each group
trades.groupBy(r => [r.account, r.sym]).aggregate({ total: r => r.price.sum() });                    // several keys
trades.groupBy(r => r.date.year().alias('year')).aggregate({ n: r => r.price.count() });             // an expression is named with alias()
trades.aggregate({ total: r => r.price.sum(), average: r => r.price.sum().dividedBy(5) });            // one row for the whole result
```

Each aggregate column must be an aggregate of the rows of its group (`sum`, `count`, `average`, `min`, `max`, ... also inside arithmetic). `groupBy` with finder attributes (`f.findAll([...]).groupBy(f.category())`) is as before; the two forms are told apart by their arguments and cannot be mixed. A `filter` after it reads the groups' columns, and is a `HAVING` of the select that groups, written over what each column is: `totals.filter(r => r.total.gt(400))` is `GROUP BY ... HAVING SUM(price) > 400.0`. A result that is distinct, ordered, offset or limited, or that shows a window, is filtered in a `WHERE` over a select of it.

`join` puts two results together, as Legend's `join`. The condition is a function of a row of each (`and` / `or` combine comparisons), and `how` is one of ANSI SQL's join types, `'inner'`, or `'left'`, `'right'` and `'full'`, the outer joins that keep the rows that find no match, with NULL for the other side's columns:

```ts
orders.join(customers, (o, c) => o.customerId.eq(c.id), 'inner');      // only the orders that have a customer
orders.join(customers, (o, c) => o.customerId.eq(c.id), 'left');       // every order, with a customer or NULL
lines.join(others, (a, b) => a.order.eq(b.order).and(a.supplier.ne(b.supplier)), 'inner');
```

The result has the columns of both sides, which must be named differently (as Legend requires): name them with `alias()`, or `extend` then `select`. It is a result like any other, so it can be joined again, filtered, grouped and ordered. The SQL is `FROM (left) AS t1 INNER JOIN (right) AS t2 ON (...)` inside the query that reads it.

`exists(other, condition)` is a condition for a `filter`: whether `other` has a row for which the condition holds, as Legend's `exists(e | ...)` and SQL's correlated `EXISTS (SELECT 1 FROM other WHERE ...)`. The function is of a row of `other`, and it reads the row being filtered from the function it is in; `.not()` is `NOT EXISTS`, and it combines with `and` / `or`:

```ts
import { exists } from 'data-finder-ts';

accounts.filter(r => exists(dearTrades, t => t.account.eq(r.account)));            // accounts that have a trade over 350
accounts.filter(r => exists(dearTrades, t => t.account.eq(r.account)).not());      // and those that have none
lateLines.filter(l1 => exists(lines, l2 => l2.order.eq(l1.order).and(l2.supplier.ne(l1.supplier))));
```

A result tested against itself reads as two relations. (This is different from `f.account().exists()`, which asks if a property has a value.)

The result of a step is a result: order it with `.column(name)` (`rows.orderBy(rows.column('price').ascending())`), limit it, concatenate it. A row's attributes are loosely typed (`ResultRow`): a column's type is known when the query is built, not by the compiler.

## Sorting

Sort with `.orderBy()` and limit with `.limit()`. Several `orderBy` calls accumulate: the latest call takes priority and the earlier ones break its ties, so the two sorts below order by category and then by name. Sorting a column again replaces its earlier direction.

```ts
cf.findAll([cf.name(), cf.category()])
  .orderBy(cf.name().ascending())
  .orderBy(cf.category().ascending())
```

A missing value is the smallest value, as in Legend's databases: it comes first when sorting ascending and last when sorting descending, on every engine. `nulls` says otherwise:

```ts
cf.category().ascending()                      // a company with no category first (the default)
cf.category().ascending({ nulls: 'last' })     // a company with no category last
cf.category().descending({ nulls: 'first' })   // a company with no category first, then Technology, then Finance
```

Every sort says where a missing value goes, with `NULLS FIRST` or `NULLS LAST`, a column that cannot be missing included: the SQL is Postgres, where a missing value is the largest, and each engine has a default of its own, so the SQL does not leave it to them. `nulls` is on every sort: by a column, an aggregate, the `orderBy` of `join` and of a window such as `rank`, and in the GraphQL runner, which sends `asc_nulls_first` and the like to the server. JavaScript's own `sort` puts a missing value last whichever way it sorts, so a result sorted again on the client keeps this order only if it is sorted with the same rule.

A result can also be ordered by an aggregate or another expression: `cf.findAll([cf.category(), cf.id().count()]).orderBy(cf.id().count().descending(), cf.category().ascending())`. Each expression is its own sort, so ordering by one again adds a sort.

`.distinct()` returns each row once (`SELECT DISTINCT`): `cf.findAll([cf.category()]).distinct()`. A sort on a distinct query has to use a selected column. The GraphQL runner removes the duplicates on the client, so it applies a limit after that rather than on the server.

`.offset(n)` skips the first `n` rows and `.slice(start, stop)` keeps rows `start` up to `stop`, counting from 0. Sort first: without an order, which rows come first is not defined. The GraphQL runner applies the offset on the client, after the sort, and the limit after that rather than on the server.

## Naming columns

A column is named in the result after its property. Give it another name with `.alias()`, on an attribute, an aggregate or a function of a column:

```ts
cf.findAll([cf.name().alias('Company'), cf.id().count().alias('N')])
```

A condition can be named too (`cf.id().gt(3).alias('Big')`). A sort has no `.alias()`. Aliasing an alias replaces its name.

## Joins

Call a related finder method to include a JOIN and access its columns:

```ts
const tf = new TradeFinder();

tf.findAll(null, new Date(),
  [tf.account().name(), tf.symbol(), tf.price()],
  tf.account().name().eq('Acme'),
).toRows();
```

Chains are arbitrarily deep: `tf.account().address().city().eq('London')`.

A property can be mapped through other tables: a table with no class of its own turns a number in the row into a code, and the class that has the code is reached from there. The generated finders join through each table in turn, so `ef.citizenship().name()` needs nothing more than the mapping. The same goes for a property of an embedded object that reaches another table (`ef.home().country().name()`).

### Embedded (denormalized) columns

If the mapping declares flat columns on the table that duplicate a related property (e.g. `acct_name` for `account.name`, see `finance_mapping_embedded.md`), the generated finders carry them as join-less alternates. When every property taken from a related table has one, whether projected, filtered, grouped, ordered or partitioned on, the JOIN is left out of the SQL. If any property from that table lacks one (e.g. `account().id()`), the real join is used for all of them.
### A condition on a join

A mapping's association can have a condition besides its key columns, as Legend's `Join Firm_Person(firms.id = persons.firm_id and firms.flag is null ...)`: an Association table with a `Condition` column (see the `join_conditions_mapping.md` example), written as `table.column` over the two tables the row joins. The generated finders AND it into the `ON` of the left outer join, so a row it rejects leaves the joined columns NULL and drops no row, and it reads the same from the other end of the join, so the reverse navigation uses it too. For a hop of a property mapped through other tables each hop has its own. A table joined to itself is written with `{target}` for the side it reaches, as Legend's `personTable.MANAGERID = {target}.ID`; the generated finders then pass the condition as a function of the two sides, and followed from the other end the sides trade places. The GraphQL runner reads no join conditions.

Underneath, a join is `JoinOperation(name, target, operation, kind)`, as Legend's `Join` and Python's: `kind` is one of ANSI SQL's `JoinKind` (`INNER`, `LEFT`, `RIGHT`, `FULL`), `operation` is its one condition, and the owner of each column in it says which side of the join it is on. A table joined to itself is read through a `TableAlias` of it, which has columns of its own, so `employee.manager_id` and `manager.id` are different columns. `JoinOperation.onKeys(...)` is the equality of two key columns; `keysJoin(...)` (what the generated finders call) adds a condition to it.

### Filtering a join by property

A related-finder accessor accepts property values to restrict the joined rows (an equality filter on the join, so unmatched rows stay as NULLs rather than being dropped):

```ts
ef.findAll([ef.firstName(), ef.projects({ code: 'ALPHA' }).name()])
```

### Filtering a navigation

A navigation can say which of its rows it reaches, as Legend's `x.locations->filter(f | $f.place in ['Hoboken', 'New York'])`. `filter` takes a function of the navigation, which writes the condition from its attributes:

```ts
const locations = pf.locations().filter(each => each.place().isIn(['Hoboken', 'New York']));
pf.findAll([pf.name(), locations.place(), locations.visits()]);
```

```sql
SELECT t0.name, t1.place, t1.visits FROM geo.people AS t0
LEFT OUTER JOIN geo.locations AS t1 ON (t0.id = t1.person_id AND t1.place IN ('Hoboken', 'New York'))
```

The condition is in the `ON` of the join of the navigation, not in the `WHERE`. A person with no location that holds is still a row, with NULL for what the navigation reads; a condition in the query, `findAll(columns, pf.locations().place().isIn([...]))`, is a `WHERE` and drops that person.

Read the columns from a filtered navigation to read them from one join. A filter whose condition is the same as one already made on that navigation is that filtered navigation, so the filter can be written out for each column and still be one join. Conditions are the same when they say the same thing the same way: the same operations over the same columns and values, so `isIn(['Hoboken', 'New York'])` and `isIn(['New York', 'Hoboken'])` are two joins. A condition that says something else is a join of its own, so two different filters on one navigation are two joins. A filter of a filtered navigation holds both conditions, a filter on a navigation below another filters that join, and the condition is ANDed with the condition a mapping gives the join, and, on a milestoned class, with its milestoning at the dates of the query. A to-one milestoned step reached through another milestoned step that the filter and the columns both read is joined once for the filter and again for the columns, as Legend joins it. The GraphQL finder cannot filter a to-one navigation: only a list takes a `where`.

A condition can read through another navigation: `pf.locations().filter(each => each.region().name().eq('East'))`. The region is joined from the locations, so after them, and its condition cannot be in the `ON` of the join to the locations. The navigation is then read from a query of its own, in which the steps below it are joined and the condition is the `WHERE`:

```sql
SELECT t0.name, t1.place FROM geo.people AS t0
LEFT OUTER JOIN (SELECT t2.person_id AS "person_id", t2.place AS "place" FROM geo.locations AS t2
                 LEFT OUTER JOIN geo.regions AS t3 ON (t3.id = t2.region_id) WHERE t3.name = 'East') AS t1 ON (t0.id = t1.person_id)
```

A person with no location that holds is still a row, as before.

### Dates for a navigation

A related-finder accessor takes the dates it is read at as a second argument, when they are not the query's: `tf.account(undefined, { processingTime: '2023-12-01 12:00:00' }).name()`. The first argument is the property values to filter by (see Filtering a join by property). The dates are used for the milestoned table the navigation reaches and for every step below it unless that step is given its own. A date given to a navigation is a point in time, so it ends a range the query asked for. `businessDate` and `processingTime` take a `Date` or a string.

A GraphQL finder takes them too: `branch.accounts(undefined, { processingTime })` sends `accounts(asOf: "...")` with the relation, using the argument names of the milestone the related query declares. A query with no milestone takes no date and the accessor throws a `TypeError`; one relation selected at two different dates throws `GraphQLUnsupportedError`. A class with no milestone has a `findAll(columns, filter)` with no dates, so a date is given to the relation that reaches the milestoned query.

### Existence filters

`exists()` and `notExists()` on a related finder keep only rows that do (or don't) have a match through that join:

```ts
ef.findAll([ef.firstName()], ef.manager().notExists())   // employees with no manager
```

They compile to a LEFT JOIN checked for NULL. For a to-many join that is only asked whether a row exists, the join is to a sub-select of the distinct join column, so the row is not repeated once per match; if the query also reads a value through that join, it stays a plain join and the row repeats for each child.

## SQL views

A query with no dates becomes a view: `toView(name, schema)` on the result of `findAll`, with `null` for the business date and the processing time. It uses the same `findAll` syntax, so the filter, joins, `groupBy`, aggregates and window functions come across.

```ts
const view = tf.findAll(null, null, [tf.symbol(), tf.account().name()])
  .toView('trade_account', 'reporting');

view.columnNames();                 // ['symbol', 'account_name', 'in_z', 'out_z']
view.toSql();                       // CREATE OR REPLACE VIEW reporting.trade_account AS SELECT ...
view.toSql('databricks');           // the same DDL in another dialect

const rows = await view.result().orderBy('symbol').toRows();   // creates the view on the registered runner, then reads it
```

- Each column is named after its display name in snake_case (`Account Name` is `account_name`). Display names chain along the join path, so `account().branch().city()` is `account_branch_city`.
- The view exposes the root table's milestoning columns (`in_z`, `out_z`, ...), so whoever reads it picks the point in time. A grouped view groups by those columns too.
- Every joined milestoned table is pinned to the version that applied when the root row was recorded, so a later change to reference data never alters rows already in the view. A join that cannot be anchored (a business-dated table joined from one with no business date) is rejected with `ViewDefinitionError`, as are dates given to a join, a query with dates, `orderBy`, `limit`, `offset`, `distinct`, `having`, a view over a union, duplicate column names and names that are not plain identifiers.
- A view has no ORDER BY, so `result().orderBy('column')` orders the read-back, not the view.
- `toRows()` of a view needs a runner with `createView(view)` and `selectView(view, orderBy, timeoutMs)`; one without them throws. `DuckDbRunner` in `tests/` has both. `DatabricksConnect` does not: its DDL is for you to run, from `toSql('databricks')`.
- A view is not a mapping: GraphQL has no views.
- Python also writes views as a Liquibase changelog (`datafinder_liquibase`); that package is not ported.

## A class mapped to a query written as SQL

A mapping can map a class to a query written as SQL, as it maps one to a table (see `sql_queries_mapping.md`): a `Query` section whose heading names the query and the class, with the SQL in a `sql` block (PostgreSQL: `SELECT [DISTINCT]`, joins, `WHERE`, `GROUP BY` with aggregates, `HAVING`, `UNION`, named expressions), then the columns it gives and what they map to. Nothing is created in the database: the SQL is read when the mapping is loaded, checked against the tables and columns there are, and the generator writes it into a `<Mapping>Queries.ts` module as the query model (`TableAlias` of a `QuerySpecification`, with typed columns of its own). A query over the class then writes it as a derived table, `FROM (SELECT ...) AS t0`; a query can read an earlier one, and a class mapped to a query has associations like any other. A query is milestoned as a table is, by the columns its SQL gives (name the scheme in the heading), so a query over the class, or a join to it, is given the dates over the query's columns. `count()` on such a class counts the rows the query gives.

## Count

```ts
af.findAll([af.count()]).toSql()
// → SELECT COUNT(*) FROM ref_data.account_master
```

`countAll()` counts the rows of a group, `COUNT(*)`, where `.count()` of a column skips rows where it is missing:
`f.findAll([f.category(), countAll()]).groupBy(f.category())`. `.std()` and `.var()` give the sample standard
deviation and variance, and `.std(0)` / `.var(0)` the population ones, as in pandas. `.min()` and `.max()` also work on
text and dates. A group is a column or an expression: `.groupBy(f.tradeDate().year())`.

An expression has the aggregates a column has: `f.price().times(f.quantity()).sum()`, `constant(1).sum()`,
`when(f.price().gt(10)).then(5.5).otherwise(1.5).sum()`. A condition has `.all()` and `.any()`:
`f.price().gt(10).all()` is true for a group where every row holds.

`.having(...)` keeps the groups that satisfy a condition on an aggregate or a grouping column:
`f.findAll([f.category(), countAll()]).groupBy(f.category()).having(countAll().gt(1))`. An aggregate compares
as a column does (`eq`, `ne`, `lt`, `lte`, `gt`, `gte`), and `contains`, `startsWith` and `endsWith` also work on an
expression that holds text, such as `f.name().toUpperCase().startsWith('AC')` or a joined text. The GraphQL runner
throws `GraphQLClientComputationError` for `having`.

`isIn` and `isNotIn` work on an expression as on a column: `f.name().substring(0, 4).isIn(['beta', 'Hell'])`. A date part,
a date difference and a moved date compare with the comparisons of a column (`eq` ... `gte`, `isIn`):
`f.validFrom().year().isIn([2019, 2020])`, `f.validFrom().diffDays(date).gte(31)`, `f.validFrom().addDays(1).gt(date)`.

`.not()` negates a condition, `f.name().startsWith('Acme').not()` (a negation of a negation is the condition itself), and
`.regexSearch(pattern)` is a regular expression searched anywhere in the text (Python's `re.search`): `f.name().regexSearch('^(Acme|Beta) .*p$')`; `.regexFullmatch(pattern)` matches the whole text (`re.fullmatch`), so `f.name().regexFullmatch('Acme|Beta')` is one of the two and not a start or an end. They are
`REGEXP_MATCHES` in DuckDB, `~` in Postgres and `RLIKE` in Databricks; `contains`, `startsWith` and `endsWith` match their
text literally. The GraphQL runner cannot push a negation or a regular expression and throws `GraphQLPushdownError`.

`.countDistinct()` counts the different non-NULL values (`COUNT(DISTINCT column)`); use it with `.groupBy()` to count per group. The GraphQL runner does not compute aggregates on the client.

`.percentile(p)` is the value that the fraction `p` (between 0 and 1) of a group falls below, so `percentile(0.5)` is the median: `tf.findAll(null, null, [tf.account().name(), tf.price().percentile(0.5)]).groupBy(tf.account().name())`. It interpolates between the neighbouring values, so it is a double, unless `percentile(0.5, { continuous: false })`, which gives the nearest value that is there, of the type of the column; `{ ascending: false }` reads the group from the largest value. `quantile(p, { method })` is the same with the name of the method: `'linear'` (the default, interpolated) or `'inverted_cdf'` (a value that is there). It is the ANSI `PERCENTILE_CONT` or `PERCENTILE_DISC ... WITHIN GROUP (ORDER BY ...)`, is of a group and is not given a window, and works on an expression as on a column (`tf.price().times(2).percentile(0.5)`). The GraphQL runner has no percentile.

`.join(separator, orderBy)` on a string attribute joins the values of a group into one text (`STRING_AGG`): `cf.findAll([cf.category(), cf.name().join(', ', [cf.name().ascending()])]).groupBy(cf.category())`. `orderBy` is the order they are joined in; without it the order is not defined. Missing values are skipped.

### Grouping

With no `.groupBy()`, a query that selects aggregates is grouped by its other columns, as a DataFrame's `groupby(columns).agg(...)` is: `cf.findAll([cf.category(), cf.id().count()])` counts per category. A query that selects only aggregates over the root's own columns is not grouped, so the aggregate covers every row. An aggregate read through a to-many association is computed for each row of the root, as Legend does, so the root's primary key is grouped by too: `ef.findAll([ef.name(), ef.employees().id().count()])` gives each employee the count of their own reports, 0 for none. An explicit `.groupBy()` is used as given.

An aggregate can be aggregated again over the groups of the query: `ef.employees().id().sum().average()` is the average, over the groups, of each employee's sum of their reports' ids (`sum`, `min`, `max`, `average`, `count`, and `join` for text: `ef.employees().name().join('*').join('-')`). The inner aggregates are worked out for each row of the root, as above, in a query grouped by the root's key that the root is joined to; the outer aggregate reads its column:

```sql
SELECT t1.name AS "Manager Name", SUM(t2.aggCol) AS "Sum Expression" FROM hr.employees AS t0
LEFT OUTER JOIN hr.employees AS t1 ON (t1.id = t0.manager_id)
LEFT OUTER JOIN (SELECT t3.id AS "id", SUM(t4.id) AS "aggCol" FROM hr.employees AS t3
                 LEFT OUTER JOIN hr.employees AS t4 ON (t3.id = t4.manager_id) GROUP BY t3.id) AS t2 ON (t0.id = t2.id)
GROUP BY t1.name
```

## Constant columns

`constant(value)` selects a fixed value next to the columns. It is named "Constant" unless `.alias()` gives it a name. A `DateOnly` is a date and any other `Date` a timestamp; a number is an integer or a float.

```ts
import { constant } from 'data-finder-ts';

cf.findAll([cf.name(), constant('EU').alias('Region')])
```

The GraphQL runner fills a constant in itself rather than reading it from the server, so a query needs at least one real field too.

## Conditions as columns, and `when`

A condition (a comparison, a null check, `isIn`, `exists`, or `.and()` / `.or()` of those) can be selected as a column: true or false for each row, named "Expression" unless `.alias()` names it. A comparison with a missing value is missing, not false.

`when(condition).then(value).otherwise(value)` is a value that depends on a condition (`CASE WHEN`). Further cases follow with `.when(...).then(...)`; with no `otherwise` the value is missing. A value is a column, an expression or a plain value.

```ts
import { when } from 'data-finder-ts';

cf.findAll([cf.name(), when(cf.category().eq('Technology')).then('tech').otherwise('other')])
cf.findAll([when(cf.id().lt(2)).then('low').when(cf.id().lt(4)).then('mid').otherwise('high')])
```

A `when` can be the filter of a query: `when(cf.category().eq('Technology')).then(true).otherwise(false)` keeps the rows where it is true, and with no `otherwise` the rows where the condition fails are dropped. It is a `CASE` in the `WHERE`.

The object `when(...)` returns has a `then` method, so don't `await` it before calling `.then(value)`. The GraphQL runner does not compute either on the client.

## Vector search

A column of embeddings is a `Vector` property, mapped to a column of type `VECTOR(n)`, where `n` is the number of numbers in each vector:

```
| embedding | VECTOR(3) |     | Y        | embedding |
```

It is compared with a vector (an array of numbers of the same length) by a distance, which is a number of the query like any other: it can be selected, rounded, compared and ordered by.

```ts
const query = [1.0, 0.2, 0.0];    // embedded by the caller: this library compares vectors, it does not make them

cf.embedding().cosineDistance(query);   // 0 for the same direction: 1 - a . b / (|a| |b|)
cf.embedding().l2Distance(query);       // the Euclidean distance
cf.embedding().innerProduct(query);     // a . b, a similarity: larger is nearer

// the 5 nearest technology companies, with how near
const distance = cf.embedding().cosineDistance(query);
cf.findAll([cf.name(), distance], cf.category().eq('Technology')).nearest(distance, 5);

// the companies within a distance
cf.findAll([cf.name()], distance.lt(0.3));
```

`nearest(distance, k)` is the `k` rows with the smallest `cosineDistance` or `l2Distance`, or the largest `innerProduct`, the nearest first. A row with no vector comes after all that have one. It is an exact search: an engine may answer it from an approximate index, but that is for the database to set up. A vector of another length than the column's is refused. The vectors of a query must come from the same embedding model as the column's. DuckDB (a `FLOAT[n]` column) runs these queries, and Databricks (an `ARRAY<FLOAT>` column) is sent arithmetic over the arrays; for Postgres the SQL is pgvector's (`VECTOR(n)`). The GraphQL runner does not compute them.

## Replacing a missing value

`.orElse(default)` (`COALESCE` in SQL) selects the value, or `default` when it is NULL. It works on any attribute, including one reached through an association (for example a manager that may not exist). The default is a string, number or boolean.

```ts
ef.findAll([ef.name(), ef.manager().name().orElse('nobody')])
```

The GraphQL runner does not compute functions on the client, so it reports `GraphQLClientComputationError` for an `orElse` column, as for the other functions.

## Reverse associations

When a `Trade → Account` association exists, `AccountFinder` gets a `trades()` method. Because ESM circular imports can't be resolved statically, finders self-register at module load — import the source finder first:

```ts
await import('./generated/TradeFinder'); // registers TradeRelatedFinder
const { AccountFinder } = await import('./generated/AccountFinder');

const af = new AccountFinder();
af.findAll([af.name(), af.trades().symbol()]).toRows();
```

## Implementing QueryRunner

```ts
import type { QueryRunner, QueryTarget } from 'data-finder-ts/datafinder/runner';

class MyRunner implements QueryRunner {
  async executeQuery(sql: string, target: QueryTarget): Promise<unknown[][]> {
    return myDb.query(sql);
  }
}
registerRunner(new MyRunner());
```
