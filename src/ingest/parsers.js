const MONTHS = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

/**
 * Parses dates in DD.MM.YYYY, D-MMM-YY, or DD/MM/YYYY formats into
 * timezone-safe ISO date ('YYYY-MM-DD') and fiscalMonth ('YYYY-MM').
 *
 * @param {string | null | undefined} rawDate
 * @returns {{ isoDate: string, fiscalMonth: string } | null}
 */
export function parseFlexibleDate(rawDate) {
  if (rawDate == null) return null;
  const trimmed = String(rawDate).trim();
  if (!trimmed) return null;

  let day;
  let month;
  let year;

  // Format 1: DD.MM.YYYY (e.g. 21.05.2026) or DD/MM/YYYY (e.g. 04/07/2026)
  const numericMatch = trimmed.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/);
  if (numericMatch) {
    let p1 = Number(numericMatch[1]);
    let p2 = Number(numericMatch[2]);
    if (p2 > 12 && p1 <= 12) {
      [p1, p2] = [p2, p1];
    }
    day = String(p1).padStart(2, '0');
    month = String(p2).padStart(2, '0');
    year = numericMatch[3];
  } else {
    // Format 2: D-MMM-YY (e.g. 4-Jul-26 or 04-Jul-26)
    const alphaMatch = trimmed.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{2,4})$/);
    if (!alphaMatch) {
      throw new Error(`Unsupported date format: "${rawDate}"`);
    }
    day = alphaMatch[1].padStart(2, '0');
    const monthKey = alphaMatch[2].toLowerCase();
    month = MONTHS[monthKey];
    if (!month) {
      throw new Error(`Unknown month abbreviation in date: "${rawDate}"`);
    }
    const rawYear = alphaMatch[3];
    year = rawYear.length === 2 ? `20${rawYear}` : rawYear;
  }

  const isoDate = `${year}-${month}-${day}`;
  const fiscalMonth = `${year}-${month}`;
  return { isoDate, fiscalMonth };
}

/**
 * Parses Indian-formatted numbers (e.g. "16,11,944.26") into a JS number.
 * Returns 0 for empty, null, or undefined inputs.
 *
 * @param {string | number | null | undefined} rawVal
 * @returns {number}
 */
export function parseIndianAmount(rawVal) {
  if (rawVal == null) return 0;
  if (typeof rawVal === 'number') {
    return Number.isFinite(rawVal) ? rawVal : 0;
  }
  const cleaned = String(rawVal).replace(/[,\s]/g, '').trim();
  if (!cleaned) return 0;
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid amount: "${rawVal}"`);
  }
  return parsed;
}

/**
 * Normalizes a party/company name into a canonical lookup key by:
 * - lowercasing
 * - removing common corporate/honorific prefixes & suffixes
 * - stripping all punctuation and whitespace
 *
 * @param {string | null | undefined} name
 * @returns {string}
 */
export function normalizePartyKey(name) {
  if (name == null) return '';
  let s = String(name).toLowerCase();

  s = s.replace(/\(sri\)/g, ' ');
  s = s.replace(/\bm\/s\b\.?/g, ' ');
  s = s.replace(/\b(private|pvt|limited|ltd|llp|inc|sri)\b\.?/g, ' ');

  return s.replace(/[^a-z0-9]/g, '');
}

/**
 * Normalizes an invoice/document reference by uppercasing and stripping
 * separators ('/', '-', and spaces).
 *
 * @param {string | null | undefined} ref
 * @returns {string}
 */
export function normalizeReference(ref) {
  if (ref == null) return '';
  return String(ref)
    .toUpperCase()
    .replace(/[/\-\s]+/g, '')
    .trim();
}

/**
 * Extracts candidate invoice/document references from free-text Tally narrations
 * or Bank descriptions and returns deduplicated normalized references.
 *
 * @param {string | null | undefined} text
 * @returns {string[]}
 */
export function extractReferencesFromText(text) {
  if (text == null) return [];
  const str = String(text);
  if (!str.trim()) return [];

  const matches = new Set();

  const prefixPattern = /\b(INV|BILL|DOC|PO|REF|VCH|CN|DN)[/\-\s]*(\d+(?:[/\-]\d+)*)((?:\s*,\s*\d+)*)\b/gi;
  for (const m of str.matchAll(prefixPattern)) {
    const prefix = m[1].toUpperCase();
    const firstNum = normalizeReference(`${prefix}${m[2]}`);
    if (firstNum) matches.add(firstNum);
    if (m[3]) {
      for (const extra of m[3].split(',')) {
        const num = extra.trim();
        if (num) matches.add(normalizeReference(`${prefix}${num}`));
      }
    }
  }

  const slashCodePattern = /\b[A-Z]{2,}[/\-]\d+(?:[/\-][A-Z0-9]+)+\b/gi;
  for (const m of str.matchAll(slashCodePattern)) {
    const norm = normalizeReference(m[0]);
    if (norm) matches.add(norm);
  }

  return Array.from(matches);
}
