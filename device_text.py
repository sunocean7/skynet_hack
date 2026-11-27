"""Exact, bounded device codes in Russian support chat. Wi-Fi classes are not model IDs."""

import re


DASH = r"[\s\-‐‑–]*"
DEVICE_PATTERN = re.compile(
    r"(?<!\w)(?:" +
    "|".join(f"(?P<{key}>{pattern})" for key, pattern in {
        "C50":r"[cс]\s*50", "C54":r"[cс]\s*54", "C64":r"[cс]\s*64",
        "CUDY_WR3000":rf"(?:cudy{DASH})?wr{DASH}3000", "CUDY_M3000":rf"(?:cudy{DASH})?m{DASH}3000",
        "DECO_M4":rf"(?:deco|деко){DASH}[mм]{DASH}4r?",
        "WR850N":rf"(?:tl{DASH})?wr{DASH}850n", "WR740N":rf"(?:tl{DASH})?wr{DASH}740n",
    }.items()) + r")(?!\w|[\-‐‑][a-z0-9])", re.IGNORECASE
)
REVISIONS = {"CUDY_M3000":{"1"}, "WR740N":{"5"}, "WR850N":{"2"}, "DECO_M4":{"1","2","3","4"}}
REVISION = re.compile(r"^[\s,;]*(?:\([a-z]{2}\)\s*)?\(?(?:(?:v(?:er(?:sion)?)?\.?|вер(?:сия|сии)?\.?|рев(?:изия|изии)?\.?)"
                      r"\s*[:№]?\s*(\d{1,2})(?:[.,]\d+)?|(\d{1,2})\.\d+)\b", re.IGNORECASE)
NAMED_VARIANT = re.compile(r"\b(?:(?:deco|деко|cudy|archer)\s+[a-zа-я]{0,10}|wr|tl[-\s]?wr|m|ax|[сc])"
                           r"\s*[-\s]?\d+[a-zа-я0-9-]*\b", re.IGNORECASE)


def supported_revision(match, text, *, owned=False):
    allowed = REVISIONS.get(match.lastgroup)
    revision = REVISION.search(text[match.end():])
    if not revision:
        # A shop can quote its exact SKU. A customer's similarly named unit may be older.
        return not (owned and match.lastgroup in {"CUDY_M3000", "WR740N"})
    return not allowed or (revision[1] or revision[2]) in allowed


def unmatched_device(text, matches):
    return any(not any(m.start() < extra.end() and m.end() > extra.start() for m in matches)
               for extra in NAMED_VARIANT.finditer(text))
