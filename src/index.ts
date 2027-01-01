import { checkPassword, clearSessionCookie, createSessionCookie, isAuthenticated } from "./auth";
import catalog from "./catalog.json";
import { addDevice, findDevice, listDevices, removeDevice } from "./devices";
import { base64UrlDecode, buildBlockedResponse, DnsParseError, parseAliases, parseQuestion } from "./dns";
import { normaliseDomain } from "./domain-list";
import type { WorkerEnv } from "./env";
import { decide, decideAliases } from "./filter";
import { fetchMissingLists, getListMeta, refreshLists } from "./lists-store";
import { buildMobileConfig } from "./mobileconfig";
import { loadSettings, readSettings, saveSettings, type Settings, UPSTREAMS } from "./settings";
import { flush, pruneOldStats, recentLogs, StatsBuffer, summary } from "./stats";

const DNS_MESSAGE = "application/dns-message";
const MAX_DNS_MESSAGE = 4096;

const stats = new StatsBuffer();

const json = (data: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(data), {
    ...init,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...init.headers },
  });

const errorJson = (status: number, error: string) => json({ error }, { status });

async function readDnsMessage(request: Request, url: URL): Promise<Uint8Array | null> {
  if (request.method === "GET") {
    const dns = url.searchParams.get("dns");
    if (!dns || dns.length > (MAX_DNS_MESSAGE * 4) / 3 + 4) return null;
    try {
      return base64UrlDecode(dns);
    } catch {
      return null;
    }
  }
  if (request.method === "POST") {
    if (!(request.headers.get("content-type") ?? "").startsWith(DNS_MESSAGE)) return null;
    const body = new Uint8Array(await request.arrayBuffer());
    return body.length > 0 && body.length <= MAX_DNS_MESSAGE ? body : null;
  }
  return null;
}

async function handleDnsQuery(request: Request, url: URL, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
  const device = await findDevice(env, url.pathname.slice("/dns-query/".length));
  if (!device) return new Response("Unknown device", { status: 403 });

  const message = await readDnsMessage(request, url);
  if (!message) return new Response("Expected an RFC 8484 DNS query", { status: 400 });

  let question;
  try {
    question = parseQuestion(message);
  } catch (error) {
    if (error instanceof DnsParseError) return new Response(error.message, { status: 400 });
    throw error;
  }

  const settings = await loadSettings(env);
  let verdict = await decide(env, question.name, settings);
  let answer: Uint8Array | undefined;
  let maxAge = "";

  if (!verdict.blocked) {
    const upstream = await fetch(UPSTREAMS[settings.upstream], {
      method: "POST",
      headers: { "content-type": DNS_MESSAGE, accept: DNS_MESSAGE },
      body: message,
    });
    if (!upstream.ok) return new Response("Upstream error", { status: 502 });
    answer = new Uint8Array(await upstream.arrayBuffer());
    maxAge = upstream.headers.get("cache-control") ?? "max-age=60";
    if (!verdict.reason) verdict = await decideAliases(env, parseAliases(answer), settings);
  }

  if (env.DB) {
    stats.record(
      {
        device,
        domain: question.name,
        blocked: verdict.blocked,
        reason: verdict.blocked ? (verdict.reason === "blocklist" ? verdict.list : "denylist") : verdict.reason,
        at: Date.now(),
      },
      settings.logAllowed,
    );
    if (stats.shouldFlush()) ctx.waitUntil(flush(env.DB, stats).catch((e) => console.error("stats flush", e)));
  }

  return verdict.blocked || !answer
    ? new Response(buildBlockedResponse(message, question, settings.blockMode), {
        headers: { "content-type": DNS_MESSAGE, "cache-control": "max-age=300" },
      })
    : new Response(answer, { headers: { "content-type": DNS_MESSAGE, "cache-control": maxAge } });
}

/** The key in the link is the login: a device installs its profile without the password. */
async function handleMobileConfig(url: URL, env: WorkerEnv): Promise<Response> {
  const key = url.searchParams.get("key") ?? "";
  const device = await findDevice(env, key);
  if (!device) return new Response("Unknown device", { status: 403 });
  return new Response(buildMobileConfig(`${url.origin}/dns-query/${key}`, device, url.hostname), {
    headers: {
      "content-type": "application/x-apple-aspen-config",
      "content-disposition": `attachment; filename="adblock-dns-${device}.mobileconfig"`,
      "cache-control": "no-store",
    },
  });
}

async function handleApi(request: Request, url: URL, env: WorkerEnv): Promise<Response> {
  const route = `${request.method} ${url.pathname}`;

  if (route === "POST /api/login") {
    if (!env.ADMIN_PASSWORD) return errorJson(503, "ADMIN_PASSWORD is not configured");
    const body = (await request.json().catch(() => ({}))) as { password?: unknown };
    if (!(await checkPassword(body.password, env.ADMIN_PASSWORD))) return errorJson(401, "Wrong password");
    return json({ ok: true }, { headers: { "set-cookie": await createSessionCookie(env.ADMIN_PASSWORD) } });
  }
  if (route === "POST /api/logout") {
    return json({ ok: true }, { headers: { "set-cookie": clearSessionCookie() } });
  }

  if (!(await isAuthenticated(request, env.ADMIN_PASSWORD))) return errorJson(401, "Not signed in");

  switch (route) {
    case "GET /api/session":
      return json({ ok: true, analytics: Boolean(env.DB) });
    case "GET /api/settings":
      return json(await readSettings(env));
    case "PUT /api/settings": {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (!body || typeof body !== "object") return errorJson(400, "Expected a JSON object");
      const saved = await saveSettings(env, body as Partial<Settings>);
      await fetchMissingLists(env, saved.lists);
      return json(saved);
    }
    case "GET /api/devices":
      return json(await listDevices(env));
    case "POST /api/devices": {
      const body = (await request.json().catch(() => ({}))) as { name?: unknown };
      // The first device finds a filter.
      await fetchMissingLists(env, (await readSettings(env)).lists);
      const key = await addDevice(env, body.name);
      return key ? json({ key }) : errorJson(400, "This name is invalid or taken");
    }
    case "DELETE /api/devices":
      await removeDevice(env, url.searchParams.get("name") ?? "");
      return json({ ok: true });
    case "GET /api/lists": {
      const meta = await getListMeta(env);
      return json(catalog.map((l) => ({ ...l, meta: meta[l.id] ?? null })));
    }
    case "POST /api/lists/refresh":
      return json(await refreshLists(env, (await readSettings(env)).lists));
    case "GET /api/test": {
      const domain = normaliseDomain(url.searchParams.get("domain") ?? "");
      if (!domain) return errorJson(400, "Invalid domain");
      return json({ domain, ...(await decide(env, domain, await loadSettings(env))) });
    }
    case "GET /api/stats": {
      if (!env.DB) return errorJson(501, "Analytics database not configured");
      if (stats.shouldFlush(Number.MAX_SAFE_INTEGER)) await flush(env.DB, stats);
      const hours = Math.min(24 * 30, Math.max(1, Number(url.searchParams.get("hours")) || 24));
      return json(await summary(env.DB, hours));
    }
    case "GET /api/logs": {
      if (!env.DB) return errorJson(501, "Analytics database not configured");
      if (stats.shouldFlush(Number.MAX_SAFE_INTEGER)) await flush(env.DB, stats);
      const status = url.searchParams.get("status");
      return json(
        await recentLogs(env.DB, {
          blocked: status === "blocked" ? true : status === "allowed" ? false : undefined,
          search: url.searchParams.get("q") ?? undefined,
          device: url.searchParams.get("device") ?? undefined,
          limit: Number(url.searchParams.get("limit")) || 100,
        }),
      );
    }
    default:
      return errorJson(404, "Not found");
  }
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith("/dns-query/")) return await handleDnsQuery(request, url, env, ctx);
      if (url.pathname === "/apple.mobileconfig") return await handleMobileConfig(url, env);
      if (url.pathname.startsWith("/api/")) return await handleApi(request, url, env);
      return new Response("Not found", { status: 404 });
    } catch (error) {
      console.error(error);
      return new Response("Internal error", { status: 500 });
    }
  },

  async scheduled(_event, env): Promise<void> {
    const settings = await readSettings(env);
    console.log("lists refreshed", JSON.stringify(await refreshLists(env, settings.lists)));
    if (env.DB) {
      await flush(env.DB, stats);
      await pruneOldStats(env.DB, settings.retentionDays);
    }
  },
} satisfies ExportedHandler<WorkerEnv>;
