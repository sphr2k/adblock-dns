import { matchesList, matchesSet } from "./domain-list";
import type { WorkerEnv } from "./env";
import { getList } from "./lists-store";
import type { Settings } from "./settings";

export type Verdict =
  | { blocked: false; reason: "allowlist"; rule: string }
  | { blocked: false; reason: null }
  | { blocked: true; reason: "denylist"; rule: string }
  | { blocked: true; reason: "blocklist"; rule: string; list: string };

const setCache = new WeakMap<string[], Set<string>>();
function asSet(values: string[]): Set<string> {
  let set = setCache.get(values);
  if (!set) {
    set = new Set(values);
    setCache.set(values, set);
  }
  return set;
}

/** Allowlist wins over everything, then the denylist, then enabled blocklists. */
export async function decide(env: WorkerEnv, domain: string, settings: Settings): Promise<Verdict> {
  const allowed = matchesSet(domain, asSet(settings.allow));
  if (allowed) return { blocked: false, reason: "allowlist", rule: allowed };

  const denied = matchesSet(domain, asSet(settings.deny));
  if (denied) return { blocked: true, reason: "denylist", rule: denied };

  for (const id of settings.lists) {
    const rule = matchesList(domain, await getList(env, id));
    if (rule) return { blocked: true, reason: "blocklist", rule, list: id };
  }
  return { blocked: false, reason: null };
}

/** Decides about a name and then about those that its answer redirects to. An allowed name may redirect anywhere. */
export async function decideAliases(env: WorkerEnv, aliases: string[], settings: Settings): Promise<Verdict> {
  for (const alias of aliases) {
    const verdict = await decide(env, alias, settings);
    if (verdict.reason) return verdict;
  }
  return { blocked: false, reason: null };
}
