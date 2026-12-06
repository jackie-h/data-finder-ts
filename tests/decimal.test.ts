/**
 * What a spec cannot say about a decimal: the error thrown for what is not digits. The constants it writes (`CAST('0.10' AS DECIMAL(2, 2))`,
 * its precision and scale) are in the full SQL of the decimal specs (`a_navigation_is_filtered_by_a_decimal`, ...).
 */
import { describe, expect, it } from 'vitest';
import { Decimal } from '../src/model/relational';

describe('a decimal', () => {
  it('refuses what is not digits', () => {
    for (const bad of ['', 'abc', '1e3', '1.2.3', 'NaN', '0x10']) expect(() => new Decimal(bad), bad).toThrow('A decimal is written as digits');
  });
});
