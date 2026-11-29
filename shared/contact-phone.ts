/** Convert the phone from the contact form to one canonical callback number. */
export function normalizePhone(input: string): string | null {
  const value = input.trim();
  if (!/^\+?[\d\s()–‑-]+$/u.test(value)) return null;
  const digits = value.replace(/\D/g, "");
  if (value.startsWith("+")) {
    if (digits.startsWith("7")) return digits.length === 11 ? "+" + digits : null;
    return /^[1-9]\d{9,14}$/.test(digits) ? "+" + digits : null;
  }
  if (/^[78]\s*\(/.test(value) && digits.length !== 11) return null;
  if (/^[78]\d{10}$/.test(digits)) return "+7" + digits.slice(1);
  return digits.length === 10 ? "+7" + digits : null;
}
