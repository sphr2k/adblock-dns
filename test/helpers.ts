import { exportJWK, generateKeyPair, SignJWT } from "jose";
import type { WorkerEnv } from "../src/env";

export const ISSUER = "https://team.cloudflareaccess.com";
const { privateKey, publicKey } = await generateKeyPair("RS256");
export const jwks = JSON.stringify({ keys: [{ ...(await exportJWK(publicKey)), kid: "1", alg: "RS256" }] });

/** What Access sends after a login. */
export const signToken = (audience = "dashboard", issuer = ISSUER, expires = "1h", key: CryptoKey = privateKey) =>
  new SignJWT({})
    .setProtectedHeader({ alg: "RS256", kid: "1" })
    .setAudience(audience)
    .setIssuer(issuer)
    .setExpirationTime(expires)
    .sign(key);

/** In-memory stand-in for the parts of KVNamespace the Worker uses. */
export class MemoryKV {
  data = new Map<string, string>();
  puts = 0;

  async get(key: string, options?: unknown): Promise<unknown> {
    const value = this.data.get(key);
    if (value === undefined) return null;
    const type = typeof options === "string" ? options : (options as { type?: string } | undefined)?.type;
    return type === "json" ? JSON.parse(value) : value;
  }

  async put(key: string, value: string | Uint8Array): Promise<void> {
    this.puts++;
    this.data.set(key, typeof value === "string" ? value : new TextDecoder().decode(value));
  }
}

/** Collects what the Worker logs, and answers each SQL query with `data`. */
class MemoryAnalytics {
  points: unknown[] = [];
  requests: { query: string; params: unknown }[] = [];
  data: unknown[] = [];

  writeDataPoint(point: unknown): void {
    this.points.push(point);
  }

  async query(request: { query: string; params: unknown }) {
    this.requests.push(request);
    return { data: this.data };
  }
}

type TestEnv = WorkerEnv & { STORE: MemoryKV; QUERIES: MemoryAnalytics; ANALYTICS: MemoryAnalytics };

export function makeEnv(overrides: Partial<WorkerEnv> = {}): TestEnv {
  return {
    STORE: new MemoryKV(),
    QUERIES: new MemoryAnalytics(),
    ANALYTICS: new MemoryAnalytics(),
    ACCESS_AUD: "dashboard",
    ACCESS_ISSUER: ISSUER,
    ...overrides,
  } as unknown as TestEnv;
}
