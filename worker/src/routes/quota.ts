/** Fixed-window counters use D1's atomic upsert across all Worker isolates. */
export async function takeQuota(
  db: D1Database,
  scope: string,
  seconds: number,
  limit: number,
) {
  const now = Math.floor(Date.now() / 1000);
  const window = Math.floor(now / seconds);
  await db
    .prepare("DELETE FROM request_buckets WHERE expires_at <= ?")
    .bind(now)
    .run();
  const result = await db
    .prepare(
      "INSERT INTO request_buckets (bucket, used, expires_at) VALUES (?, 1, ?) " +
        "ON CONFLICT(bucket) DO UPDATE SET used = used + 1 WHERE used < ? RETURNING used",
    )
    .bind(scope + ":" + window, (window + 1) * seconds, limit)
    .first();
  return !!result;
}

export async function reserveModelCall(db: D1Database): Promise<boolean> {
  // Leave part of the external allowance for retries and maintenance.
  if (!(await takeQuota(db, "model-minute", 60, 4))) return false;
  return takeQuota(db, "model-day", 86400, 400);
}
