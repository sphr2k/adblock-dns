import type { WorkerEnv } from "../src/env";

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

export function makeEnv(overrides: Partial<WorkerEnv> = {}): WorkerEnv & { STORE: MemoryKV } {
  return {
    STORE: new MemoryKV(),
    ADMIN_PASSWORD: "hunter2",
    ...overrides,
  } as unknown as WorkerEnv & { STORE: MemoryKV };
}

export const ctx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as unknown as ExecutionContext;
