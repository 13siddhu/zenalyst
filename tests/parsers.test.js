import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseFlexibleDate,
  parseIndianAmount,
  normalizePartyKey,
  normalizeReference,
  extractReferencesFromText,
} from '../src/ingest/parsers.js';

describe('parseFlexibleDate', () => {
  it('parses DD.MM.YYYY format', () => {
    assert.deepEqual(parseFlexibleDate('21.05.2026'), {
      isoDate: '2026-05-21',
      fiscalMonth: '2026-05',
    });
  });

  it('parses D-MMM-YY format', () => {
    assert.deepEqual(parseFlexibleDate('4-Jul-26'), {
      isoDate: '2026-07-04',
      fiscalMonth: '2026-07',
    });
  });

  it('parses DD/MM/YYYY format', () => {
    assert.deepEqual(parseFlexibleDate('04/07/2026'), {
      isoDate: '2026-07-04',
      fiscalMonth: '2026-07',
    });
  });

  it('returns null for empty or null input', () => {
    assert.equal(parseFlexibleDate(''), null);
    assert.equal(parseFlexibleDate(null), null);
  });
});

describe('parseIndianAmount', () => {
  it('parses Indian comma-formatted numbers', () => {
    assert.equal(parseIndianAmount('16,11,944.26'), 1611944.26);
    assert.equal(parseIndianAmount(' 1,00,000 '), 100000);
  });

  it('returns 0 for empty or null input', () => {
    assert.equal(parseIndianAmount(''), 0);
    assert.equal(parseIndianAmount(null), 0);
  });
});

describe('normalizePartyKey', () => {
  it('strips corporate suffixes, honorifics, punctuation, and spaces', () => {
    assert.equal(normalizePartyKey('M/s. Acme (Sri) Pvt. Ltd.'), 'acme');
    assert.equal(normalizePartyKey('Sri Balaji Traders LLP'), 'balajitraders');
    assert.equal(normalizePartyKey('Global Tech Private Limited'), 'globaltech');
  });
});

describe('normalizeReference & extractReferencesFromText', () => {
  it('normalizes invoice references', () => {
    assert.equal(normalizeReference('INV-2113'), 'INV2113');
    assert.equal(normalizeReference('Inv 2113'), 'INV2113');
    assert.equal(normalizeReference('SBC/897/26-27'), 'SBC8972627');
  });

  it('extracts candidate references from narrations and descriptions', () => {
    const refs = extractReferencesFromText(
      'NEFT payment against Inv 2113 and SBC/897/26-27 (ref INV-2113)'
    );
    assert.deepEqual(refs, ['INV2113', 'SBC8972627']);
  });
});

