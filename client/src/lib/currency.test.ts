import { describe, expect, it } from "vitest";
import { formatINR, formatINRCompact, formatINRForExport } from "./currency";

describe("INR currency formatting", () => {
  it("formats lakh-grouped values with the rupee symbol", () => {
    expect(formatINR(150000)).toBe("₹1,50,000");
  });

  it("uses the same INR presentation for exports", () => {
    expect(formatINRForExport("1299.00")).toBe("₹1,299");
  });

  it("renders missing values as zero without producing NaN", () => {
    expect(formatINR(undefined)).toBe("₹0");
  });
});

describe("INR headline totals in lakh and crore", () => {
  it("keeps full Indian grouping for large exact amounts and bad input", () => {
    expect(formatINR(123456789)).toBe("₹12,34,56,789");
    expect(formatINR("not a number")).toBe("₹0");
  });

  it("shows lakh and crore the way management reads money", () => {
    expect(formatINRCompact(0)).toBe("₹0");
    expect(formatINRCompact(85000)).toBe("₹85,000");
    expect(formatINRCompact(99999)).toBe("₹99,999");
    expect(formatINRCompact(100000)).toBe("₹1 L");
    expect(formatINRCompact(450000)).toBe("₹4.5 L");
    expect(formatINRCompact("1234567.89")).toBe("₹12.35 L");
    expect(formatINRCompact(9999999)).toBe("₹1 Cr");
    expect(formatINRCompact(10000000)).toBe("₹1 Cr");
    expect(formatINRCompact(123456789)).toBe("₹12.35 Cr");
    expect(formatINRCompact(12345678900)).toBe("₹1,234.57 Cr");
    expect(formatINRCompact(-250000)).toBe("-₹2.5 L");
  });
});
