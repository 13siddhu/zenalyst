import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { matchWithTds, isDigitTransposition } from '../src/reconcile/tdsHelper.js';

describe('matchWithTds', () => {
  it('matches exact gross amount with 0% TDS', () => {
    const res = matchWithTds(100000, 118000, 118000);
    assert.deepEqual(res, { matched: true, tdsAmount: 0, rate: 0 });
  });

  it('matches with 2% TDS on net amount', () => {
    // net 100000, gross 118000, 2% TDS = 2000 -> cash = 116000
    const res = matchWithTds(100000, 118000, 116000);
    assert.deepEqual(res, { matched: true, tdsAmount: 2000, rate: 0.02 });
  });

  it('uses preferredRate first when provided', () => {
    const res = matchWithTds(100000, 118000, 108000, 0.1);
    assert.deepEqual(res, { matched: true, tdsAmount: 10000, rate: 0.1 });
  });

  it('returns matched: false when no rate matches', () => {
    const res = matchWithTds(100000, 118000, 90000);
    assert.equal(res.matched, false);
  });
});

describe('isDigitTransposition', () => {
  it('detects digit transposition within 5%', () => {
    assert.equal(isDigitTransposition(105686.66, 105668.66), true);
  });

  it('returns false for equal amounts or different digits', () => {
    assert.equal(isDigitTransposition(1000, 1000), false);
    assert.equal(isDigitTransposition(1000, 1200), false);
  });
});

