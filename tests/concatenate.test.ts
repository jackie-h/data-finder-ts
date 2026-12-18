/** concatenate: UNION and UNION ALL of two results, as a result that can be ordered, limited and concatenated again. */
import { describe, it, expect } from 'vitest';
import { CompanyFinder } from './generated_examples/companies/CompanyFinder';
import { IntegerAttribute, StringAttribute } from '../src/datafinder';

const f = new CompanyFinder();

describe('the columns', () => {
  it('are named as alias() names them, or by the display name in snake_case', () => {
    expect(f.findAll([f.name().alias('theName'), f.category()]).columnNames()).toEqual(['theName', 'category']);
  });

  it('come with the type of what they hold', () => {
    const rows = f.findAll([f.id(), f.name()]);
    expect(rows.column('id')).toBeInstanceOf(IntegerAttribute);
    expect(rows.column('name')).toBeInstanceOf(StringAttribute);
  });

});
