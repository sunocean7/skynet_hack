// The catalogue is denominated in roubles. Zero is a valid published price;
// null or a malformed import must require clarification before checkout.
export function publishedRubles(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  const kopecks = Math.round(value * 100);
  return Number.isSafeInteger(kopecks) && Math.abs(kopecks / 100 - value) < 1e-8 ? kopecks / 100 : null;
}
