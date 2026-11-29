/** concatenate: UNION and UNION ALL of two results, as a result that can be ordered, limited and concatenated again. */
import { describe, it, expect } from 'vitest';
import { CompanyFinder } from './generated_examples/companies/CompanyFinder';
import { IntegerAttribute, StringAttribute } from '../src/datafinder';

const f = new CompanyFinder();
const low = () => f.findAll([f.category()], f.id().lt(3));
const high = () => f.findAll([f.category()], f.id().gt(2));

describe('the SQL', () => {
  it('is a union of the two queries, read as a table', () => {
    const rows = low().concatenate(high());
    const sql = rows.orderBy(rows.column('category').ascending()).toSql('duckdb');
    expect(sql).toMatch(/^SELECT t0\.category AS "category" FROM \(SELECT t1\.category AS "category" FROM main\.companies AS t1 WHERE .* UNION SELECT t2\.category/);
    expect(sql).toMatch(/\) AS t0 ORDER BY t0\.category ASC/);
  });

  it('is UNION ALL with all', () => {
    expect(low().concatenate(high(), { all: true }).toSql('duckdb')).toContain(' UNION ALL SELECT');
  });

  it('keeps one flat chain of unions for more than two results', () => {
    const one = f.findAll([f.id().alias('theKey')], f.id().eq(1));
    const two = f.findAll([f.id().alias('theKey')], f.id().eq(2));
    const three = f.findAll([f.id().alias('theKey')], f.id().eq(3));
    const sql = one.concatenate(two, { all: true }).concatenate(three, { all: true }).toSql('duckdb');
    expect(sql.match(/ UNION ALL SELECT/g)).toHaveLength(2);
    expect(sql).not.toMatch(/FROM \(SELECT .* FROM \(SELECT/);
  });

  it('puts a side with its own order and limit in brackets', () => {
    const top = f.findAll([f.id()]).orderBy(f.id().descending()).limit(2);
    const rows = top.concatenate(f.findAll([f.id()], f.id().eq(1)), { all: true });
    expect(rows.toSql('duckdb')).toContain('(SELECT');
  });
});

describe('the columns', () => {
  it('are named as alias() names them, or by the display name in snake_case', () => {
    expect(f.findAll([f.name().alias('theName'), f.category()]).columnNames()).toEqual(['theName', 'category']);
  });

  it('come with the type of what they hold', () => {
    const rows = f.findAll([f.id(), f.name()]);
    expect(rows.column('id')).toBeInstanceOf(IntegerAttribute);
    expect(rows.column('name')).toBeInstanceOf(StringAttribute);
    expect(() => rows.column('nope')).toThrow("No column 'nope'");
  });

  it('must be the same in both results', () => {
    expect(() => f.findAll([f.id()]).concatenate(f.findAll([f.name()]))).toThrow('same columns');
    expect(() => f.findAll([f.id(), f.id()]).column('id')).toThrow('named once');
  });
});
