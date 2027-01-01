import { dropCoveredSubdomains, parseList } from "./build-list";
import { Cached } from "./cached";
import catalog from "./catalog.json";
import { SortedDomainList } from "./domain-list";
import type { WorkerEnv } from "./env";

export interface ListMeta {
  id: string;
  count: number;
  bytes: number;
  version: string;
  updatedAt: string;
}

const META_KEY = "lists-meta";
const listKey = (id: string) => `list:${id}`;
const MEMORY_TTL_MS = 30 * 60_000;

const memory = new Map<string, Cached<SortedDomainList>>();

export function clearListCache(): void {
  memory.clear();
}

/** A missing list is empty: names then still resolve. */
export function getList(env: WorkerEnv, id: string): Promise<SortedDomainList> {
  let list = memory.get(id);
  if (!list) {
    list = new Cached(async (env) => new SortedDomainList((await env.STORE.get(listKey(id))) ?? ""), MEMORY_TTL_MS);
    memory.set(id, list);
  }
  return list.get(env);
}

export async function getListMeta(env: WorkerEnv): Promise<Record<string, ListMeta>> {
  return (await env.STORE.get<Record<string, ListMeta>>(META_KEY, "json")) ?? {};
}

export interface RefreshResult {
  updated: string[];
  unchanged: string[];
  failed: { id: string; error: string }[];
}

/** Downloads the lists, sorts them and stores those that changed. A list that fails keeps its last good state. */
export async function refreshLists(env: WorkerEnv, ids: string[]): Promise<RefreshResult> {
  const result: RefreshResult = { updated: [], unchanged: [], failed: [] };
  const current = await getListMeta(env);

  // One after the other, so that only one unsorted list is in memory.
  for (const { id, source, format } of catalog) {
    if (!ids.includes(id)) continue;
    try {
      const response = await fetch(source);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const domains = dropCoveredSubdomains(parseList(await response.text(), format));
      // A list that loses half of its domains at once is broken.
      if (domains.length <= (current[id]?.count ?? 0) / 2) throw new Error(`only ${domains.length} domains`);
      const body = new TextEncoder().encode(domains.join("\n"));
      const version = new Uint8Array(await crypto.subtle.digest("SHA-256", body)).toHex().slice(0, 16);
      if (current[id]?.version === version) {
        result.unchanged.push(id);
        continue;
      }
      await env.STORE.put(listKey(id), body);
      current[id] = { id, count: domains.length, bytes: body.length, version, updatedAt: new Date().toISOString() };
      memory.delete(id);
      result.updated.push(id);
    } catch (error) {
      result.failed.push({ id, error: error instanceof Error ? error.message : String(error) });
    }
  }

  if (result.updated.length > 0) await env.STORE.put(META_KEY, JSON.stringify(current));
  return result;
}

/** Downloads the lists that are not in KV yet. */
export async function fetchMissingLists(env: WorkerEnv, ids: string[]): Promise<void> {
  const meta = await getListMeta(env);
  const missing = ids.filter((id) => !meta[id]);
  if (missing.length > 0) await refreshLists(env, missing);
}
