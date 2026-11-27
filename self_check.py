"""Run the public demonstration scenario using a fresh, disposable Desk."""

from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter


TURNS = (
    ("Покупка нового роутера", "У меня Archer C54. Добавьте новый роутер Cudy WR3000.",
     {"router": "C54", "equipment_rub": 3500, "upfront_rub": 5300}),
    ("Исправление по наклейке", "Поправка: на наклейке Archer C64. Оставлю свой роутер.",
     {"router": "C64", "equipment_rub": 0, "upfront_rub": 1800}),
)


def run(desk_type):
    began = perf_counter()
    steps = []
    report = {"started_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "steps": steps}
    stage = "Открытие временной базы"

    def record(start, expected, actual, **details):
        steps.append({"title": stage, "expected": expected, "actual": actual, "passed": actual == expected,
                      "elapsed_ms": round(1000 * (perf_counter() - start)), **details})

    try:
        with TemporaryDirectory(prefix="skynet-check-") as folder:
            desk = desk_type(Path(folder) / "self-check.sqlite3")
            sid = desk.session_key(None)
            packet = desk.read(sid)
            stage = "Учебная, 10 к. 1 · тариф на 1 Гбит/с"
            start = perf_counter()
            packet = desk.mutate(sid, "action", {"revision": packet["revision"],
                                 "changes": {"home": "H1", "usage": "downloads", "offer": "H1000"}})
            record(start, {"home": "H1", "offer": "H1000"},
                   {k: packet["state"].get(k) for k in ("home", "offer")})

            for stage, utterance, expected in TURNS:
                start = perf_counter()
                packet = desk.mutate(sid, "message", {"revision": packet["revision"], "text": utterance})
                quote = packet["view"].get("quote") or {}
                record(start, expected, {"router": packet["state"].get("router"),
                       "equipment_rub": quote.get("equipment_rub"), "upfront_rub": quote.get("upfront_rub")},
                       utterance=utterance, engine=packet.get("mode"))

            stage = "До подтверждения гостем"
            start = perf_counter()
            record(start, {"count": 0}, {"count": len(desk.orders(sid)["orders"])})
            stage = "Повторное нажатие «Подтвердить»"
            start = perf_counter()
            # Repeat the original request, including its revision, exactly as a retried client would.
            confirmation = {"revision": packet["revision"]}
            first = (desk.mutate(sid, "confirm", confirmation).get("order") or {}).get("id")
            repeat = (desk.mutate(sid, "confirm", confirmation).get("order") or {}).get("id")
            orders = desk.orders(sid)["orders"]
            tickets = desk.tickets(sid)["tickets"]
            receipt = orders[0] if len(orders) == 1 else {}
            quote = receipt.get("quote") or {}
            record(start, {"count": 1, "same_receipt": True, "in_queue": True, "router": "C64", "upfront_rub": 1800},
                   {"count": len(orders), "same_receipt": bool(first and first == repeat == receipt.get("id")),
                    "in_queue": bool(first and len(tickets) == 1 and tickets[0].get("id") == first),
                    "router": quote.get("agreed_router_id"), "upfront_rub": quote.get("upfront_rub")},
                   receipts=[first, repeat])
    except Exception as exc:
        # The endpoint returns accumulated observations and a safe diagnostic, never a traceback or local path.
        report["error"] = {"stage": stage, "type": type(exc).__name__}
    report["elapsed_ms"] = round(1000 * (perf_counter() - began))
    report["passed"] = "error" not in report and len(steps) == 5 and all(step["passed"] for step in steps)
    return report
