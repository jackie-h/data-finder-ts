/**
 * What a spec cannot say about `double`: the error thrown for a number that is not finite. What it writes (`> 250` against `> 250.0`) is in
 * the full SQL of the specs that use `double(...)`.
 */
import { describe, expect, it } from 'vitest';
import { double } from '../src/datafinder';

describe('double', () => {
  it('is a finite number', () => {
    expect(() => double(Number.NaN)).toThrow('finite');
    expect(() => double(Infinity)).toThrow('finite');
  });
});
