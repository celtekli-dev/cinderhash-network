import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_WIDE_DNS } from "../src/main/engine/system-dns";
import {
  buildDnsRequest,
  checkRequestFile,
  compactScript,
  elevatedArgumentsFor,
  ENCODED_ELEVATED_SCRIPT,
  encodeArguments,
  isServerLiteral,
  parseAdapterOutput,
  splitServers,
  WindowsDnsBackend,
} from "../src/main/engine/windows-dns-backend";

// A GUID that belongs to no adapter: even a buggy 'check' run could not change anything real.
const NO_SUCH_ADAPTER = "{00000000-0000-4000-8000-0000c1d3a5e1}";
const encode = (value: unknown): string => Buffer.from(JSON.stringify(value), "utf8").toString("base64");

describe("windows-dns-backend helpers", () => {
  it("keeps the elevated command line well inside the ShellExecute budget", () => {
    const longPath = `C:\\Users\\${"a".repeat(40)}\\AppData\\Roaming\\Cinderhash Network\\dns-request-${"0".repeat(32)}.json`;
    const total = ENCODED_ELEVATED_SCRIPT.length + elevatedArgumentsFor(longPath, "f".repeat(64), "apply").length + 200;
    expect(total).toBeLessThan(16_000);
  });

  it("compacts scripts without touching their content", () => {
    expect(compactScript("  # comment\n\n  $a = 1\n\t$b = '# not a comment'\n")).toBe("$a = 1\n$b = '# not a comment'");
  });

  it("encodes -EncodedArguments as CLIXML with escaping", () => {
    const xml = Buffer.from(encodeArguments(["abc", '<&">']), "base64").toString("utf16le");
    expect(xml).toContain("<LST><S>abc</S><S>&lt;&amp;&quot;&gt;</S></LST>");
    expect(xml).toContain("System.Collections.ArrayList");
  });

  it("validates server literals like the elevated script does", () => {
    expect(isServerLiteral("127.0.0.1", "ipv4")).toBe(true);
    expect(isServerLiteral("1.2", "ipv4")).toBe(false);
    expect(isServerLiteral("256.1.1.1", "ipv4")).toBe(false);
    expect(isServerLiteral("::1", "ipv4")).toBe(false);
    expect(isServerLiteral("2606:4700:4700::1111", "ipv6")).toBe(true);
    expect(isServerLiteral("fe80::1%12", "ipv6")).toBe(true);
    expect(isServerLiteral("1.1.1.1", "ipv6")).toBe(false);
    expect(isServerLiteral("::1; calc", "ipv6")).toBe(false);
  });

  it("builds the request JSON and refuses anything the elevated script would reject", () => {
    const json = buildDnsRequest([{ guid: NO_SUCH_ADAPTER, index: 5, ipv4: [...SYSTEM_WIDE_DNS.ipv4], ipv6: [] }]);
    expect(JSON.parse(json)).toEqual({
      version: 1,
      changes: [{ guid: NO_SUCH_ADAPTER, index: 5, ipv4: "127.0.0.1,1.1.1.1", ipv6: "" }],
    });
    expect(() => buildDnsRequest([])).toThrow();
    expect(() => buildDnsRequest([{ guid: "nope", index: 5, ipv4: [] }])).toThrow();
    expect(() => buildDnsRequest([{ guid: NO_SUCH_ADAPTER, index: 0, ipv4: [] }])).toThrow();
    expect(() => buildDnsRequest([{ guid: NO_SUCH_ADAPTER, index: 5 }])).toThrow();
    expect(() => buildDnsRequest([{ guid: NO_SUCH_ADAPTER, index: 5, ipv4: ["1.1.1.1 & calc"] }])).toThrow();
    expect(() => buildDnsRequest([{ guid: NO_SUCH_ADAPTER, index: 5, ipv6: ["1.1.1.1"] }])).toThrow();
  });

  it("parses the read script output", () => {
    const adapters = parseAdapterOutput(
      encode([
        { guid: "{0FC8244E-AA66-4FD5-985A-DF0A00DEBB26}", index: 5, connected: true, ipv4: "", ipv6: "" },
        { guid: NO_SUCH_ADAPTER, index: 6, connected: false, ipv4: "9.9.9.9 149.112.112.112", ipv6: null },
        { guid: "not-a-guid", index: 7, connected: true, ipv4: "", ipv6: null },
      ]),
    );
    expect(adapters).toEqual([
      { guid: "{0FC8244E-AA66-4FD5-985A-DF0A00DEBB26}", index: 5, connected: true, ipv4: [], ipv6: [] },
      { guid: NO_SUCH_ADAPTER, index: 6, connected: false, ipv4: ["9.9.9.9", "149.112.112.112"], ipv6: null },
    ]);
    // PowerShell 5.1 can unwrap a single-element array.
    expect(
      parseAdapterOutput(
        encode({ guid: NO_SUCH_ADAPTER, index: 2, connected: true, ipv4: "1.1.1.1,8.8.8.8", ipv6: null }),
      ),
    ).toHaveLength(1);
    expect(splitServers("1.1.1.1, 8.8.8.8")).toEqual(["1.1.1.1", "8.8.8.8"]);
    expect(() => parseAdapterOutput(encode([{ guid: NO_SUCH_ADAPTER }]))).toThrow();
  });
});

// Read-only against the real machine: reads DNS settings and runs the elevated
// script's validation WITHOUT elevation in 'check' mode. Nothing is ever applied.
describe.runIf(process.platform === "win32")("windows-dns-backend on this machine (read-only)", () => {
  let dir = "";
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cinderhash-dns-check-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function requestFile(body: string, name = `dns-request-${"ab".repeat(16)}.json`) {
    const path = join(dir, name);
    await writeFile(path, body, "utf8");
    return { path, sha: createHash("sha256").update(body, "utf8").digest("hex") };
  }

  it("reads every physical adapter", async () => {
    const adapters = await new WindowsDnsBackend({ workDir: dir }).read();
    for (const adapter of adapters) {
      expect(adapter.guid).toMatch(/^\{[0-9a-f-]{36}\}$/i);
      expect(adapter.index).toBeGreaterThan(0);
    }
  }, 60_000);

  it("accepts a valid request and rejects tampered or malformed ones (check mode)", async () => {
    const valid = buildDnsRequest([{ guid: NO_SUCH_ADAPTER, index: 999, ipv4: ["127.0.0.1", "1.1.1.1"], ipv6: [] }]);
    const good = await requestFile(valid);
    expect(await checkRequestFile(good.path, good.sha)).toBe(0);
    // Hash of different content (file swapped after the prompt was built).
    expect(await checkRequestFile(good.path, createHash("sha256").update("other").digest("hex"))).toBe(2);
    // A literal the TypeScript side would never produce.
    const bad = await requestFile(
      JSON.stringify({ version: 1, changes: [{ guid: NO_SUCH_ADAPTER, index: 999, ipv4: "1.1.1.1;calc" }] }),
      `dns-request-${"cd".repeat(16)}.json`,
    );
    expect(await checkRequestFile(bad.path, bad.sha)).toBe(2);
    // Unexpected file name.
    const renamed = await requestFile(valid, "other.json");
    expect(await checkRequestFile(renamed.path, renamed.sha)).toBe(2);
  }, 120_000);
});
