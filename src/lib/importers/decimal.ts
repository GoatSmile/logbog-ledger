/**
 * Exact money arithmetic for imports. Vendors send decimal strings (Anthropic:
 * cents with six decimals) or JSON numbers (OpenAI: currency units); summing
 * them as floats drifts. Amounts are carried as BigInt in units of 1e-8.
 */
const SCALE = 8;
const FACTOR = 10n ** BigInt(SCALE);

export type Fixed = bigint;

/** "123.45", "-0.5", 12.3, 1e-7 → Fixed. Rejects anything else. */
export function toFixed(value: string | number): Fixed {
  const s = typeof value === "number" ? value.toFixed(SCALE + 2) : value.trim();
  const m = s.match(/^(-?)(\d+)(?:\.(\d+))?$/);
  if (!m) throw new Error(`not a decimal amount: ${JSON.stringify(value)}`);
  const [, sign, int, frac = ""] = m;
  const digits = (frac + "0".repeat(SCALE + 1)).slice(0, SCALE + 1);
  // Round half away from zero on the ninth decimal.
  let units = BigInt(int) * FACTOR + BigInt(digits.slice(0, SCALE));
  if (Number(digits[SCALE]) >= 5) units += 1n;
  return sign ? -units : units;
}

/** Divide by 100, e.g. Anthropic's cents to dollars. Exact for up to 6 decimals of cents. */
export function centsToUnits(cents: Fixed): Fixed {
  return cents / 100n;
}

export function multiply(a: Fixed, count: number): Fixed {
  return a * BigInt(count);
}

/** Fixed → "1234.5678" (four decimals, the cost_lines precision, rounded half away from zero). */
export function format4(v: Fixed): string {
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const step = 10n ** BigInt(SCALE - 4);
  const rounded = (abs + step / 2n) / step;
  const s = rounded.toString().padStart(5, "0");
  return `${neg && rounded !== 0n ? "-" : ""}${s.slice(0, -4)}.${s.slice(-4)}`;
}
