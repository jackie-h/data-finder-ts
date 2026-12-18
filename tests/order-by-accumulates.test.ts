/** Chained orderBy calls accumulate: the latest call's sorts are primary and earlier ones break their ties. */
import { describe, it, expect } from 'vitest';
import { FinderResult, convertInputsAndSelect } from '../src/datafinder/runner';
import { StringAttribute } from '../src/datafinder/typed-attributes';
import { Column, JoinOperation, JoinKind, JoinTreeNodeOperation, NoOperation, SortDirection, Table } from '../src/model/relational';

const result = () => convertInputsAndSelect(null, null, [], new Table('t', []), new NoOperation());
const orderOf = (r: FinderResult) => (r.query().orderBy as unknown as { column: { column: { name: string } }; direction: SortDirection }[])
  .map(s => [s.column.column.name, s.direction]);

describe('orderBy accumulates', () => {
// the later call primary, three calls, a column sorted again and the order within a call are specced (chained_order_by_*)
  it('treats the same column reached through a join as a different sort', () => {
    const join = JoinOperation.onKeys('Other', new Table('other', []), new Column('fk', 'INT', new Table('t', [])), new Column('id', 'INT', new Table('other', [])), JoinKind.LEFT);
    const joined = new StringAttribute('Other Name', 'name', 'VARCHAR', new Table('other', []), new JoinTreeNodeOperation(join));
    const own = new StringAttribute('Name', 'name', 'VARCHAR', new Table('t', []));
    expect(orderOf(result().orderBy(own.ascending()).orderBy(joined.ascending()))).toHaveLength(2);
  });

  it('means no ordering when never called', () => {
    expect(orderOf(result())).toEqual([]);
  });
});
