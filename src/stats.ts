import type { WorkerEnv } from "./env";

/**
 * Queries are written to Workers Analytics Engine, which keeps them for three
 * months, and read back with SQL. blob1 is the domain, blob2 the list or the
 * reason, double1 is 1 if the query was blocked, index1 the device.
 */
const TABLE = 'events.analyticsEngine."adblock_dns"';

export interface QueryEvent {
  device: string;
  domain: string;
  blocked: boolean;
  reason: string;
}

export function record(env: WorkerEnv, { device, domain, blocked, reason }: QueryEvent): void {
  env.QUERIES.writeDataPoint({ indexes: [device], blobs: [domain, reason], doubles: [blocked ? 1 : 0] });
}

async function select(env: WorkerEnv, query: string, params: Record<string, string | number> = {}) {
  return (await env.ANALYTICS.query<Record<string, string | number>>({ query, params })).data;
}

export async function summary(env: WorkerEnv, hours: number) {
  const where = `WHERE timestamp >= NOW() - INTERVAL '${hours}' HOUR`;
  const counts = "COUNT(*) AS total, SUM(double1) AS blocked";
  const top = (blocked: 0 | 1) =>
    select(
      env,
      `SELECT blob1 AS domain, COUNT(*) AS hits FROM ${TABLE} ${where} AND double1 = ${blocked}
       GROUP BY domain ORDER BY hits DESC LIMIT 20`,
    );
  const [series, devices, topBlocked, topAllowed] = await Promise.all([
    select(
      env,
      `SELECT toUnixTimestamp(toStartOfHour(timestamp)) AS start, ${counts} FROM ${TABLE} ${where} GROUP BY start ORDER BY start LIMIT 1000`,
    ),
    select(
      env,
      `SELECT index1 AS device, ${counts} FROM ${TABLE} ${where} GROUP BY device ORDER BY total DESC LIMIT 100`,
    ),
    top(1),
    top(0),
  ]);
  // Large integers arrive as strings.
  return {
    series: series.map((r) => ({ hour: Number(r.start) / 3600, total: Number(r.total), blocked: Number(r.blocked) })),
    devices: devices.map((r) => ({ device: r.device, total: Number(r.total), blocked: Number(r.blocked) })),
    topBlocked: topBlocked.map((r) => ({ domain: r.domain, hits: Number(r.hits) })),
    topAllowed: topAllowed.map((r) => ({ domain: r.domain, hits: Number(r.hits) })),
  };
}

/** The last queries. Devices ask for several record types at once, so equal ones within a minute are one row. */
export async function recentLogs(env: WorkerEnv, options: { blocked?: boolean; search?: string }) {
  const where = ["timestamp >= NOW() - INTERVAL '30' DAY"];
  const params: Record<string, string> = {};
  if (options.blocked !== undefined) where.push(`double1 = ${options.blocked ? 1 : 0}`);
  if (options.search) {
    where.push("blob1 LIKE $search");
    params.search = `%${options.search.toLowerCase().replace(/[%_\\]/g, "")}%`;
  }
  const rows = await select(
    env,
    `SELECT toUnixTimestamp(toStartOfMinute(timestamp)) AS minute, index1 AS device, blob1 AS domain, blob2 AS reason,
       double1 AS blocked, COUNT(*) AS hits
     FROM ${TABLE} WHERE ${where.join(" AND ")}
     GROUP BY minute, device, domain, reason, blocked ORDER BY minute DESC LIMIT 200`,
    params,
  );
  return rows.map((r) => ({
    at: Number(r.minute) * 1000,
    device: r.device,
    domain: r.domain,
    reason: r.reason,
    blocked: Number(r.blocked) === 1,
    hits: Number(r.hits),
  }));
}
