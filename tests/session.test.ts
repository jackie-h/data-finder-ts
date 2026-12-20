// The session and its runtimes (src/datafinder/session.ts): which runner a query runs on, and when a runtime connects and closes. None of it is a finder
// query that returns rows, so no spec holds it.
import { afterEach, describe, expect, it } from 'vitest';
import { Column, Database, NoOperation, Schema, Table } from '@model/relational';
import { convertInputsAndSelect, registerRunner, clearRunner, type QueryRunner } from '@datafinder/runner';
import { AmbiguousRuntimeError, MappingRuntime, NoRuntimeError, Session, currentSession } from '@datafinder/session';
import { StringAttribute } from '@datafinder/typed-attributes';

function fake(rows: unknown[][], log: string[] = [], name = 'r'): QueryRunner {
  return {
    select: () => { log.push(name); return Promise.resolve(rows); },
    close: () => { log.push(`close ${name}`); },
  };
}

/** A query of a table in a schema of the data store `store`, of the finder generated from `mapping`. */
function query(mapping: string | undefined, store: string = 'db', name: string = 't') {
  const table = new Table(name, [new Column(name + '_id', 'string', undefined)], new Schema('s', new Database(store)));
  return convertInputsAndSelect(null, null, [new StringAttribute(name.toUpperCase() + ' Id', name + '_id', 'string', table)], table, new NoOperation(), mapping);
}

afterEach(async () => { await currentSession()?.close(); });

describe('a query runs on the runtime of its mapping', () => {
  it('the only runtime that serves it', async () => {
    new Session(new MappingRuntime('qa', 'M', fake([[1]])));
    expect(await query('M').toRows()).toEqual([[1]]);
  });

  it('a runtime made with no mapping serves any, as registerRunner does', async () => {
    registerRunner(fake([[2]]));
    expect(await query('Anything').toRows()).toEqual([[2]]);
    clearRunner();
    await expect(query('M').toRows()).rejects.toThrow(NoRuntimeError);
  });

  it('with no session there is no runner', async () => {
    await expect(query('M').toRows()).rejects.toThrow(/no session/);
  });

  it('a mapping no runtime serves is refused', async () => {
    new Session(new MappingRuntime('qa', 'Other', fake([])));
    await expect(query('M').toRows()).rejects.toThrow(/No runtime in this session serves the mapping 'M'/);
  });

  it('several runtimes need one chosen with using, by name or as given', async () => {
    const qa = new MappingRuntime('qa', 'M', fake([['qa']]));
    const uat = new MappingRuntime('uat', 'M', fake([['uat']]));
    new Session(qa, uat);
    await expect(query('M').toRows()).rejects.toThrow(AmbiguousRuntimeError);
    expect(await query('M').using('uat').toRows()).toEqual([['uat']]);
    expect(await query('M').using(qa).toRows()).toEqual([['qa']]);
    expect(() => query('M').using('nope')).toThrow(/No runtime of the name nope/);
  });

  it('using leaves the result it was called on as it was', async () => {
    new Session(new MappingRuntime('qa', 'M', fake([['qa']])), new MappingRuntime('uat', 'M', fake([['uat']])));
    const rows = query('M');
    rows.using('qa');
    await expect(rows.toRows()).rejects.toThrow(AmbiguousRuntimeError);
  });

  it('a step after using keeps the runtime', async () => {
    new Session(new MappingRuntime('qa', 'M', fake([['qa']])), new MappingRuntime('uat', 'M', fake([['uat']])));
    expect(await query('M').using('uat').limit(1).toRows()).toEqual([['uat']]);
  });

  it('a runtime given with using must serve the mapping', async () => {
    const other = new MappingRuntime('o', 'Other', fake([]));
    new Session(other);
    await expect(query('M').using(other).toRows()).rejects.toThrow(/serves the mapping 'Other', not 'M'/);
  });

  it('two queries at once run on their own runtimes, which a global runner could not do', async () => {
    new Session(new MappingRuntime('qa', 'M', fake([['qa']])), new MappingRuntime('uat', 'M', fake([['uat']])));
    const [a, b] = await Promise.all([query('M').using('qa').toRows(), query('M').using('uat').toRows()]);
    expect([a, b]).toEqual([[['qa']], [['uat']]]);
  });
});

describe('each runs a query on every runtime', () => {
  it('by the name of the runtime', async () => {
    const session = new Session(new MappingRuntime('qa', 'M', fake([['qa']])), new MappingRuntime('uat', 'M', fake([['uat']])), new MappingRuntime('x', 'Other', fake([])));
    expect(await session.each(runtime => query('M').using(runtime).toRows(), 'M')).toEqual({ qa: [['qa']], uat: [['uat']] });
  });
});

describe('data stores', () => {
  it('a query reads the connection of its store', async () => {
    const log: string[] = [];
    new Session(new MappingRuntime('qa', 'M', { db: fake([[1]], log, 'db'), other: fake([[2]], log, 'other') }));
    await query('M', 'db').toRows();
    expect(log).toEqual(['db']);
  });

  it('a runtime that does not have a connection for each store of a mapping is refused', () => {
    const stores = { MAPPING: 'M', DATA_STORES: { a: new Database('a'), b: new Database('b') } };
    expect(() => new MappingRuntime('qa', stores, fake([]))).toThrow(/needs a connection for each/);
    expect(() => new MappingRuntime('qa', stores, { a: fake([]) })).toThrow(/has the data stores \[a, b\]/);
    expect(() => new MappingRuntime('qa', stores, { a: fake([]), b: fake([]), c: fake([]) })).toThrow(/connections for \[a, b, c\]/);
    expect(new MappingRuntime('qa', stores, { a: fake([]), b: fake([]) }).mapping).toBe('M');
  });

  it('a store with no connection is refused when a query runs', async () => {
    new Session(new MappingRuntime('qa', 'M', { other: fake([]), more: fake([]) }));
    await expect(query('M', 'db').toRows()).rejects.toThrow(/no connection for the data store 'db'/);
  });

  it('a query that reads more than one data store is refused', async () => {
    new Session(new MappingRuntime('qa', 'M', fake([])));
    const rows = query('M', 'one', 'a').join(query('M', 'two', 'b'), (a, b) => a.a_id.eq(b.b_id), 'inner');
    await expect(rows.toRows()).rejects.toThrow('A query that reads tables of more than one data store (one, two) is not supported yet');
  });
});

describe('connecting and closing', () => {
  it('a runtime connects when a query first runs, once, and closes what it made', async () => {
    const log: string[] = [];
    let made = 0;
    const runtime = new MappingRuntime('qa', 'M', () => { made++; return fake([[1]], log); });
    new Session(runtime);
    expect(made).toBe(0);
    await query('M').toRows();
    await query('M').toRows();
    expect(made).toBe(1);
    await runtime.close();
    expect(log).toEqual(['r', 'r', 'close r']);
    await runtime.close();
    expect(log).toHaveLength(3);
  });

  it('a runner it was given is the caller\'s, and is not closed', async () => {
    const log: string[] = [];
    const session = new Session(new MappingRuntime('qa', 'M', fake([[1]], log)));
    await query('M').toRows();
    await session.close();
    expect(log).toEqual(['r']);
  });

  it('a connection that failed is tried again', async () => {
    let attempts = 0;
    new Session(new MappingRuntime('qa', 'M', () => {
      if (++attempts === 1) throw new Error('down');
      return fake([[1]]);
    }));
    await expect(query('M').toRows()).rejects.toThrow('down');
    expect(await query('M').toRows()).toEqual([[1]]);
  });

  it('a new session closes the one it replaces', async () => {
    const log: string[] = [];
    const first = new Session(new MappingRuntime('a', 'M', () => fake([[1]], log, 'first')));
    await query('M').toRows();
    new Session(new MappingRuntime('b', 'M', fake([[2]])));
    await Promise.resolve();
    await Promise.resolve();
    expect(first.closed).toBe(true);
    expect(log).toContain('close first');
    expect(await query('M').toRows()).toEqual([[2]]);
  });

  it('a detached session replaces none', async () => {
    new Session(new MappingRuntime('a', 'M', fake([[1]])));
    const other = Session.detached(new MappingRuntime('b', 'M', fake([[2]])));
    expect(currentSession()).not.toBe(other);
    expect(await query('M').toRows()).toEqual([[1]]);
    expect(await query('M').using(other.runtime('b')).toRows()).toEqual([[2]]);
  });

  it('a closed session and a closed runtime run no query', async () => {
    const runtime = new MappingRuntime('a', 'M', fake([[1]]));
    const session = new Session(runtime);
    await session.close();
    await expect(query('M').using(runtime).toRows()).rejects.toThrow(/closed/);
    await expect(query('M').toRows()).rejects.toThrow(NoRuntimeError);
  });

  it('await using closes a session at the end of its block', async () => {
    const log: string[] = [];
    {
      await using session = new Session(new MappingRuntime('a', 'M', () => fake([[1]], log)));
      await query('M').toRows();
      expect(session.closed).toBe(false);
    }
    expect(log).toEqual(['r', 'close r']);
  });

  it('two runtimes of one name are refused', () => {
    expect(() => new Session(new MappingRuntime('a', 'M', fake([])), new MappingRuntime('a', 'M', fake([])))).toThrow(/same name: a/);
  });
});
