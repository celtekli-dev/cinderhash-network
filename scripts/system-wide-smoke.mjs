#!/usr/bin/env node
/**
 * Real-network smoke test for system-wide mode, run under plain Node.
 * It NEVER changes Windows (no name-resolution rules, no DNS or proxy setting)
 * and needs no admin rights: it starts the local DNS server and the SNI
 * forwarder on real ports (alternates when one is busy), points nslookup/curl
 * at them explicitly, fetches Discord's update manifest through the update
 * relay, and only READS the NRPT at the end.
 *
 *   node scripts/system-wide-smoke.mjs
 *   CH_HOLD=120 node scripts/system-wide-smoke.mjs   # stay connected 120 s before step 4
 */
import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "vite";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DNS_PORTS = [53, 5353, 15353];
const FORWARDER_PORTS = [443, 8443, 18443];

/** Bundles src/main/engine for Node (it has no Electron imports). */
async function load(entry, name) {
  const outDir = join(root, "node_modules", ".cache", "cinderhash-system-wide-smoke");
  await mkdir(outDir, { recursive: true });
  await build({
    configFile: false,
    logLevel: "warn",
    root,
    resolve: { alias: { "@shared": join(root, "src", "shared") } },
    ssr: { noExternal: true },
    build: {
      ssr: entry,
      outDir,
      emptyOutDir: false,
      target: "node22",
      minify: false,
      rolldownOptions: { output: { format: "es", entryFileNames: name } },
    },
  });
  return import(pathToFileURL(join(outDir, name)).href);
}

function run(file, args, timeout = 30_000) {
  return new Promise((resolvePromise) => {
    execFile(file, args, { windowsHide: true, timeout }, (error, stdout, stderr) => {
      resolvePromise({ code: error?.code ?? 0, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

async function nslookup(name, port) {
  const args = port === 53 ? [name, "127.0.0.1"] : [`-port=${port}`, name, "127.0.0.1"];
  const result = await run("nslookup.exe", args);
  // Drop the "Server:" block (nslookup first resolves the server's own name).
  const lines = `${result.stdout}\n${result.stderr}`
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "" && !/authoritative|yetkili/i.test(line));
  const answerStart = lines.findIndex((line, i) => i > 1 && /^(Name|Ad|Ad[ıi]):?/i.test(line.trim()));
  const shown = answerStart === -1 ? lines : lines.slice(answerStart);
  return { command: `nslookup ${args.join(" ")}`, output: shown.map((line) => `    ${line}`).join("\n") };
}

async function curlThrough(host, path, forwarder) {
  const args = [
    "-sS",
    "-o",
    "NUL",
    "--max-time",
    "15",
    "-w",
    "%{http_code} %{remote_ip}:%{remote_port} %{time_total}s",
  ];
  if (forwarder) {
    args.push(
      ...(forwarder.port === 443
        ? ["--resolve", `${host}:443:${forwarder.host}`]
        : ["--connect-to", `${host}:443:${forwarder.host}:${forwarder.port}`]),
    );
  }
  args.push(`https://${host}${path}`);
  const result = await run("curl.exe", args, 20_000);
  return {
    // The output and format switches are left out of the printed command for readability.
    command: `curl ${args.slice(args.indexOf("-w") + 2).join(" ")}`,
    result: result.stdout || "000",
    error: result.code === 0 ? "" : result.stderr.split(/\r?\n/).pop(),
  };
}

const engineModule = await load(join(root, "src", "main", "engine", "index.ts"), "engine.mjs");
const domainsModule = await load(join(root, "src", "shared", "app-domains.ts"), "app-domains.mjs");
const { Engine, LogBook, FORWARDER_HOST, WindowsNrptBackend, NRPT_TAG } = engineModule;
const domains = domainsModule.appDomainList({ presets: { discord: true, roblox: true }, customDomains: [] });

console.log("\nCinderhash system-wide smoke test. Nothing in Windows is changed (NRPT, DNS, proxy).\n");

let engine = null;
let log = null;
let chosen = null;
search: for (const dnsPort of DNS_PORTS) {
  for (const tlsPort of FORWARDER_PORTS) {
    log = new LogBook();
    const book = log;
    engine = new Engine({
      systemProxy: null,
      preferredPort: 0,
      log: (level, code, detail) => book.add(level, code, detail),
      systemWideNetwork: { dnsPort, forwarderTlsPort: tlsPort, forwarderHttpPort: tlsPort === 443 ? 80 : null },
    });
    const started = await engine.startSystemWide({ domains, dnsProvider: "cloudflare" }, { requireForwarder: true });
    if (started.ok) {
      chosen = { dnsPort, tlsPort };
      break search;
    }
    console.log(`  ${started.errorCode} with DNS port ${dnsPort} / forwarder port ${tlsPort}, trying alternates`);
    if (started.errorCode === "DNS_PORT_UNAVAILABLE") continue search;
  }
}
if (!chosen || !engine) {
  console.log("No free port combination found.");
  process.exit(1);
}

console.log("0) Disconnected: listed names get their REAL address (apps keep working, unprotected)");
{
  const { command, output } = await nslookup("discord.com", chosen.dnsPort);
  console.log(`  $ ${command}\n${output}\n`);
}

const connectStarted = performance.now();
const connected = await engine.connect({ profile: "auto", dnsProvider: "cloudflare" });
const status = engine.getStatus();
const endpoints = engine.systemWideEndpoints;
console.log(
  `Engine: connect ${connected.ok ? "ok" : `FAILED (${connected.errorCode})`} in ${Math.round(performance.now() - connectStarted)} ms, profile ${status.activeProfile}`,
);
console.log(`DNS server: ${endpoints.dns.map((b) => `${b.address}:${b.port}`).join(", ")}`);
console.log(
  `Forwarder: ${endpoints.forwarder ? `${endpoints.forwarder.host} tls:${endpoints.forwarder.tls} http:${endpoints.forwarder.http ?? "-"}` : "NOT RUNNING"}`,
);
console.log(`Update relay: ${endpoints.updateRelay ?? "NOT RUNNING"}`);
console.log(`App domains: ${domains.join(", ")}\n`);

const forwarder = { host: FORWARDER_HOST, port: chosen.tlsPort };
console.log("1) Connected: listed names point at the forwarder, others are relayed");
for (const name of ["discord.com", "updates.discord.com", "example.com"]) {
  const { command, output } = await nslookup(name, chosen.dnsPort);
  console.log(`  $ ${command}\n${output}`);
}

console.log("\n2) HTTPS through the forwarder (real servers, first flight fragmented)");
const rows = [];
for (const [host, path] of [
  ["discord.com", "/"],
  ["updates.discord.com", "/"],
  ["gateway.discord.gg", "/"],
  ["www.roblox.com", "/"],
]) {
  const direct = await curlThrough(host, path, null);
  const via = await curlThrough(host, path, forwarder);
  rows.push({
    host,
    direct: direct.result + (direct.error ? ` (${direct.error})` : ""),
    viaForwarder: via.result + (via.error ? ` (${via.error})` : ""),
  });
  console.log(`  $ ${via.command}\n    -> ${via.result}${via.error ? ` ${via.error}` : ""}`);
}

console.log("\n3) A name that is not on the list must be refused (no open relay)");
const refused = await curlThrough("example.com", "/", forwarder);
console.log(`  $ ${refused.command}\n    -> ${refused.result}${refused.error ? ` ${refused.error}` : ""}`);

console.log("\n3b) Discord's updater path: the update relay (TLS 1.3 upstream, manifest URLs rewritten)");
if (endpoints.updateRelay) {
  const relay = endpoints.updateRelay;
  const manifestUrl = `${relay}distributions/app/manifests/latest?channel=stable&platform=win&arch=x64`;
  const started = performance.now();
  const response = await fetch(manifestUrl);
  const text = await response.text();
  const rewritten = text.split(`${relay}_dl/`).length - 1;
  const leftHttps = (text.match(/https:\/\//g) ?? []).length;
  let keys = "-";
  try {
    keys = Object.keys(JSON.parse(text)).join(", ");
  } catch {
    keys = "(not JSON)";
  }
  console.log(`  GET ${manifestUrl}`);
  console.log(
    `    -> ${response.status}, ${text.length} B in ${Math.round(performance.now() - started)} ms, ` +
      `${rewritten} URLs now on the relay, ${leftHttps} https:// left; keys: ${keys}`,
  );
  const first = /"(http:\/\/127\.0\.0\.1:\d+\/_dl\/[^"]+)"/.exec(text)?.[1];
  if (first) {
    const head = await fetch(first, { method: "HEAD" });
    console.log(`  HEAD ${first}\n    -> ${head.status}, content-length ${head.headers.get("content-length") ?? "?"}`);
  }
  const foreign = await fetch(`${relay}_dl/example.com/`);
  console.log(`  GET ${relay}_dl/example.com/  (not allowed)\n    -> ${foreign.status}`);
}

console.log(
  "\nSummary (direct = curl with this machine's own resolver; with the app's NRPT rules installed, listed names reach the forwarder that way too):",
);
console.table(rows);
const stats = engine.getStatus().stats;
console.log(
  `Forwarder+relay+proxy stats: ${stats.totalConnections} connections, ${stats.bytesUp} B up, ${stats.bytesDown} B down`,
);
console.log(
  `Log: ${log
    .list()
    .map((e) => `${e.code}${e.detail ? `(${e.detail})` : ""}`)
    .join(" -> ")}`,
);

if (process.env.CH_HOLD) {
  console.log(`\nHolding the connection for ${process.env.CH_HOLD} s (CH_HOLD)...`);
  await new Promise((resolvePromise) => setTimeout(resolvePromise, Number(process.env.CH_HOLD) * 1000));
}
await engine.disconnect();
console.log("\n4) Disconnected again: back to real addresses");
{
  const { command, output } = await nslookup("discord.com", chosen.dnsPort);
  console.log(`  $ ${command}\n${output}`);
}
await engine.stopSystemWide();
console.log("\nStopped. Ports released.");

if (process.platform === "win32") {
  console.log("\n5) NRPT on this machine (read-only, no administrator rights)");
  const table = await new WindowsNrptBackend({ workDir: join(root, "node_modules", ".cache") }).read();
  const ours = table.rules.filter((rule) => rule.displayName === NRPT_TAG);
  console.log(
    `  local rules: ${table.rules.length}, ours (${NRPT_TAG}): ${ours.length}, ` +
      `Group Policy rules present: ${table.policyRulesPresent}, old adapter DNS left: ${table.legacyAdapterDns}`,
  );
}
