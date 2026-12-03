const toAmount = (value: number | string | null | undefined) => {
  const amount = Number(value ?? 0);
  return Number.isFinite(amount) ? amount : 0;
};

/** Full rupee amount with Indian digit grouping, e.g. ₹12,34,56,789. */
export function formatINR(value: number | string | null | undefined) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(toAmount(value));
}

export function formatINRForExport(value: number | string | null | undefined) {
  return formatINR(value);
}

const LAKH = 1_00_000;
const CRORE = 1_00_00_000;

/**
 * Headline rupee amount in lakh / crore, the way Indian management reads money:
 * ₹12.35 Cr, ₹4.5 L, and full amounts below one lakh (₹85,000).
 */
export function formatINRCompact(value: number | string | null | undefined) {
  const amount = toAmount(value);
  const sign = amount < 0 ? "-" : "";
  const size = Math.abs(amount);
  const short = (scaled: number) => scaled.toLocaleString("en-IN", { maximumFractionDigits: 2 });
  if (size >= CRORE) {
    // Keep two decimals but never show "100 L"-style rollovers: round once at the crore scale.
    return `${sign}₹${short(Math.round((size / CRORE) * 100) / 100)} Cr`;
  }
  if (size >= LAKH) {
    const lakhs = Math.round((size / LAKH) * 100) / 100;
    return lakhs >= 100 ? `${sign}₹1 Cr` : `${sign}₹${short(lakhs)} L`;
  }
  return `${sign}${formatINR(size)}`;
}
