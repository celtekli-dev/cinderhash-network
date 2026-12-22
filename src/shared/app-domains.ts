/**
 * App domain list for system-wide mode: the names Windows sends to the local
 * DNS server (through name-resolution rules) and that are redirected to the
 * local SNI forwarder while connected. Shared by the main process (which
 * enforces it) and the renderer (which gives instant validation feedback).
 * Pure TypeScript, no Node or DOM APIs.
 */

export type AppPresetId = "discord" | "roblox";

export const APP_PRESET_IDS: readonly AppPresetId[] = ["discord", "roblox"];

/** Each entry also covers all of its subdomains (matching is on label boundaries). */
export const APP_PRESETS: Readonly<Record<AppPresetId, readonly string[]>> = {
  discord: [
    "discord.com",
    "discord.gg",
    "discordapp.com",
    "discordapp.net",
    "discord.media",
    "discordcdn.com",
    "discord.dev",
    "discord.new",
    "discord.gift",
    "discordstatus.com",
    "dis.gd",
  ],
  roblox: ["roblox.com", "rbxcdn.com"],
};

export const MAX_CUSTOM_DOMAINS = 100;
const MAX_NAME_LENGTH = 253;

export type DomainProblem = "empty" | "invalid" | "ip" | "single-label" | "local" | "too-long";

export type DomainCheck = { ok: true; domain: string } | { ok: false; problem: DomainProblem };

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_LIKE = /^\d+(?:\.\d+){0,3}$/;

/** Names that only exist on a local network or are reserved; redirecting them makes no sense. */
const LOCAL_SUFFIXES = [
  "localhost",
  "local",
  "lan",
  "home",
  "home.arpa",
  "internal",
  "intranet",
  "corp",
  "localdomain",
  "invalid",
  "test",
  "example",
  "arpa",
];

function isLocal(name: string): boolean {
  return LOCAL_SUFFIXES.some((suffix) => name === suffix || name.endsWith(`.${suffix}`));
}

/**
 * Accepts what people paste ("https://www.roblox.com/home", "*.example.com",
 * "Example.COM.") and returns the bare, lowercased hostname, or why it was refused.
 */
export function normalizeAppDomain(input: string): DomainCheck {
  let name = input.trim().toLowerCase();
  if (name === "") return { ok: false, problem: "empty" };
  name = name.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  name = name.split(/[/?#]/, 1)[0] ?? "";
  if (name.includes("@")) return { ok: false, problem: "invalid" };
  if (name.startsWith("[") || (name.match(/:/g) ?? []).length > 1) return { ok: false, problem: "ip" };
  name = name.replace(/:\d{1,5}$/, "");
  name = name.replace(/^\*\./, "").replace(/\.$/, "");
  if (name === "") return { ok: false, problem: "empty" };
  if (name.length > MAX_NAME_LENGTH) return { ok: false, problem: "too-long" };
  if (IPV4_LIKE.test(name)) return { ok: false, problem: "ip" };
  const labels = name.split(".");
  if (!labels.every((label) => LABEL.test(label))) return { ok: false, problem: "invalid" };
  if (labels.length < 2) return { ok: false, problem: "single-label" };
  // An all-numeric top-level label is never a real TLD (and would make "1.2.3.4"-like names possible).
  if (/^\d+$/.test(labels[labels.length - 1] ?? "")) return { ok: false, problem: "ip" };
  if (isLocal(name)) return { ok: false, problem: "local" };
  return { ok: true, domain: name };
}

/** True when the value is already in normalized form and acceptable. */
export function isValidAppDomain(value: string): boolean {
  const check = normalizeAppDomain(value);
  return check.ok && check.domain === value;
}

export interface AppDomainSelection {
  presets: Readonly<Record<AppPresetId, boolean>>;
  customDomains: readonly string[];
}

/** Enabled presets plus valid custom domains, deduplicated, in a stable order. */
export function appDomainList(selection: AppDomainSelection): string[] {
  const names = new Set<string>();
  for (const id of APP_PRESET_IDS) {
    if (selection.presets[id]) for (const domain of APP_PRESETS[id]) names.add(domain);
  }
  for (const domain of selection.customDomains) {
    if (isValidAppDomain(domain)) names.add(domain);
  }
  return [...names];
}

/**
 * Hosts known to need their SNI split, so the engine never falls back to an
 * untouched hello for them: every preset (whether or not it is routed
 * system-wide; being blocked is a property of the site) plus the user's own
 * valid domains.
 */
export function splitRequiredDomains(customDomains: readonly string[]): string[] {
  const names = new Set<string>();
  for (const id of APP_PRESET_IDS) for (const domain of APP_PRESETS[id]) names.add(domain);
  for (const domain of customDomains) if (isValidAppDomain(domain)) names.add(domain);
  return [...names];
}

/** True when the (normalized) hostname is one of the domains or a subdomain of one, on label boundaries. */
export function isCoveredBy(hostname: string, domains: Iterable<string>): boolean {
  for (const domain of domains) {
    if (hostname === domain || hostname.endsWith(`.${domain}`)) return true;
  }
  return false;
}

/** Same domains, order and duplicates ignored. */
export function sameDomainSet(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((domain) => right.has(domain));
}

/**
 * With the mode on: the list in the settings differs from what the Windows
 * rules cover, so it needs to be applied (one administrator prompt).
 */
export function hasPendingDomains(
  enabled: boolean,
  appliedDomains: readonly string[],
  selection: AppDomainSelection,
): boolean {
  return enabled && !sameDomainSet(appliedDomains, appDomainList(selection));
}
