import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { APP_PRESETS } from "@shared/app-domains";
import { isOurRule, MAX_RULE_DOMAINS, NRPT_NAME_SERVER, NRPT_TAG } from "../src/main/engine/nrpt-rules";
import {
  buildNrptRequest,
  checkRequestFile,
  compactScript,
  elevatedArgumentsFor,
  ENCODED_ELEVATED_SCRIPT,
  encodeArguments,
  parseNrptOutput,
  WindowsNrptBackend,
} from "../src/main/engine/windows-nrpt-backend";

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value), "utf8").toString("base64");
const decodedElevatedScript = Buffer.from(ENCODED_ELEVATED_SCRIPT, "base64").toString("utf16le");

describe("windows-nrpt-backend helpers", () => {
  it("keeps the elevated command line well inside the ShellExecute budget", () => {
    const longPath = `C:\\Users\\${"a".repeat(40)}\\AppData\\Roaming\\Cinderhash Network\\nrpt-request-${"0".repeat(32)}.json`;
    const total = ENCODED_ELEVATED_SCRIPT.length + elevatedArgumentsFor(longPath, "f".repeat(64), "apply").length + 200;
    expect(total).toBeLessThan(16_000);
  });

  it("hard-codes the tag and the loopback name server in the elevated script", () => {
    // The request carries only hostnames and a boolean; these two never come from outside.
    expect(decodedElevatedScript).toContain(`$tag = '${NRPT_TAG}'`);
    expect(decodedElevatedScript).toContain(`$server = '${NRPT_NAME_SERVER}'`);
    expect(decodedElevatedScript).toContain(`-gt ${String(MAX_RULE_DOMAINS)}`);
  });

  it("compacts scripts without touching their content", () => {
    expect(compactScript("  # comment\n\n  $a = 1\n\t$b = '# not a comment'\n")).toBe("$a = 1\n$b = '# not a comment'");
  });

  it("encodes -EncodedArguments as CLIXML with escaping", () => {
    const xml = Buffer.from(encodeArguments(["abc", '<&">']), "base64").toString("utf16le");
    expect(xml).toContain("<LST><S>abc</S><S>&lt;&amp;&quot;&gt;</S></LST>");
    expect(xml).toContain("System.Collections.ArrayList");
  });

  it("builds the request JSON and refuses anything the elevated script would reject", () => {
    expect(JSON.parse(buildNrptRequest({ domains: ["discord.com", "rbxcdn.com"], resetLegacyDns: false }))).toEqual({
      version: 2,
      domains: ["discord.com", "rbxcdn.com"],
      resetLegacyDns: false,
    });
    expect(JSON.parse(buildNrptRequest({ domains: [], resetLegacyDns: true }))).toMatchObject({ domains: [] });
    for (const bad of ["discord.com; calc", "Discord.com", ".discord.com", "localhost", "1.2.3.4", "a..b.com"]) {
      expect(() => buildNrptRequest({ domains: [bad], resetLegacyDns: false })).toThrow();
    }
    expect(() => buildNrptRequest({ domains: ["discord.com", "discord.com"], resetLegacyDns: false })).toThrow();
    const tooMany = Array.from({ length: MAX_RULE_DOMAINS + 1 }, (_, i) => `game${String(i)}.com`);
    expect(() => buildNrptRequest({ domains: tooMany, resetLegacyDns: false })).toThrow();
  });

  it("parses the read script output, including PowerShell's unwrapped one-element lists", () => {
    const table = parseNrptOutput(
      encode({
        rules: {
          id: "{6A78D8D1-231D-4D1E-BC23-FB593E11A53D}",
          namespaces: ".discord.com",
          nameServers: "127.0.0.1",
          displayName: NRPT_TAG,
          comment: "x",
        },
        policyRulesPresent: false,
        legacyAdapterDns: true,
      }),
    );
    expect(table.rules).toEqual([
      {
        id: "{6A78D8D1-231D-4D1E-BC23-FB593E11A53D}",
        namespaces: [".discord.com"],
        nameServers: ["127.0.0.1"],
        displayName: NRPT_TAG,
        comment: "x",
      },
    ]);
    expect(table.legacyAdapterDns).toBe(true);
    expect(parseNrptOutput(encode({ rules: [], policyRulesPresent: true, legacyAdapterDns: false })).rules).toEqual([]);
    expect(() => parseNrptOutput(encode({ rules: [] }))).toThrow();
  });
});

// Read-only against the real machine: reads the NRPT and runs the elevated
// script's validation WITHOUT elevation in 'check' mode. Nothing is ever applied.
describe.runIf(process.platform === "win32")("windows-nrpt-backend on this machine (read-only)", () => {
  let dir = "";
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cinderhash-nrpt-check-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function requestFile(body: string, name = `nrpt-request-${"ab".repeat(16)}.json`) {
    const path = join(dir, name);
    await writeFile(path, body, "utf8");
    return { path, sha: createHash("sha256").update(body, "utf8").digest("hex") };
  }

  it("reads the local rule table without administrator rights", async () => {
    const table = await new WindowsNrptBackend({ workDir: dir }).read();
    expect(typeof table.policyRulesPresent).toBe("boolean");
    for (const rule of table.rules) expect(rule.id).toMatch(/^\{[0-9a-f-]{36}\}$/i);
    // A dev machine must not carry leftovers of ours. Rules the installed app recorded are the
    // user's active system-wide mode, not leftovers.
    const recorded = existsSync(join(process.env.APPDATA ?? "", "Cinderhash Network", "system-wide-rules.json"));
    if (!recorded) expect(table.rules.filter(isOurRule)).toEqual([]);
  }, 60_000);

  it("accepts a valid request and rejects tampered or malformed ones (check mode)", async () => {
    const valid = buildNrptRequest({
      domains: [...APP_PRESETS.discord, ...APP_PRESETS.roblox],
      resetLegacyDns: false,
    });
    const good = await requestFile(valid);
    const empty = await requestFile(
      buildNrptRequest({ domains: [], resetLegacyDns: true }),
      `nrpt-request-${"f".repeat(32)}.json`,
    );
    // Hostnames the TypeScript side would never produce.
    const badDomains = ["discord.com\n", "a b.com", "DISCORD.COM", "1.2.3.4", "x.com'+(calc)+'"];
    // Missing list, non-boolean flag, old request version.
    const badBodies = [
      { version: 2, resetLegacyDns: false },
      { version: 2, domains: [], resetLegacyDns: "yes" },
      { version: 1, domains: [], resetLegacyDns: false },
    ];
    const bad = await Promise.all([
      ...badDomains.map((domain, index) =>
        requestFile(
          JSON.stringify({ version: 2, domains: [domain], resetLegacyDns: false }),
          `nrpt-request-${String(index).repeat(32)}.json`,
        ),
      ),
      ...badBodies.map((body, index) =>
        requestFile(JSON.stringify(body), `nrpt-request-${"e".repeat(31)}${String(index)}.json`),
      ),
      // Unexpected file name.
      requestFile(valid, "other.json"),
    ]);

    const [goodCode, emptyCode, swappedCode, ...badCodes] = await Promise.all([
      checkRequestFile(good.path, good.sha),
      checkRequestFile(empty.path, empty.sha),
      // Hash of different content (file swapped after the prompt was built).
      checkRequestFile(good.path, createHash("sha256").update("other").digest("hex")),
      ...bad.map((file) => checkRequestFile(file.path, file.sha)),
    ]);
    expect(goodCode).toBe(0);
    expect(emptyCode).toBe(0);
    expect(swappedCode).toBe(2);
    expect(badCodes).toEqual(bad.map(() => 2));
  }, 180_000);
});
