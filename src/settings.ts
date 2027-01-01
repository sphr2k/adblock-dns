import { Cached } from "./cached";
import catalog from "./catalog.json";
import type { BlockMode } from "./dns";
import { normaliseDomain } from "./domain-list";
import type { WorkerEnv } from "./env";

export const UPSTREAMS = {
  cloudflare: "https://cloudflare-dns.com/dns-query",
  google: "https://dns.google/dns-query",
  quad9: "https://dns.quad9.net/dns-query",
  adguard: "https://unfiltered.adguard-dns.com/dns-query",
} as const;

export type Upstream = keyof typeof UPSTREAMS;

export interface Settings {
  lists: string[];
  allow: string[];
  deny: string[];
  blockMode: BlockMode;
  upstream: Upstream;
  logAllowed: boolean;
  retentionDays: number;
}

export const DEFAULT_SETTINGS: Settings = {
  lists: catalog.filter((l) => l.default).map((l) => l.id),
  allow: [],
  deny: [],
  blockMode: "null-ip",
  upstream: "cloudflare",
  logAllowed: true,
  retentionDays: 7,
};

const SETTINGS_KEY = "settings";

/** The stored settings, past the cache. */
export async function readSettings(env: WorkerEnv): Promise<Settings> {
  const stored = await env.STORE.get<Partial<Settings>>(SETTINGS_KEY, "json");
  return sanitiseSettings({ ...DEFAULT_SETTINGS, ...stored });
}

const settings = new Cached(readSettings, 15_000);

export const resetSettingsCache = () => settings.clear();
export const loadSettings = (env: WorkerEnv) => settings.get(env);

export async function saveSettings(env: WorkerEnv, input: Partial<Settings>): Promise<Settings> {
  const value = sanitiseSettings({ ...(await readSettings(env)), ...input });
  await env.STORE.put(SETTINGS_KEY, JSON.stringify(value));
  settings.set(value);
  return value;
}

function cleanDomains(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const out = new Set<string>();
  for (const v of values) {
    const d = typeof v === "string" ? normaliseDomain(v) : null;
    if (d) out.add(d);
  }
  return [...out].sort().slice(0, 5000);
}

export function sanitiseSettings(input: Settings): Settings {
  const known = new Set(catalog.map((l) => l.id));
  return {
    lists: Array.isArray(input.lists) ? [...new Set(input.lists)].filter((id) => known.has(id)) : [],
    allow: cleanDomains(input.allow),
    deny: cleanDomains(input.deny),
    blockMode: input.blockMode === "nxdomain" ? "nxdomain" : "null-ip",
    upstream: input.upstream in UPSTREAMS ? input.upstream : "cloudflare",
    logAllowed: input.logAllowed !== false,
    retentionDays: Math.min(30, Math.max(1, Math.round(Number(input.retentionDays) || 7))),
  };
}
