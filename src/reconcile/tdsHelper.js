export const STANDARD_TDS_RATES = [0, 0.001, 0.01, 0.02, 0.05, 0.1];

/**
 * Checks if cashAmount matches grossAmount minus TDS on netAmount,
 * trying preferredRate first (if provided) and then STANDARD_TDS_RATES.
 *
 * @param {number} netAmount
 * @param {number} grossAmount
 * @param {number} cashAmount
 * @param {number | null} [preferredRate=null]
 * @returns {{ matched: boolean, tdsAmount: number, rate: number }}
 */
export function matchWithTds(netAmount, grossAmount, cashAmount, preferredRate = null) {
  const ratesToTry =
    preferredRate != null
      ? [preferredRate, ...STANDARD_TDS_RATES.filter((r) => r !== preferredRate)]
      : STANDARD_TDS_RATES;

  for (const rate of ratesToTry) {
    const tds = Math.round(netAmount * rate);
    const expectedCash = grossAmount - tds;
    if (Math.abs(cashAmount - expectedCash) <= 2.0) {
      return { matched: true, tdsAmount: tds, rate };
    }
  }

  return { matched: false, tdsAmount: 0, rate: 0 };
}

/**
 * Checks if two amounts differ, are within 5% of each other, and have
 * identical sorted digit characters (e.g. 105686.66 vs 105668.66).
 *
 * @param {number} amtA
 * @param {number} amtB
 * @returns {boolean}
 */
export function isDigitTransposition(amtA, amtB) {
  if (amtA === amtB) return false;
  const maxAmt = Math.max(Math.abs(amtA), Math.abs(amtB));
  if (maxAmt === 0) return false;
  if (Math.abs(amtA - amtB) / maxAmt > 0.05) return false;

  const digitsA = amtA.toFixed(2).replace(/\D/g, '').split('').sort().join('');
  const digitsB = amtB.toFixed(2).replace(/\D/g, '').split('').sort().join('');
  return digitsA === digitsB;
}

