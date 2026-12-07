#!/usr/bin/env node
/**
 * Real-network smoke test for the engine, run under plain Node.
 * It NEVER touches the Windows proxy settings (systemProxy: null): traffic only
 * goes through the engine when curl is pointed at it explicitly with -x.
 *
 *   node scripts/engine-smoke.mjs [--runs 3] [--host discord.com ...]
 */
import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { build } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { values } = parseArgs({
  options: {
    runs: { type: "string", default: "3" },
    host: { type: "string", multiple: true },
  },
});
const runs = Math.max(1, Number(values.runs) || 3);
const targets = values.host ?? [
  "discord.com",
  "gateway.discord.gg",
  "cdn.discordapp.com",
  "www.cloudflare.com",
  "www.google.com",
];

/** Bundles src/main/engine for Node (it has no Electron imports). */
async function loadEngine() {
  const outDir = join(root, "node_modules", ".cache", "cinderhash-smoke");
  await mkdir(outDir, { recursive: true });
  await build({
    configFile: false,
    logLevel: "warn",
    root,
    resolve: { alias: { "@shared": join(root, "src", "shared") } },
    ssr: { noExternal: true },
    build: {
      ssr: join(root, "src", "main", "engine", "index.ts"),
      outDir,
      emptyOutDir: true,
      target: "node22",
      minify: false,
      rolldownOptions: { output: { format: "es", entryFileNames: "engine.mjs" } },
    },
  });
  return import(pathToFileURL(join(outDir, "engine.mjs")).href);
}

function curl(url, proxyPort) {
  const args = [
    "-sS",
    "-o",
    "NUL",
    "--max-time",
    "15",
    "-w",
    "%{http_code} %{time_connect} %{time_appconnect} %{time_total}",
  ];
  if (proxyPort) args.push("-x", `http://127.0.0.1:${proxyPort}`);
  args.push(url);
  return new Promise((resolvePromise) => {
    execFile("curl.exe", args, { windowsHide: true, timeout: 20_000 }, (error, stdout, stderr) => {
      const [code, connect, tls, total] = stdout.trim().split(" ");
      resolvePromise({
        code: code ?? "000",
        tls: Number(tls ?? 0),
        total: Number(total ?? 0),
        error: error ? (stderr.trim().split("\n").pop() ?? error.message) : null,
      });
    });
  });
}

function median(numbers) {
  const sorted = [...numbers].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? NaN;
}

async function measure(host, proxyPort) {
  const results = [];
  for (let i = 0; i < runs; i++) results.push(await curl(`https://${host}/`, proxyPort));
  const ok = results.filter((r) => r.code !== "000");
  return {
    codes: [...new Set(results.map((r) => r.code))].join("/"),
    okRuns: `${ok.length}/${runs}`,
    medianTotal: ok.length ? median(ok.map((r) => r.total)).toFixed(3) : "-",
    error: results.find((r) => r.error)?.error ?? "",
  };
}

const engineModule = await loadEngine();
const { Engine, LogBook, DohResolver, DOH_PROVIDERS } = engineModule;

console.log(`\nCinderhash engine smoke test — ${runs} run(s) per cell, system proxy untouched.\n`);

// 1) DoH providers vs. the system resolver.
console.log("DNS (discord.com):");
const { lookup } = await import("node:dns/promises");
try {
  const system = await lookup("discord.com", { all: true });
  console.log(`  system      -> ${system.map((a) => a.address).join(", ")}`);
} catch (error) {
  console.log(`  system      -> FAILED (${error.code ?? error.message})`);
}
for (const provider of Object.keys(DOH_PROVIDERS)) {
  const resolver = new DohResolver({ provider, timeoutMs: 4000 });
  const started = performance.now();
  try {
    const addresses = await resolver.resolve("discord.com");
    console.log(
      `  ${provider.padEnd(11)} -> ${addresses.map((a) => a.address).join(", ")} (${Math.round(performance.now() - started)} ms)`,
    );
  } catch (error) {
    console.log(`  ${provider.padEnd(11)} -> FAILED (${error.message})`);
  } finally {
    resolver.close();
  }
}

// 2) Direct baseline.
const rows = [];
for (const host of targets) rows.push({ mode: "direct", host, ...(await measure(host, null)) });

// 3) Through the engine, once per profile (plus auto).
for (const profile of ["light", "balanced", "aggressive", "auto"]) {
  const log = new LogBook();
  const engine = new Engine({
    systemProxy: null,
    preferredPort: 0,
    log: (level, code, detail) => log.add(level, code, detail),
  });
  const started = performance.now();
  const result = await engine.connect({ profile, dnsProvider: "cloudflare" });
  const connectMs = Math.round(performance.now() - started);
  const status = engine.getStatus();
  if (!result.ok) {
    rows.push({ mode: profile, host: "(connect)", codes: "-", okRuns: "-", medianTotal: "-", error: result.errorCode });
    await engine.disconnect();
    continue;
  }
  const label = profile === "auto" ? `auto→${status.activeProfile}` : profile;
  console.log(`\n[${label}] connected on port ${status.port} in ${connectMs} ms`);
  for (const host of targets) rows.push({ mode: label, host, ...(await measure(host, status.port)) });
  const stats = engine.getStatus().stats;
  console.log(`  stats: ${stats.totalConnections} connections, ${stats.bytesUp} B up, ${stats.bytesDown} B down`);
  const logLines = log.list().map((e) => `${e.code}${e.detail ? `(${e.detail})` : ""}`);
  console.log(`  log: ${logLines.join(" → ")}`);
  await engine.disconnect();
}

console.log("\nResults (HTTP code, successful runs, median total seconds):");
console.table(rows);
