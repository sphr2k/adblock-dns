import { describe, expect, it } from "vitest";
import { buildMobileConfig } from "../src/mobileconfig";

describe("buildMobileConfig", () => {
  it("produces a DoH profile with escaped values", () => {
    const xml = buildMobileConfig("https://dns.test/dns-query/a&b", "a&b", "dns.test");
    expect(xml).toContain("<string>com.apple.dnsSettings.managed</string>");
    expect(xml).toContain("<string>HTTPS</string>");
    expect(xml).toContain("https://dns.test/dns-query/a&amp;b");
    expect(xml).not.toContain("a&b<");
  });

  it("is scoped to the system, which macOS requires for DNS settings", () => {
    const xml = buildMobileConfig("https://dns.test/dns-query/abc123", "mac", "dns.test");
    expect(xml).toMatch(/<key>PayloadScope<\/key>\s*<string>System<\/string>/);
  });
});
