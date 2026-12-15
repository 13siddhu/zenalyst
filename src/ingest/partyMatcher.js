export const STOP_WORDS = new Set([
  'pvt',
  'private',
  'ltd',
  'limited',
  'llp',
  'inc',
  'co',
  'company',
  'ms',
  'sri',
  'shri',
  'smt',
  'the',
  'and',
  'of',
  'for',
]);

/**
 * Tokenizes a party name by lowercasing, stripping "m/s" and punctuation,
 * splitting on whitespace, removing stop-words, and sorting alphabetically.
 *
 * @param {string | null | undefined} rawName
 * @returns {string[]}
 */
export function tokenizeParty(rawName) {
  if (rawName == null) return [];
  const cleaned = String(rawName)
    .toLowerCase()
    .replace(/\bm\/s\b\.?/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .trim();

  if (!cleaned) return [];

  const tokens = cleaned
    .split(/\s+/)
    .filter((t) => t.length > 0 && !STOP_WORDS.has(t));

  return tokens.sort();
}

/**
 * Builds a deterministic normalized key by joining sorted tokens with ''.
 *
 * @param {string | null | undefined} rawName
 * @returns {string}
 */
export function buildNormalizedKey(rawName) {
  return tokenizeParty(rawName).join('');
}

/**
 * Strips common bank transaction prefixes and trailing invoice/bill references
 * to isolate the counterparty name from a bank description.
 *
 * @param {string | null | undefined} description
 * @returns {string}
 */
export function extractBankPartySegment(description) {
  if (description == null) return '';
  let s = String(description).trim();
  if (!s) return '';

  // Strip leading bank mode prefixes like "RTGS CR-...-", "RTGS DR-...-", "NEFT-...-", "IMPS-...-", "CHQ-...-"
  s = s.replace(/^(?:RTGS\s+(?:CR|DR)|NEFT|IMPS|CHQ)[-\s]*[^-]*-/i, '');

  // Strip trailing invoice/bill references (e.g. "INV-2113", "INV 2103", "BILL/102", trailing numbers)
  s = s.replace(/\b(?:INV|BILL|DOC|PO|REF)[/\-\s]*\d+(?:[/\-]\d+)*\b/gi, '');
  s = s.replace(/[-/\s]+\d+\s*$/, '');

  return s.trim();
}

/**
 * Resolves a raw party name or bank description against SAP parties.
 * 1. Exact match on normalized_key
 * 2. Fallback to token-prefix matching filtered by direction
 *    ('in' skips 'vendor', 'out' skips 'customer')
 *
 * @param {string | null | undefined} rawText
 * @param {'in' | 'out' | null | undefined} direction
 * @param {Array<{ party_id: string, canonical_name: string, normalized_key: string, party_type: string }>} sapParties
 * @returns {string | null}
 */
export function resolvePartyId(rawText, direction, sapParties) {
  if (!rawText || !Array.isArray(sapParties) || sapParties.length === 0) {
    return null;
  }

  const key = buildNormalizedKey(rawText);
  if (!key) return null;

  const candidates = sapParties.filter((p) => {
    if (direction === 'in' && p.party_type === 'vendor') return false;
    if (direction === 'out' && p.party_type === 'customer') return false;
    return true;
  });

  // 1. Exact match on normalized_key
  const exact = candidates.find((p) => p.normalized_key === key);
  if (exact) return exact.party_id;

  // 1b. Unsorted concatenated key match (handles "Sai Krupa Earthworks" vs "Saikrupa Earth Works")
  const rawConcat = tokenizeParty(rawText).join('');
  const rawUnsorted = String(rawText)
    .toLowerCase()
    .replace(/\bm\/s\b\.?/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0 && !STOP_WORDS.has(t))
    .join('');

  for (const party of candidates) {
    const partyUnsorted = String(party.canonical_name)
      .toLowerCase()
      .replace(/\bm\/s\b\.?/g, ' ')
      .replace(/[^a-z0-9\s]/g, ' ')
      .trim()
      .split(/\s+/)
      .filter((t) => t.length > 0 && !STOP_WORDS.has(t))
      .join('');
    if (rawUnsorted && partyUnsorted && (rawUnsorted === partyUnsorted || rawConcat === partyUnsorted)) {
      return party.party_id;
    }
  }

  // 2. Token-prefix matching (ignore single-char truncated tokens like 'L')
  const rawTokens = tokenizeParty(rawText).filter((t) => t.length > 1);
  if (rawTokens.length === 0) return null;

  for (const party of candidates) {
    const partyTokens = tokenizeParty(party.canonical_name).filter((t) => t.length > 1);
    if (partyTokens.length === 0) continue;

    let matchedCount = partyTokens.filter((pt) =>
      rawTokens.some((rt) => pt.startsWith(rt) || rt.startsWith(pt))
    ).length;

    // Acronym check (e.g. "rmc" matching "ready mix concrete")
    if (matchedCount < partyTokens.length) {
      const partyInitials = partyTokens.map((pt) => pt[0]).join('');
      for (const rt of rawTokens) {
        if (rt.length >= 3 && partyInitials.includes(rt)) {
          matchedCount += 1;
        }
      }
    }

    if (matchedCount === partyTokens.length || matchedCount >= 2) {
      return party.party_id;
    }
  }

  return null;
}

