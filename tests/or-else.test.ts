/** orElse selects the value, or the default when it is NULL. Mirrors TestCoalesce (coalesce in Python) and the orgchart specs. */
import { describe, it, expect } from 'vitest';
import { StringAttribute } from '../src/datafinder/typed-attributes';
import { Table } from '../src/model/relational';

describe('the SQL', () => {
  it('a default is a string, number or boolean', () => {
    expect(() => new StringAttribute('Name', 'name', 'VARCHAR', new Table('t', [])).orElse(new Date() as never)).toThrow(TypeError);
  });
});
