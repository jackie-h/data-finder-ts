/** A result can be ordered by an aggregate or another expression. Mirrors TestSortByAnAggregate and the Python specs. */
import { describe, it, expect } from 'vitest';
import { StringAttribute } from '../src/datafinder/typed-attributes';
import { SortDirection, Table } from '../src/model/relational';

const key = new StringAttribute('Category', 'category', 'VARCHAR', new Table('t', []));


// sorting by an aggregate again, by the same one and by a column again are specced (chained_order_by_*)

describe('sorting by an alias', () => {
  it('takes a direction and where the missing values go', () => {
    const named = key.alias('K');
    expect(named.descending().direction).toBe(SortDirection.DESC);
    expect(named.ascending().direction).toBe(SortDirection.ASC);
    expect(named.descending({ nulls: 'first' }).nullsFirst).toBe(true);
    expect(named.ascending({ nulls: 'last' }).nullsFirst).toBe(false);
  });
});
