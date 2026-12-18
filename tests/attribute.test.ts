import { describe, it, expect } from 'vitest';
import { toSql } from '../src/datafinder/sql-generator';
import { IntegerAttribute, StringAttribute } from '../src/datafinder/typed-attributes';
import { Alias, Aliasable, Column, CountAllOperation, NoOperation, RelationalOperationElement, Table, SortDirection } from '../src/model/relational';
import type { Attribute } from '../src/datafinder/attribute';

/** alias() names a column in the result. Mirrors TestAlias in the Python project. */
describe('alias', () => {
  const select = (...columns: (Attribute | RelationalOperationElement)[]) =>
    toSql(null, null, columns, new Table('t', [new Column('a', 'INT', new Table('t', []))]), new NoOperation());
  const id = new IntegerAttribute('Id', 'id', 'INT', new Table('t', []));
  const name = new StringAttribute('Name', 'name', 'VARCHAR', new Table('t', []));
  describe('alias in SQL', () => {

    it('an alias does not change the aliased column', () => {
      id.alias('Key');
      expect(select(id)).toBe('SELECT "t0"."id" AS "Id" FROM "t" AS "t0"');
    });

    it('an alias is an Alias wrapping the column', () => {
      const alias = id.alias('Key');
      expect(alias).toBeInstanceOf(Alias);
      expect(alias.name).toBe('Key');
    });

    it('everything a column can be implements Aliasable', () => {
      const columns: Aliasable[] = [id, id.sum(), name.toUpperCase(), new CountAllOperation('t'), id.alias('A')];
      expect(columns.map(c => c.alias('X')).every(a => a instanceof Alias)).toBe(true);
    });

    it('a sort cannot be aliased', () => {
      expect('alias' in id.ascending()).toBe(false);
    });
  });
});

/** A result can be ordered by an aggregate or another expression. Mirrors TestSortByAnAggregate and the Python specs. */
describe('sort by an alias', () => {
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
});
