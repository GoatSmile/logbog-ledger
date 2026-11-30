import { describe, expect, it } from "vitest";

import { formatMoney, formatMonth } from "./format";

describe("format", () => {
  it("writes months as three-letter abbreviations", () => {
    expect(formatMonth("2026-09-01")).toBe("Sep 2026");
    expect(formatMonth("2026-10")).toBe("Oct 2026");
  });

  it("joins currencies and shows a dash for no cost", () => {
    expect(formatMoney([])).toBe("–");
    expect(formatMoney([{ currency: "EUR", amount: 20 }, { currency: "USD", amount: 1234.5 }])).toBe("EUR 20.00 · USD 1,234.50");
  });
});
