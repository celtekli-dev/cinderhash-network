import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { isValidAppDomain } from "@shared/app-domains";
import { noopLog, type LogFn } from "./types";

/**
 * System-wide mode on Windows: Name Resolution Policy Table (NRPT) rules send
 * ONLY the listed app domains to the local DNS server. Every other name keeps
 * using the machine's normal DNS, untouched; adapter settings are never changed.
 */

/** DisplayName of every rule we create. Only rules carrying it are ever changed or removed. */
export const NRPT_TAG = "CinderhashNetwork";
/** The only name server our rules point at: the app's local DNS server (IPv4 loopback only). */
export const NRPT_NAME_SERVER = "127.0.0.1";
/** Upper bound for one rule set: 13 preset domains plus 100 custom ones fit. */
export const MAX_RULE_DOMAINS = 128;
/**
 * Adapter DNS lists the previous design (adapter DNS switch) wrote. Only used
 * to undo them once (see LegacyStateFile).
 */
export const LEGACY_ADAPTER_DNS = { ipv4: "127.0.0.1,1.1.1.1", ipv6: "::1,2606:4700:4700::1111" } as const;

/** One NRPT rule as Windows reports it (Get-DnsClientNrptRule, local rules). */
export interface NrptRule {
  /** Rule id, e.g. "{6A78D8D1-...}". */
  id: string;
  /** ".example.com" = names under example.com; "example.com" = that name itself. */
  namespaces: string[];
  nameServers: string[];
  displayName: string;
  comment: string;
}

export interface NrptTable {
  rules: NrptRule[];
  /** Group Policy NRPT rules exist: Windows then ignores every local rule, ours included. */
  policyRulesPresent: boolean;
  /** Some adapter still uses exactly the DNS servers the previous design set. */
  legacyAdapterDns: boolean;
}

export interface NrptApplyRequest {
  /** Domains our rules must cover afterwards (each also covers its subdomains); [] = remove ours. */
  domains: string[];
  /** Also put adapter DNS lists left by the previous design back to automatic. */
  resetLegacyDns: boolean;
}

/** Abstracts Windows so the rule logic can be tested with a fake. */
export interface NrptBackend {
  /** The local rule table. Needs no elevation. */
  read(): Promise<NrptTable>;
  /**
   * One elevated step (one administrator prompt): removes every rule tagged as
   * ours, adds rules for `domains`, flushes the DNS cache. Throws
   * ElevationDeclinedError when the prompt is refused (then nothing changed).
   */
  apply(request: NrptApplyRequest): Promise<void>;
}

export class ElevationDeclinedError extends Error {
  override name = "ElevationDeclinedError";
}

export type NrptErrorReason =
  /** Group Policy rules make local rules ineffective; nothing was changed. */
  | "group-policy"
  /** The domain list cannot be turned into rules. */
  | "invalid"
  /** The elevated helper failed or rejected the request. */
  | "failed"
  /** Windows reports a different rule set than requested afterwards. */
  | "not-applied";

export class NrptError extends Error {
  override name = "NrptError";
  readonly reason: NrptErrorReason;

  constructor(message: string, reason: NrptErrorReason) {
    super(message);
    this.reason = reason;
  }
}

export const isOurRule = (rule: NrptRule): boolean => rule.displayName === NRPT_TAG;

/** Every namespace a rule set for these domains holds: ".d" for the subdomains and "d" for the name itself. */
export function namespacesFor(domains: readonly string[]): string[] {
  return domains.flatMap((domain) => [`.${domain}`, domain]);
}

function ourNamespaces(table: NrptTable): string[] {
  return table.rules.filter(isOurRule).flatMap((rule) => rule.namespaces.map((ns) => ns.toLowerCase()));
}

/** Domains our installed rules cover; null = none of ours installed. */
export function ourDomains(table: NrptTable): string[] | null {
  const ours = table.rules.filter(isOurRule);
  if (ours.length === 0) return null;
  const domains = new Set<string>();
  for (const namespace of ourNamespaces(table)) {
    const domain = namespace.replace(/^\./, "");
    if (domain !== "") domains.add(domain);
  }
  return [...domains];
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return a.length === b.length && left.size === right.size && [...left].every((value) => right.has(value));
}

/** Throws unless every domain is a normalized app domain and the list fits one rule set. */
export function checkRuleDomains(domains: readonly string[]): string[] {
  const list = [...new Set(domains)];
  if (list.length > MAX_RULE_DOMAINS) throw new NrptError("Too many domains for the rule set", "invalid");
  if (list.some((domain) => !isValidAppDomain(domain)))
    throw new NrptError("Invalid domain in the rule set", "invalid");
  return list;
}

// ----- persisted state -----

const nrptStateSchema = z.object({
  version: z.literal(2),
  /** The list the rules were (being) built from. */
  domains: z.array(z.string()),
  savedAt: z.number(),
});

export type NrptState = z.infer<typeof nrptStateSchema>;

/**
 * "Our rules may be installed, built from this list." Written before the
 * elevated step and removed after a verified removal, so a crash in between is
 * noticed at the next start without running PowerShell every time.
 */
export interface NrptStateStore {
  /** null when nothing is saved; throws when the file exists but is unreadable. */
  load(): Promise<NrptState | null>;
  save(state: NrptState): Promise<void>;
  clear(): Promise<void>;
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

export class JsonFileNrptStateStore implements NrptStateStore {
  readonly #path: string;

  constructor(path: string) {
    this.#path = path;
  }

  async load(): Promise<NrptState | null> {
    let text: string;
    try {
      text = await readFile(this.#path, "utf8");
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    return nrptStateSchema.parse(JSON.parse(text));
  }

  async save(state: NrptState): Promise<void> {
    await mkdir(dirname(this.#path), { recursive: true });
    const temp = `${this.#path}.tmp`;
    await writeFile(temp, JSON.stringify(state, null, 2), "utf8");
    await rename(temp, this.#path);
  }

  async clear(): Promise<void> {
    await rm(this.#path, { force: true });
  }
}

/**
 * The adapter snapshot an earlier build wrote (system-dns-state.json). Its
 * content is not used any more: when an adapter still has that build's exact
 * DNS lists, the next elevated step resets them to automatic, then the file goes.
 */
export interface LegacyStateFile {
  exists(): Promise<boolean>;
  remove(): Promise<void>;
}

export class LegacyDnsStateFile implements LegacyStateFile {
  readonly #path: string;

  constructor(path: string) {
    this.#path = path;
  }

  async exists(): Promise<boolean> {
    try {
      await stat(this.#path);
      return true;
    } catch (error) {
      return !isMissing(error);
    }
  }

  async remove(): Promise<void> {
    await rm(this.#path, { force: true });
  }
}

const NO_LEGACY: LegacyStateFile = { exists: () => Promise.resolve(false), remove: () => Promise.resolve() };

export interface NrptControllerOptions {
  log?: LogFn;
  legacy?: LegacyStateFile;
}

/**
 * Keeps the app's NRPT rules equal to a domain list. Each change is one
 * elevated step; reading needs no rights. Only rules tagged NRPT_TAG are touched.
 */
export class NrptController {
  readonly #backend: NrptBackend;
  readonly #store: NrptStateStore;
  readonly #log: LogFn;
  readonly #legacy: LegacyStateFile;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(backend: NrptBackend, store: NrptStateStore, options: NrptControllerOptions = {}) {
    this.#backend = backend;
    this.#store = store;
    this.#log = options.log ?? noopLog;
    this.#legacy = options.legacy ?? NO_LEGACY;
  }

  /**
   * Makes our rules cover exactly `domains` (one prompt; none when they already
   * do). [] removes them. Returns the list now applied.
   */
  apply(domains: readonly string[]): Promise<string[]> {
    return this.#serialize(async () => {
      const list = checkRuleDomains(domains);
      await this.#sync(list);
      return list;
    });
  }

  /** Removes our rules (and the earlier build's adapter DNS). "nothing" = nothing to undo, no prompt. */
  remove(): Promise<"removed" | "nothing"> {
    return this.#serialize(async () => ((await this.#sync([])) ? "removed" : "nothing"));
  }

  /** Domains our installed rules cover (null = none), read from Windows. No prompt. */
  installed(): Promise<string[] | null> {
    return this.#serialize(async () => {
      const table = await this.#backend.read();
      await this.#legacyPending(table);
      const domains = ourDomains(table);
      if (domains === null) await this.#store.clear();
      else {
        const saved = await this.#loadSafely();
        if (!saved || !sameSet(saved.domains, domains)) await this.#store.save(stateFor(domains));
      }
      return domains;
    });
  }

  /** A state file of ours (a corrupt one counts) or the earlier build's exists. Cheap, no PowerShell. */
  hasState(): Promise<boolean> {
    return this.#serialize(async () => {
      if (await this.#legacy.exists()) return true;
      try {
        return (await this.#store.load()) !== null;
      } catch {
        return true;
      }
    });
  }

  /** true = something was changed (one elevated step ran). */
  async #sync(list: string[]): Promise<boolean> {
    const table = await this.#backend.read();
    const legacy = await this.#legacyPending(table);
    const wanted = namespacesFor(list);
    const current = ourNamespaces(table);
    if (!legacy && sameSet(current, wanted)) {
      if (list.length === 0) await this.#store.clear();
      else await this.#store.save(stateFor(list));
      return false;
    }
    // Local rules would be ignored; fail before asking for administrator rights.
    if (list.length > 0 && table.policyRulesPresent) {
      throw new NrptError("Group Policy name-resolution rules override local rules", "group-policy");
    }

    const previous = await this.#loadSafely();
    if (list.length > 0) await this.#store.save(stateFor(list));
    try {
      await this.#backend.apply({ domains: list, resetLegacyDns: legacy });
    } catch (error) {
      if (error instanceof ElevationDeclinedError && list.length > 0) {
        // Nothing was changed: the journal goes back to what Windows still has.
        const installed = ourDomains(table);
        if (previous) await this.#store.save(previous);
        else if (installed) await this.#store.save(stateFor(installed));
        else await this.#store.clear();
      }
      throw error;
    }

    const after = await this.#backend.read();
    if (!sameSet(ourNamespaces(after), wanted)) {
      // The journal stays: the next start or removal reads Windows again.
      throw new NrptError("Windows reports a different rule set", "not-applied");
    }
    if (legacy) await this.#legacy.remove();
    if (list.length === 0) {
      await this.#store.clear();
      if (current.length > 0) this.#log("info", "NAME_RULES_REMOVED");
    } else {
      this.#log("success", "NAME_RULES_SET", String(list.length));
    }
    return true;
  }

  /** The earlier build's snapshot matters only while an adapter still has its DNS lists. */
  async #legacyPending(table: NrptTable): Promise<boolean> {
    if (!(await this.#legacy.exists())) return false;
    if (table.legacyAdapterDns) return true;
    await this.#legacy.remove();
    return false;
  }

  async #loadSafely(): Promise<NrptState | null> {
    try {
      return await this.#store.load();
    } catch {
      return null;
    }
  }

  #serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task, task);
    this.#queue = run.catch(() => undefined);
    return run;
  }
}

function stateFor(domains: readonly string[]): NrptState {
  return { version: 2, domains: [...domains], savedAt: Date.now() };
}
