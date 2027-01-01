import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The name is also the package name. The stack in the delivery repository owns the deployed bindings and the cron.
export default defineConfig({
  worker: {
    name: "adblock-dns",
    compatibilityDate: "2026-12-01",
    entrypoint,
    assets: { runWorkerFirst: ["/api/*", "/dns-query/*", "/apple.mobileconfig"] },
    // The path of a query is the key of a device. Invocation logs would contain it.
    observability: { enabled: false },
    env: {
      STORE: bindings.kv(),
      ACCESS_AUD: bindings.text(""),
      ACCESS_ISSUER: bindings.text(""),
      ASSETS: bindings.assets(),
    },
  },
});
