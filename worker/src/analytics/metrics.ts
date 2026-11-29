import type { BusinessMetricsReport, ChatTurnResult, DailyMetricItem } from "../types.ts";

export async function countModelDecision(
  db: D1Database,
  decision: { provider: string; model: string; outcome: string },
) {
  await db.prepare(
    "INSERT INTO model_usage(day,provider,model,outcome,calls) VALUES(date('now'),?,?,?,1) " +
      "ON CONFLICT(day,provider,model,outcome) DO UPDATE SET calls=calls+1",
  ).bind(decision.provider, decision.model, decision.outcome).run();
}

export function chatMetricWrites(db: D1Database, sessionId: string, writeId: string, turn: ChatTurnResult) {
  const committed = "EXISTS (SELECT 1 FROM sessions WHERE id=? AND json_extract(state_json,'$.chatWriteId')=?)";
  const events = turn.analyticsEvents.map(event => event.eventType);
  if (events.includes("prompt_injection_blocked")) {
    return [db.prepare(`INSERT INTO blocked_counts(day,total) SELECT date('now'),1 WHERE ${committed}
      ON CONFLICT(day) DO UPDATE SET total=total+1`).bind(sessionId, writeId)];
  }
  const stages: string[] = [];
  if (events.some(event => ["address_checked", "needs_updated", "offers_shown", "router_checked", "tariff_selected"].includes(event)))
    stages.push("engaged");
  if (turn.actionRequired === "open_application_form" || turn.actionRequired === "open_coverage_form" ||
      turn.cards.some(card => card.type === "application_summary" && card.ready))
    stages.push("reached_form");
  return stages.map(stage => db.prepare(
    `INSERT OR IGNORE INTO funnel_stages(session_id,stage) SELECT ?,? WHERE ${committed}`,
  ).bind(sessionId, stage, sessionId, writeId));
}

const percentage = (n: number, base: number) =>
  base ? Math.round((n * 10000) / base) / 100 : 0;

export async function getBusinessMetricsReport(
  db: D1Database,
  requestedDays: number,
): Promise<BusinessMetricsReport> {
  const days = Math.min(365, Math.max(1, Math.trunc(requestedDays) || 30));
  const since = "-" + (days - 1) + " days";
  // Attribute each stage to the day the chat opened so late submissions cannot inflate a day's conversion.
  const { results } = await db
    .prepare(
      `
    WITH per_session AS (
      SELECT substr(s.created_at,1,10) AS day,
        max(f.stage='opened') AS opened, max(f.stage='engaged') AS engaged,
        max(f.stage='reached_form') AS reached, max(f.stage='application_submitted') AS apps,
        max(f.stage='coverage_requested') AS coverage
      FROM sessions s JOIN funnel_stages f ON f.session_id=s.id
      WHERE s.created_at >= date('now',?) GROUP BY s.id
    ), cohorts AS (
      SELECT day,opened,engaged,reached,apps,coverage, engaged*apps AS converted,0 AS blocked FROM per_session
      UNION ALL SELECT day,0,0,0,0,0,0,total FROM blocked_counts WHERE day >= date('now',?)
    ) SELECT day,SUM(opened) AS opened,SUM(engaged) AS engaged,SUM(reached) AS reached,
      SUM(apps) AS apps,SUM(coverage) AS coverage,SUM(converted) AS converted,SUM(blocked) AS blocked
      FROM cohorts GROUP BY day ORDER BY day
  `,
    )
    .bind(since, since)
    .all<{
      day: string;
      opened: number;
      engaged: number;
      reached: number;
      apps: number;
      converted: number;
      coverage: number;
      blocked: number;
    }>();
  const dailyBreakdown: DailyMetricItem[] = results.map((r) => ({
    day: r.day,
    chatsOpened: r.opened,
    chatsEngaged: r.engaged,
    chatsReachedForm: r.reached,
    applicationsSubmitted: r.apps,
    coverageRequestsSubmitted: r.coverage,
    injectionsBlocked: r.blocked,
    checkoutRatePct: percentage(r.reached, r.opened),
    applicationConversionPct: percentage(r.converted, r.engaged),
  }));
  const sum = (key: Exclude<keyof DailyMetricItem, "day">) =>
    dailyBreakdown.reduce((v, row) => v + row[key], 0);
  const chatsOpened = sum("chatsOpened"),
    chatsEngaged = sum("chatsEngaged"),
    chatsReachedForm = sum("chatsReachedForm");
  const applicationsCount = sum("applicationsSubmitted");
  const converted = results.reduce((n, r) => n + r.converted, 0);
  return {
    days,
    totalSessions: chatsOpened,
    startedSelectionSessions: chatsEngaged,
    applicationsCount,
    coverageRequestsCount: sum("coverageRequestsSubmitted"),
    conversionRate: chatsEngaged ? converted / chatsEngaged : 0,
    chatsOpened,
    chatsEngaged,
    chatsReachedForm,
    injectionsBlocked: sum("injectionsBlocked"),
    checkoutRatePct: percentage(chatsReachedForm, chatsOpened),
    applicationConversionPct: percentage(converted, chatsEngaged),
    dailyBreakdown,
    eventsByType: {},
  };
}

export function formatMetricsCsv(r: BusinessMetricsReport): string {
  const rows = r.dailyBreakdown.map((d) => [
    d.day,
    d.chatsOpened,
    d.chatsEngaged,
    d.chatsReachedForm,
    d.applicationsSubmitted,
    d.coverageRequestsSubmitted,
    d.injectionsBlocked,
    d.checkoutRatePct,
    d.applicationConversionPct,
  ]);
  rows.push([
    "TOTAL",
    r.chatsOpened,
    r.chatsEngaged,
    r.chatsReachedForm,
    r.applicationsCount,
    r.coverageRequestsCount,
    r.injectionsBlocked,
    r.checkoutRatePct,
    r.applicationConversionPct,
  ]);
  return (
    [
      "day,chats_opened,chats_engaged,chats_offered_form,applications_submitted,coverage_requests_submitted,injections_blocked,form_offer_rate_pct,application_conversion_pct",
      ...rows.map((row) => row.join(",")),
    ].join("\n") + "\n"
  );
}
