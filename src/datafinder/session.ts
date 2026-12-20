/**
 * A `MappingRuntime` is where the data of a mapping is, and a `Session` is the runtimes a program runs its queries on, as in the Python `data-finder`.
 *
 * The finders are generated in advance and hold no connection. A query asks the current session for the runtime that serves its mapping, and the runtime
 * for the connection of the data store its tables are in:
 *
 * ```ts
 * const session = new Session(new MappingRuntime('qa', stores, () => DuckDbRunner.open('qa.db')));
 * await trade.findAll([...]).toRows();                       // the one runtime of the mapping runs it
 *
 * const both = new Session(new MappingRuntime('qa', stores, qa), new MappingRuntime('uat', stores, uat));
 * await trade.findAll([...]).using('uat').toRows();           // two runtimes serve the mapping: say which
 * const rows = await both.each(runtime => trade.findAll([...]).using(runtime).toRows());   // { qa: [...], uat: [...] }
 * ```
 *
 * It differs from Python where JavaScript does. There is no `with session.on(name):` block: nothing ambient says which runtime a query is built for (an
 * `await` in the block would leave it, and a browser has no `AsyncLocalStorage`), so a result is given its runtime with `using`, and `each` hands it to
 * the function. A connection is what a query runs on, so it is as likely to be a service (the Databricks API, a GraphQL server) as a database: it is a
 * runner, or a function that makes one when a query first needs it, and there is no pool or URL scheme of backends here.
 *
 * A runtime connects to nothing until a query runs, and closes what it made when it is closed (`await session.close()`, or the end of
 * `await using session = new Session(...)`). A runner that was given to it is the caller's and is not closed.
 */
import type { QueryRunner } from './runner';
import type { DataStore } from '../model/relational';

/** The runner of a connection, or a function that makes it when a query first needs it (and that the runtime closes with itself). */
export type Connection = QueryRunner | (() => QueryRunner | Promise<QueryRunner>);

/** What a generated `<Mapping>Stores` module has: the name of the mapping, and its data stores by name. */
export interface MappingStores {
  readonly MAPPING: string;
  readonly DATA_STORES: Readonly<Record<string, DataStore>>;
}

export const NO_SESSION = 'There is no session to run the query on: make one, as new Session(new MappingRuntime(name, mapping, connection))';

/** A query was run with no runtime to run it on. */
export class NoRuntimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NoRuntimeError';
  }
}

/** A query was run when several runtimes serve its mapping, and none was chosen. */
export class AmbiguousRuntimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AmbiguousRuntimeError';
  }
}

function isRunner(value: unknown): value is QueryRunner {
  return typeof value === 'object' && value !== null && typeof (value as { select?: unknown }).select === 'function';
}

function isConnection(value: unknown): value is Connection {
  return typeof value === 'function' || isRunner(value);
}

/**
 * The connections to the data stores of one mapping: what a query of the mapping runs on.
 *
 * `mapping` is the name of the mapping, or its generated `<Mapping>Stores` module, whose data stores then say what `connections` must have; with none, the
 * runtime serves a query of any mapping. `connections` is each data store's connection by the store's name; a mapping that has one data store may be given
 * its connection alone. Nothing is connected until a query runs.
 */
export class MappingRuntime {
  readonly mapping: string | undefined;
  private readonly _connections = new Map<string | undefined, Connection>();
  private readonly _runners = new Map<string | undefined, Promise<QueryRunner>>();
  private readonly _made: QueryRunner[] = [];
  private _closed = false;

  constructor(readonly name: string, mapping: string | MappingStores | undefined, connections: Connection | Readonly<Record<string, Connection>>) {
    this.mapping = typeof mapping === 'object' ? mapping.MAPPING : mapping;
    if (isConnection(connections)) {
      this._connections.set(undefined, connections);   // the only data store's, whatever it is called
    } else {
      for (const [store, connection] of Object.entries(connections)) this._connections.set(store, connection);
      if (this._connections.size === 0) throw new Error(`The runtime '${name}' has no connection`);
    }
    if (typeof mapping === 'object') {
      const stores = Object.keys(mapping.DATA_STORES);
      if (this._connections.has(undefined)) {
        if (stores.length > 1) throw new Error(`The mapping '${this.mapping}' has the data stores ${stores.join(', ')}: the runtime '${name}' needs a connection for each`);
      } else {
        const given = [...this._connections.keys()] as string[];
        if (stores.some(s => !given.includes(s)) || given.some(s => !stores.includes(s))) {
          throw new Error(`The runtime '${name}' has connections for [${[...given].sort().join(', ')}], but the mapping '${this.mapping}' has the data stores [${stores.join(', ')}]`);
        }
      }
    }
  }

  /** Whether this runtime serves a query of `mapping` (one that names none is served by any). */
  serves(mapping: string | undefined): boolean {
    return this.mapping === undefined || mapping === undefined || this.mapping === mapping;
  }

  get closed(): boolean { return this._closed; }

  /** The runner of the connection of `store` (the only connection, if it was given alone), made when it is first asked for. */
  runnerFor(store?: string): Promise<QueryRunner> {
    if (this._closed) return Promise.reject(new NoRuntimeError(`The runtime '${this.name}' is closed`));
    const key = store !== undefined && this._connections.has(store) ? store : undefined;
    const connection = this._connections.get(key);
    if (connection === undefined) {
      const has = [...this._connections.keys()].sort().join(', ');
      return Promise.reject(new NoRuntimeError(`The runtime '${this.name}' has no connection for the data store '${store}' (it has ${has})`));
    }
    let runner = this._runners.get(key);
    if (runner === undefined) {
      const made = typeof connection === 'function' ? this._make(connection) : Promise.resolve(connection);
      runner = made;
      this._runners.set(key, made);
      // a connection that failed is not kept: the next query tries again
      made.catch(() => { if (this._runners.get(key) === made) this._runners.delete(key); });
    }
    return runner;
  }

  private async _make(make: () => QueryRunner | Promise<QueryRunner>): Promise<QueryRunner> {
    const runner = await make();
    this._made.push(runner);
    return runner;
  }

  /** Close what this runtime made. It can be called again. */
  async close(): Promise<void> {
    this._closed = true;
    const made = this._made.splice(0);
    this._runners.clear();
    for (const runner of made) await runner.close?.();
  }

  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

let _current: Session | undefined;
let _makingDetached = false;

/** The session queries run on, or none. */
export function currentSession(): Session | undefined { return _current; }

/**
 * The runtimes of a program. A new session becomes the current one, and closes the one it replaces (`Session.detached` leaves the current one alone,
 * for a test that needs two). It closes its runtimes with `close`, and at the end of `await using session = new Session(...)`.
 */
export class Session {
  readonly runtimes: ReadonlyMap<string, MappingRuntime>;
  private _closed = false;

  constructor(...runtimes: MappingRuntime[]) {
    this.runtimes = Session._named(runtimes);
    if (_makingDetached) return;
    const previous = _current;
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- a new session is the current one, as in Python
    _current = this;
    if (previous !== undefined && previous !== this) void previous.close();
  }

  /** A session that is not the current one, and replaces none. */
  static detached(...runtimes: MappingRuntime[]): Session {
    _makingDetached = true;
    try {
      return new Session(...runtimes);
    } finally {
      _makingDetached = false;
    }
  }

  private static _named(runtimes: MappingRuntime[]): Map<string, MappingRuntime> {
    const names = runtimes.map(r => r.name);
    const duplicates = [...new Set(names.filter((n, i) => names.indexOf(n) !== i))].sort();
    if (duplicates.length > 0) throw new Error(`A session cannot have two runtimes of the same name: ${duplicates.join(', ')}`);
    return new Map(runtimes.map(r => [r.name, r]));
  }

  get closed(): boolean { return this._closed; }

  /** Close every runtime. A closed session is not the current one any more. It can be called again. */
  async close(): Promise<void> {
    this._closed = true;
    if (_current === this) _current = undefined;
    for (const runtime of this.runtimes.values()) await runtime.close();
  }

  [Symbol.asyncDispose](): Promise<void> { return this.close(); }

  /** The runtime of this session of that name. */
  runtime(name: string): MappingRuntime {
    const found = this.runtimes.get(name);
    if (found === undefined) throw new NoRuntimeError(`No runtime of the name ${name} (the session has ${[...this.runtimes.keys()].join(', ')})`);
    return found;
  }

  /** The runtime to run a query of `mapping` on: the only one that serves it. Several serve it, and the query says which with `using`. */
  runtimeFor(mapping: string | undefined): MappingRuntime {
    if (this._closed) throw new NoRuntimeError('This session is closed');
    const serving = [...this.runtimes.values()].filter(r => r.serves(mapping));
    if (serving.length === 0) throw new NoRuntimeError(`No runtime in this session serves the mapping '${mapping}'`);
    if (serving.length > 1) {
      throw new AmbiguousRuntimeError(`The mapping '${mapping}' has the runtimes ${serving.map(r => r.name).join(', ')}: choose one with using(name)`);
    }
    return serving[0];
  }

  /**
   * The result of `build` on each runtime that serves `mapping` (every runtime, if none is named), by the runtime's name. `build` is given the
   * runtime, to make the query for it and take its rows out: `session.each(runtime => trade.findAll([...]).using(runtime).toRows())`.
   */
  async each<T>(build: (runtime: MappingRuntime) => Promise<T> | T, mapping?: string): Promise<Record<string, T>> {
    const serving = [...this.runtimes.values()].filter(r => mapping === undefined || r.serves(mapping));
    const rows = await Promise.all(serving.map(runtime => build(runtime)));
    return Object.fromEntries(serving.map((runtime, i) => [runtime.name, rows[i]]));
  }
}

/**
 * The runner a query of `mapping` that reads `stores` runs on: the connection of its data store, in the runtime it was given with `using`, or else the
 * one runtime of the current session that serves its mapping.
 */
export function runnerFor(mapping: string | undefined, stores: string[], using?: MappingRuntime): Promise<QueryRunner> {
  let runtime = using;
  if (runtime === undefined) {
    const session = currentSession();
    if (session === undefined) return Promise.reject(new NoRuntimeError(NO_SESSION));
    try {
      runtime = session.runtimeFor(mapping);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  } else if (!runtime.serves(mapping)) {
    return Promise.reject(new NoRuntimeError(`The runtime '${runtime.name}' serves the mapping '${runtime.mapping}', not '${mapping}'`));
  }
  return runtime.runnerFor(stores[0]);
}

/** The runtime a `using` names: a runtime as it is, or the one of that name in the current session. */
export function runtimeNamed(using: MappingRuntime | string): MappingRuntime {
  if (typeof using !== 'string') return using;
  const session = currentSession();
  if (session === undefined) throw new NoRuntimeError(NO_SESSION);
  return session.runtime(using);
}
