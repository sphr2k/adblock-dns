import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeQuery, parseQuestion, TYPE_A } from "../src/dns";
import { addDevice, clearDeviceCache } from "../src/devices";
import worker from "../src/index";
import { clearListCache } from "../src/lists-store";
import { resetSettingsCache } from "../src/settings";
import type { RefreshResult as Refresh } from "../src/lists-store";
import { generateKeyPair } from "jose";
import { ISSUER, jwks, makeEnv, signToken } from "./helpers";

const ORIGIN = "https://dns.example.workers.dev";
const toBase64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const call = (env: ReturnType<typeof makeEnv>, path: string, init?: RequestInit) =>
  worker.fetch!(new Request(ORIGIN + path, init) as never, env);

const HAGEZI = "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/wildcard/pro-onlydomains.txt";
const OISD = "https://big.oisd.nl/domainswild2";

/** An answer that redirects to another name. */
function redirect(name: string, target: string) {
  const query = encodeQuery(name);
  const data = encodeQuery(target).subarray(12, -4);
  const answer = new Uint8Array([...query, 0xc0, 12, 0, 5, 0, 1, 0, 0, 0, 60, 0, data.length, ...data]);
  answer[2] = 0x81;
  answer[7] = 1;
  return answer;
}

const plainAnswer = new Uint8Array([0xab, 0xcd, 0x81, 0x80, 0, 0, 0, 0, 0, 0, 0, 0]);
let upstreamAnswer = plainAnswer;
let lists: Record<string, string>;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  resetSettingsCache();
  clearListCache();
  clearDeviceCache();
  upstreamAnswer = plainAnswer;
  lists = { [HAGEZI]: "# title\nads.example.com\ndoubleclick.net\nx.doubleclick.net\n", [OISD]: "tracker.test\n" };
  fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === `${ISSUER}/cdn-cgi/access/certs`) return new Response(jwks);
    if (lists[url] !== undefined) return new Response(lists[url]);
    if (url.startsWith("https://cloudflare-dns.com/")) return new Response(upstreamAnswer);
    return new Response("missing", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

async function seededEnv() {
  const env = makeEnv();
  env.STORE.data.set("list:hagezi-pro", "ads.example.com\ndoubleclick.net");
  const key = (await addDevice(env, "iphone"))!;
  const ask = async (name: string, path = `/dns-query/${key}`) => {
    const response = await call(env, `${path}?dns=${toBase64Url(encodeQuery(name))}`);
    return { status: response.status, body: [...new Uint8Array(await response.arrayBuffer())] };
  };
  return { env, key, ask };
}
const isNull = ({ body }: { body: number[] }) => body.slice(-4).every((byte) => byte === 0) && body.length > 12;

describe("DNS-over-HTTPS", () => {
  it("blocks a listed subdomain over GET", async () => {
    const { env, key } = await seededEnv();
    const query = encodeQuery("stats.g.doubleclick.net", TYPE_A, 9);
    const response = await call(env, `/dns-query/${key}?dns=${toBase64Url(query)}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/dns-message");
    const body = new Uint8Array(await response.arrayBuffer());
    expect(parseQuestion(body).id).toBe(9);
    expect([...body.subarray(body.length - 4)]).toEqual([0, 0, 0, 0]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("forwards allowed names upstream over POST", async () => {
    const { env, key } = await seededEnv();
    const response = await call(env, `/dns-query/${key}`, {
      method: "POST",
      headers: { "content-type": "application/dns-message" },
      body: encodeQuery("example.org"),
    });
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([...plainAnswer]);
    expect(fetchMock).toHaveBeenCalledWith("https://cloudflare-dns.com/dns-query", expect.anything());
  });

  it("lets the allowlist override blocklists and the denylist block anything", async () => {
    const { env, ask } = await seededEnv();
    env.STORE.data.set("settings", JSON.stringify({ allow: ["doubleclick.net"], deny: ["example.org"] }));
    expect((await ask("doubleclick.net")).body).toEqual([...plainAnswer]);
    expect(isNull(await ask("www.example.org"))).toBe(true);
  });

  it("blocks a name that redirects to a listed one, unless the name is allowed", async () => {
    const { env, ask } = await seededEnv();
    upstreamAnswer = redirect("metrics.shop.test", "shop.doubleclick.net");
    expect(isNull(await ask("metrics.shop.test"))).toBe(true);
    env.STORE.data.set("settings", JSON.stringify({ allow: ["shop.test"] }));
    resetSettingsCache();
    expect((await ask("metrics.shop.test")).body).toEqual([...upstreamAnswer]);
    upstreamAnswer = redirect("www.shop.test", "cdn.test");
    expect((await ask("www.shop.test")).body).toEqual([...upstreamAnswer]);
  });

  it("answers only known devices", async () => {
    const { env, key, ask } = await seededEnv();
    const stored = JSON.parse(env.STORE.data.get("devices")!).iphone;
    for (const path of [
      "/dns-query",
      "/dns-query/",
      "/dns-query/iphone",
      `/dns-query/${stored}`,
      `/dns-query/${key}x`,
    ]) {
      expect((await ask("example.org", path)).status).toBeGreaterThanOrEqual(403);
    }
    expect((await ask("example.org", "/dns-query/")).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(env.STORE.data.get("devices")).not.toContain(key);
  });

  it("tells the dashboard which device looked up its test name", async () => {
    const { env, ask } = await seededEnv();
    const id = crypto.randomUUID();
    const probe = async () =>
      (await call(env, `/api/probe?id=${id}`, { headers: { "cf-access-jwt-assertion": await signToken() } })).json();
    expect(await probe()).toEqual({ device: null });
    expect((await ask(`${id}.adblock-dns.test`, "/dns-query/wrong1")).status).toBe(403);
    expect(await probe()).toEqual({ device: null });
    expect((await ask(`${id}.adblock-dns.test`)).body[3]! & 15).toBe(3);
    expect(await probe()).toEqual({ device: "iphone" });
    expect(fetchMock).not.toHaveBeenCalledWith("https://cloudflare-dns.com/dns-query", expect.anything());
  });

  it("rejects bad requests", async () => {
    const { env, key } = await seededEnv();
    expect((await call(env, `/dns-query/${key}`)).status).toBe(400);
    expect((await call(env, `/dns-query/${key}?dns=AAAA`)).status).toBe(400);
    const wrongType = await call(env, `/dns-query/${key}`, {
      method: "POST",
      body: "x",
      headers: { "content-type": "text/plain" },
    });
    expect(wrongType.status).toBe(400);
  });
});

describe("dashboard API", () => {
  const login = async (token?: string) => ({
    "cf-access-jwt-assertion": token ?? (await signToken()),
    origin: ORIGIN,
  });

  it("admits only tokens that Access signed for this dashboard", async () => {
    const env = makeEnv();
    const status = async (headers: HeadersInit, on = env) => (await call(on, "/api/settings", { headers })).status;
    expect(await status(await login())).toBe(200);
    expect(await status({})).toBe(401);
    expect(await status(await login("x.y.z"))).toBe(401);
    expect(await status(await login(await signToken("other")))).toBe(401);
    expect(await status(await login(await signToken(undefined, "https://evil.cloudflareaccess.com")))).toBe(401);
    expect(await status(await login(await signToken(undefined, undefined, "-1h")))).toBe(401);
    const stranger = (await generateKeyPair("RS256")).privateKey;
    expect(await status(await login(await signToken(undefined, undefined, undefined, stranger)))).toBe(401);
    expect(await status(await login(), makeEnv({ ACCESS_AUD: "" } as never))).toBe(401);
  });

  it("refuses changes from other sites", async () => {
    const env = makeEnv();
    for (const origin of ["https://evil.test", "null"]) {
      const headers = { ...(await login()), origin };
      expect((await call(env, "/api/devices?name=x", { method: "DELETE", headers })).status).toBe(403);
    }
  });

  it("saves sanitised settings", async () => {
    const env = makeEnv();
    const headers = await login();
    const response = await call(env, "/api/settings", {
      method: "PUT",
      headers,
      body: JSON.stringify({
        deny: ["HTTPS://Ads.Test/x", "not a domain"],
        lists: ["hagezi-pro", "nope"],
      }),
    });
    const saved = await response.json();
    expect(saved).toMatchObject({ deny: ["ads.test"], lists: ["hagezi-pro"] });
  });

  it("builds the enabled lists, skips unchanged ones and keeps the last good state", async () => {
    const env = makeEnv();
    const headers = await login();
    const refresh = async () =>
      (await (await call(env, "/api/lists/refresh", { method: "POST", headers })).json()) as Refresh;
    expect(await refresh()).toEqual({ updated: ["hagezi-pro", "oisd-big"], unchanged: [], failed: [] });
    expect(env.STORE.data.get("list:hagezi-pro")).toBe("ads.example.com\ndoubleclick.net");

    lists[HAGEZI] = "ads.example.com\n";
    const second = await refresh();
    expect(second).toMatchObject({ updated: [], unchanged: ["oisd-big"], failed: [{ id: "hagezi-pro" }] });
    expect(env.STORE.data.get("list:hagezi-pro")).toContain("doubleclick.net");

    const test = await (await call(env, "/api/test?domain=x.ads.example.com", { headers })).json();
    expect(test).toMatchObject({ blocked: true, reason: "blocklist", list: "hagezi-pro" });
  });

  it("updates the lists on schedule", async () => {
    const env = makeEnv();
    await worker.scheduled!({} as ScheduledController, env);
    expect(env.STORE.data.get("list:oisd-big")).toBe("tracker.test");
  });

  it("adds a device with its lists and profile, and removes it", async () => {
    const env = makeEnv();
    const headers = await login();
    const add = (name: string) =>
      call(env, "/api/devices", { method: "POST", headers, body: JSON.stringify({ name }) });
    const { key } = (await (await add("ipad")).json()) as { key: string };
    expect(key).toMatch(/^[A-Za-z0-9]{6}$/);
    expect(env.STORE.data.has("list:oisd-big")).toBe(true);
    expect((await add("ipad")).status).toBe(400);
    expect((await add("Bad Name")).status).toBe(400);
    expect(await (await call(env, "/api/devices", { headers })).json()).toEqual(["ipad"]);

    const profile = await call(env, `/apple.mobileconfig?key=${key}`);
    expect(profile.headers.get("content-type")).toBe("application/x-apple-aspen-config");
    expect(await profile.text()).toContain(`${ORIGIN}/dns-query/${key}`);

    await call(env, "/api/devices?name=ipad", { method: "DELETE", headers });
    expect((await call(env, `/apple.mobileconfig?key=${key}`)).status).toBe(403);
    expect((await call(env, "/apple.mobileconfig")).status).toBe(403);
  });

  it("logs every query without the key and reads them back", async () => {
    const { env, key, ask } = await seededEnv();
    await ask("ads.example.com");
    await ask("example.org");
    expect(env.QUERIES.points).toEqual([
      { indexes: ["iphone"], blobs: ["ads.example.com", "hagezi-pro"], doubles: [1] },
      { indexes: ["iphone"], blobs: ["example.org", ""], doubles: [0] },
    ]);
    expect(JSON.stringify(env.QUERIES.points)).not.toContain(key);

    const row = { minute: "1767225600", index1: "iphone", blob1: "ads.example.com", blob2: "hagezi-pro" };
    env.ANALYTICS.data = [{ ...row, double1: 1, hits: "2" }];
    const response = await call(env, "/api/logs?status=blocked&device=iphone&offset=100;x&q=100%25Ads'", {
      headers: await login(),
    });
    expect(await response.json()).toMatchObject([
      { at: 1767225600000, domain: "ads.example.com", blocked: true, hits: 2 },
    ]);
    const { query, params } = env.ANALYTICS.requests[0]!;
    expect(query).toContain("double1 = 1");
    expect(query).toContain("OFFSET 0");
    expect(query).not.toContain("ads'");
    expect(params).toEqual({ device: "iphone", search: "%100ads'%" });
  });

  it("fetches only the icon of the root domain", async () => {
    lists["https://icons.duckduckgo.com/ip3/example.co.uk.ico"] = "icon";
    const headers = await login();
    expect((await call(makeEnv(), "/api/icon?domain=example.net", { headers })).status).toBe(404);
    expect((await call(makeEnv(), "/api/icon?domain=example.net")).status).toBe(401);
    await call(makeEnv(), "/api/icon?domain=secret.example.co.uk", { headers });
    expect(JSON.stringify(vi.mocked(fetch).mock.calls)).not.toContain("secret");
  });
});
