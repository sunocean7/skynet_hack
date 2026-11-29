import assert from "node:assert/strict";
import test from "node:test";
import { normalizePhone } from "../../shared/contact-phone.ts";

test("a typed country code or trunk prefix cannot turn an incomplete callback number into a different number", () => {
  for (const text of ["+7 000 456 78 9", "8 (000) 456 78 9", "+7 (000) 111-2A-33", "+7+0001112233"]) {
    assert.equal(normalizePhone(text), null, text);
  }
  for (const text of ["+7 (000) 456-78-90", "8 000 456 78 90", "0004567890"]) {
    assert.equal(normalizePhone(text), "+70004567890", text);
  }
  assert.equal(normalizePhone("+44 0000 123456"), "+440000123456");
});
