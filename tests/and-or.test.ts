/** or on the operations that are not conditions of a column. Where the parentheses go in a chain of and and or is in the specs (finance trade_or). */
import { describe, it, expect } from 'vitest';
import { IntegerAttribute } from '../src/datafinder/typed-attributes';
import { Column, ExistsOperation, JoinOperation, JoinKind, JoinTreeNodeOperation, NoOperation, NotExistsOperation, Table } from '../src/model/relational';

const price = new IntegerAttribute('Price', 'price', 'INT', new Table('trades', []));

describe('or', () => {
  it('NoOperation or anything matches every row', () => {
    expect(new NoOperation().or(price.eq(1))).toBeInstanceOf(NoOperation);
  });

  it('exists and notExists combine with or', () => {
    const node = new JoinTreeNodeOperation(JoinOperation.onKeys('Child', new Table('child', []), new Column('id', 'INT', new Table('trades', [])), new Column('fk', 'INT', new Table('child', [])), JoinKind.LEFT));
    expect(new ExistsOperation(node).or(price.eq(1)).operator).toBe('OR');
    expect(new NotExistsOperation(node).or(price.eq(1)).operator).toBe('OR');
  });
});
