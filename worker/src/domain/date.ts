import type { Env } from "../types.ts";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Returns the active reference date (YYYY-MM-DD) in Europe/Moscow time unless
 * DEMO_DATE_OVERRIDE is explicitly configured with a valid ISO date.
 */
export function getCurrentDateIso(
  env?: Pick<Env, "DEMO_DATE_OVERRIDE">,
  now: Date = new Date()
): string {
  const override = env?.DEMO_DATE_OVERRIDE?.trim();
  if (override && ISO_DATE_RE.test(override)) {
    const parsed = new Date(`${override}T00:00:00Z`);
    if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === override) {
      return override;
    }
  }
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/**
 * Checks whether a promotion with `connect_by` (inclusive last day) has expired.
 */
export function isPromoExpired(
  connectBy: string | null | undefined,
  currentDateIso: string
): boolean {
  if (!connectBy || !ISO_DATE_RE.test(connectBy)) {
    return false;
  }
  return currentDateIso > connectBy;
}
