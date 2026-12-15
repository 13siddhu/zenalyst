import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  tokenizeParty,
  buildNormalizedKey,
  extractBankPartySegment,
  resolvePartyId,
} from '../src/ingest/partyMatcher.js';

describe('tokenizeParty & buildNormalizedKey', () => {
  it('normalizes and sorts tokens while stripping stop words', () => {
    assert.deepEqual(tokenizeParty('Sri Balaji Cements Pvt Ltd'), ['balaji', 'cements']);
    assert.deepEqual(tokenizeParty('Balaji Cements (Sri)'), ['balaji', 'cements']);
    assert.equal(buildNormalizedKey('Sri Balaji Cements Pvt Ltd'), 'balajicements');
  });
});

describe('extractBankPartySegment', () => {
  it('strips bank prefixes and trailing invoice references', () => {
    assert.equal(
      extractBankPartySegment('RTGS CR-12345-Balaji Cements INV-2113'),
      'Balaji Cements'
    );
    assert.equal(
      extractBankPartySegment('NEFT-9988-Kanchi Educational Society INV 2103'),
      'Kanchi Educational Society'
    );
  });
});

describe('resolvePartyId', () => {
  const sapParties = [
    {
      party_id: 'C001',
      canonical_name: 'Kanchi Educational Society',
      normalized_key: 'educationalkanchisociety',
      party_type: 'customer',
    },
    {
      party_id: 'V001',
      canonical_name: 'Ganesh Plumbing Supplies Pvt Ltd',
      normalized_key: 'ganeshplumbingsupplies',
      party_type: 'vendor',
    },
  ];

  it('matches exact normalized_key', () => {
    assert.equal(resolvePartyId('Kanchi Educational Society', 'in', sapParties), 'C001');
  });

  it('matches abbreviated/truncated tokens and respects direction', () => {
    assert.equal(resolvePartyId('kanchi edu soc', 'in', sapParties), 'C001');
    assert.equal(resolvePartyId('kanchi edu soc', 'out', sapParties), null);
    assert.equal(resolvePartyId('ganesh plumbing suppli', 'out', sapParties), 'V001');
    assert.equal(resolvePartyId('ganesh plumbing suppli', 'in', sapParties), null);
  });
});

