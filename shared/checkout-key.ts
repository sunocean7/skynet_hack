/** The same confirmed form can be retried after remounting, even when its first receipt was lost. */
export async function checkoutKey(
  sessionToken: string,
  kind: "application" | "coverage",
  quoteOrAddress: string,
  name: string,
  normalizedPhone: string,
): Promise<string> {
  const payload = JSON.stringify([kind, quoteOrAddress.trim(), name.trim(), normalizedPhone]);
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(sessionToken), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(payload)));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}
