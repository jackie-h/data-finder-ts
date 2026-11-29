/**
 * With no groupBy, a query that selects aggregates is grouped by its other columns; an aggregate read through a
 * to-many association is also computed for each row of the root table. Mirrors TestImplicitGroupBy and the specs.
 */
import { describe, it, expect } from 'vitest';
import './generated_examples/finance/AccountFinder';
import './generated_examples/finance/BranchFinder';
import './generated_examples/finance/ContractualPositionFinder';
import './generated_examples/finance/InstrumentFinder';
import { constant } from '../src/datafinder';
import { toSql } from '../src/datafinder/sql-generator';
import { DoubleAttribute, IntegerAttribute, StringAttribute } from '../src/datafinder/typed-attributes';
import { Column, CountAllOperation, JoinOperation, JoinKind, JoinTreeNodeOperation, NoOperation, Table } from '../src/model/relational';

function firmAndEmployeeAges(many = true, rootKey = true) {
  const root = new Table('firm', [new Column('ID', 'INT', new Table('firm', []), rootKey), new Column('LEGALNAME', 'VARCHAR', new Table('firm', []))]);
  const join = JoinOperation.onKeys('Employees', new Table('person', []), new Column('ID', 'INT', new Table('firm', [])), new Column('FIRMID', 'INT', new Table('person', [])), JoinKind.LEFT);
  const node = new JoinTreeNodeOperation(join, undefined, many);
  return {
    root,
    name: new StringAttribute('Legal Name', 'LEGALNAME', 'VARCHAR', new Table('firm', [])),
    age: new IntegerAttribute('Employees Age', 'AGE', 'INT', new Table('person', []), node),
    price: new DoubleAttribute('Price', 'PRICE', 'DOUBLE', new Table('firm', [])),
  };
}

describe('the SQL', () => {
  it('an aggregate with a plain column groups by the plain column', () => {
    const { root, name, price } = firmAndEmployeeAges();
    expect(toSql(null, null, [name, price.sum()], root, new NoOperation()).endsWith('GROUP BY t0.LEGALNAME')).toBe(true);
  });

  it('only aggregates over the root are not grouped', () => {
    const { root, price } = firmAndEmployeeAges();
    expect(toSql(null, null, [price.sum(), price.average()], root, new NoOperation())).not.toContain('GROUP BY');
  });

  it('COUNT(*) with a plain column groups by the plain column', () => {
    const { root, name } = firmAndEmployeeAges();
    expect(toSql(null, null, [name, new CountAllOperation('firm')], root, new NoOperation()).endsWith('GROUP BY t0.LEGALNAME')).toBe(true);
  });

  it('an explicit groupBy is used as given', () => {
    const { root, name, age } = firmAndEmployeeAges();
    const sql = toSql(null, null, [name, age.average()], root, new NoOperation(), [], [name]);
    expect(sql.endsWith('GROUP BY t0.LEGALNAME')).toBe(true);
    expect(sql).not.toContain('GROUP BY t0.ID');
  });

  it('an aggregate over a to-many association groups by the root key and the plain columns', () => {
    const { root, name, age } = firmAndEmployeeAges();
    expect(toSql(null, null, [name, age.average()], root, new NoOperation()).endsWith('GROUP BY t0.ID, t0.LEGALNAME')).toBe(true);
  });

  it('an aggregate alone over a to-many association groups by the root key', () => {
    const { root, age } = firmAndEmployeeAges();
    expect(toSql(null, null, [age.average()], root, new NoOperation()).endsWith('GROUP BY t0.ID')).toBe(true);
  });

  it('an aggregate over a to-one association is not grouped by the root key', () => {
    const { root, name, age } = firmAndEmployeeAges(false);
    expect(toSql(null, null, [name, age.average()], root, new NoOperation()).endsWith('GROUP BY t0.LEGALNAME')).toBe(true);
  });

  it('an aggregate alone over a to-one association is not grouped', () => {
    const { root, age } = firmAndEmployeeAges(false);
    expect(toSql(null, null, [age.average()], root, new NoOperation())).not.toContain('GROUP BY');
  });

  it('without a known root key only the plain columns are grouped', () => {
    const { root, name, age } = firmAndEmployeeAges(true, false);
    expect(toSql(null, null, [name, age.average()], root, new NoOperation()).endsWith('GROUP BY t0.LEGALNAME')).toBe(true);
  });

  it('a plain column that is the root key is grouped once', () => {
    const { root, age } = firmAndEmployeeAges();
    const key = new IntegerAttribute('Id', 'ID', 'INT', new Table('firm', []));
    expect(toSql(null, null, [key, age.average()], root, new NoOperation()).endsWith('GROUP BY t0.ID')).toBe(true);
  });

  it('a scalar function of a column is grouped by its expression', () => {
    const { root, name, age } = firmAndEmployeeAges(false);
    expect(toSql(null, null, [name.toUpperCase(), age.average()], root, new NoOperation()).endsWith('GROUP BY UPPER(t0.LEGALNAME)')).toBe(true);
  });

  it('a constant is not grouped (a bare number in GROUP BY would be a column position)', () => {
    const { root, name, price } = firmAndEmployeeAges();
    const sql = toSql(null, null, [name, constant(7).alias('Seven'), price.sum()], root, new NoOperation());
    expect(sql.endsWith('GROUP BY t0.LEGALNAME')).toBe(true);
  });

  it('window functions are not grouped', () => {
    const { root, name, price } = firmAndEmployeeAges();
    expect(toSql(null, null, [name, price.rank(), price.sum()], root, new NoOperation()).endsWith('GROUP BY t0.LEGALNAME')).toBe(true);
  });
});
