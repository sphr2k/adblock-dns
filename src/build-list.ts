const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z0-9-]{2,63}$/;
const HOSTS_SINKS = new Set(["0.0.0.0", "127.0.0.1", "::", "::1"]);
const NEVER_BLOCK = new Set(["localhost", "localhost.localdomain", "local", "broadcasthost", "0.0.0.0"]);

/** Reads a list of bare domains or a hosts file. */
export function parseList(text: string, format: string): Set<string> {
  const domains = new Set<string>();
  for (const raw of text.split("\n")) {
    let candidate = raw.replace(/#.*$/, "").trim().toLowerCase();
    if (format === "hosts") {
      const [address, host] = candidate.split(/\s+/);
      if (!HOSTS_SINKS.has(address!) || !host) continue;
      candidate = host;
    }
    candidate = candidate.replace(/^\*\./, "").replace(/\.$/, "");
    if (!NEVER_BLOCK.has(candidate) && DOMAIN_RE.test(candidate)) domains.add(candidate);
  }
  return domains;
}

/**
 * Removes "a.example.com" when "example.com" is present, since parents match subdomains. Sorts by code unit, the
 * order in which SortedDomainList searches.
 */
export function dropCoveredSubdomains(domains: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const domain of domains) {
    let covered = false;
    for (let i = domain.indexOf("."); i !== -1 && !covered; i = domain.indexOf(".", i + 1)) {
      covered = domains.has(domain.slice(i + 1));
    }
    if (!covered) out.push(domain);
  }
  return out.sort();
}
