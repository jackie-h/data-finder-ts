import { describe, it, expect } from 'vitest';
import { Column, ComparisonOperation, ComparisonOperator, JoinKind, LogicalOperation, IsNullOperation, Table } from '../src/model/relational';
import { keysJoin } from '../src/datafinder/finder';

/** JoinOperation(name, target, operation, kind): a join is a condition, and the owner of each column in it says which side it is on. */
describe('keysJoin', () => {
  const firms = () => new Table('org.firms', []);
  const persons = () => new Table('org.persons', []);
  const firmId = () => new Column('id', 'INT', firms(), true);
  const personFirm = () => new Column('firm_id', 'INT', persons());
  describe('keysJoin', () => {
    it('ANDs a condition with the keys', () => {
      const condition = new IsNullOperation(new Column('flag', 'INT', firms()));
      const join = keysJoin('Firm', firms(), personFirm(), firmId(), JoinKind.LEFT, condition);
      expect(join.operation).toBeInstanceOf(LogicalOperation);
      expect(join.columns().map(c => c.name)).toEqual(['firm_id', 'id', 'flag']);
    });

    it('a join of a table to itself takes a function of its two sides, and the reverse trades them', () => {
      const employees = new Table('hr.employees', []);
      const source = new Column('manager_id', 'INT', employees);
      const target = new Column('id', 'INT', employees, true);
      const active = (plain: { column(n: string, t: string): Column }, joined: { column(n: string, t: string): Column }) =>
        new ComparisonOperation(plain.column('active', 'INT'), ComparisonOperator.EQUAL, joined.column('level', 'INT'));
      const forward = keysJoin('Manager', employees, source, target, JoinKind.LEFT, active);
      const [plainCol, joinedCol] = (forward.operation as LogicalOperation).right instanceof ComparisonOperation
        ? [((forward.operation as LogicalOperation).right as ComparisonOperation).left as Column, ((forward.operation as LogicalOperation).right as ComparisonOperation).right as Column]
        : [];
      expect(forward.isTarget(plainCol!)).toBe(false);
      expect(forward.isTarget(joinedCol!)).toBe(true);
      const reverse = keysJoin('Reports', employees, source, target, JoinKind.LEFT, active, true);
      const comparison = (reverse.operation as LogicalOperation).right as ComparisonOperation;
      expect(reverse.isTarget(comparison.left as Column)).toBe(true); // the sides traded places
    });

    it('a function of two sides is refused for a join to another table, and a plain condition for a self join', () => {
      expect(() => keysJoin('Firm', firms(), personFirm(), firmId(), JoinKind.LEFT, () => new IsNullOperation(firmId()))).toThrow('another table');
      const employees = new Table('hr.employees', []);
      expect(() => keysJoin('Manager', employees, new Column('manager_id', 'INT', employees), new Column('id', 'INT', employees), JoinKind.LEFT,
        new IsNullOperation(new Column('x', 'INT', employees)))).toThrow('which side');
    });
  });
});
