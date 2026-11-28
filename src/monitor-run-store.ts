import type { Pool, PoolClient } from "pg";

const sourceLock = "hashtextextended($1, 10)";

async function recoverInterruptedRun(client: PoolClient, sourceId: string, time: Date | null) {
  // Callers hold the same source lock as the Worker for the duration of recovery.
  await client.query(`
    UPDATE orth_governance.monitor_run SET status = 'failed',
        finished_at = coalesce($2::timestamptz, clock_timestamp()), error = '巡查因 Worker 退出而中断'
    WHERE source_id = $1 AND status = 'running'
  `, [sourceId, time]);
}

export async function claimMonitorRun(client: PoolClient, sourceId: string, due: boolean, time: Date | null) {
  const { rows: [lock] } = await client.query<{ acquired: boolean }>(
    `SELECT pg_try_advisory_lock(${sourceLock}) AS acquired`, [sourceId]);
  if (!lock.acquired) return null;

  await recoverInterruptedRun(client, sourceId, time);
  if (due) {
    await client.query(`
      INSERT INTO orth_governance.monitor_run (source_id, trigger)
      SELECT $1, 'weekly'
      WHERE coalesce($2::timestamptz, clock_timestamp()) >= coalesce((
        SELECT CASE WHEN status = 'failed' THEN finished_at + interval '1 hour'
                    ELSE started_at + interval '168 hours' END
        FROM orth_governance.monitor_run
        WHERE source_id = $1 AND status IN ('succeeded', 'failed')
        ORDER BY started_at DESC, requested_at DESC, run_id DESC LIMIT 1
      ), '-infinity'::timestamptz)
      ON CONFLICT DO NOTHING
    `, [sourceId, time]);
  }
  const { rows: [started] } = await client.query<{ run_id: string }>(`
    UPDATE orth_governance.monitor_run
    SET status = 'running', stage = 'discovering', started_at = coalesce($2::timestamptz, clock_timestamp())
    WHERE source_id = $1 AND status = 'queued' RETURNING run_id
  `, [sourceId, time]);
  return started ?? null;
}

export async function requestMonitorRun(pool: Pool, sourceId: string, operator: string) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: [lock] } = await client.query<{ acquired: boolean }>(
      `SELECT pg_try_advisory_xact_lock(${sourceLock}) AS acquired`, [sourceId]);
    if (lock.acquired) await recoverInterruptedRun(client, sourceId, null);
    const { rows: [run] } = await client.query<{ run_id: string }>(`
      INSERT INTO orth_governance.monitor_run AS current_run (source_id, trigger, requested_by)
      VALUES ($1, 'manual', $2)
      ON CONFLICT (source_id) WHERE status IN ('queued', 'running')
      DO UPDATE SET requested_by = current_run.requested_by RETURNING run_id
    `, [sourceId, operator]);
    await client.query("COMMIT");
    return run;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
