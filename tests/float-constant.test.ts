/**
 * What a spec cannot say about `float`: the error thrown for a number that is not finite. What it writes (`> 250` against `> 250.0`) is in
 * the full SQL of the specs that use `float(...)`.
 */
import { describe, expect, it } from 'vitest';
import { float } from '../src/datafinder';

describe('float', () => {
  it('is a finite number', () => {
    expect(() => float(Number.NaN)).toThrow('finite');
    expect(() => float(Infinity)).toThrow('finite');
  });
});
