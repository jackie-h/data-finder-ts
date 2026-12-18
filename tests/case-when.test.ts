/** when / then / otherwise. The SQL of a conditional (two values, no otherwise, several cases, columns as values, a combined condition, a quote in a value) is specced in the `if_*` specs. */
import { describe, it, expect } from 'vitest';
import { when } from '../src/datafinder';
import { IntegerAttribute } from '../src/datafinder/typed-attributes';
import { CaseOperation, Table } from '../src/model/relational';

const a = new IntegerAttribute('A', 'a', 'INT', new Table('t', []));

describe('when / then / otherwise', () => {
  it('is a CaseOperation', () => {
    expect(when(a.gt(1)).then(1).otherwise(0)).toBeInstanceOf(CaseOperation);
  });
});
