import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";

/**
 * Points Discord's desktop updater at the local update relay (see
 * engine/update-relay.ts) through the NEW_UPDATE_ENDPOINT key of Discord's own
 * settings.json, and puts back what was there before.
 *
 * - Every other key, the key order and the file's formatting are kept; the
 *   file is replaced atomically.
 * - A missing or unparsable settings.json is never touched (Discord creates it
 *   on its first run).
 * - What each install had before (a string, or no key) is journaled in our own
 *   state file BEFORE Discord's file changes, so a crash can always be undone.
 * - Restoring only touches a value that is still exactly what we wrote.
 *
 * Discord itself reads the key once, at start, and refuses to save its
 * settings when the file changed on disk since it read it (Settings.save()
 * compares the mtime). So a change made while Discord runs survives Discord's
 * exit, and it takes effect at Discord's next start.
 */

export type DiscordVariant = "stable" | "ptb" | "canary";

/** Folders under %APPDATA% holding each variant's settings.json. */
export const DISCORD_SETTINGS_DIRS: Readonly<Record<DiscordVariant, string>> = {
  stable: "discord",
  ptb: "discordptb",
  canary: "discordcanary",
};

export const UPDATE_ENDPOINT_KEY = "NEW_UPDATE_ENDPOINT";

/** Our journal, in the app's userData directory. */
export const DISCORD_UPDATER_STATE_FILE = "discord-updater.json";

/** The shape of a relay URL this app writes (used to recognize one left without a journal). */
const RELAY_URL = /^http:\/\/127\.0\.0\.1:\d{1,5}\/$/;

export function isRelayEndpoint(value: unknown): boolean {
  return typeof value === "string" && RELAY_URL.test(value);
}

/** File access, injectable for tests. */
export interface TextFiles {
  /** null when the file does not exist. */
  read(path: string): Promise<string | null>;
  writeAtomic(path: string, text: string): Promise<void>;
  remove(path: string): Promise<void>;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");
}

function isTransient(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error.code === "EPERM" || error.code === "EBUSY");
}

export const nodeTextFiles: TextFiles = {
  async read(path) {
    try {
      return await readFile(path, "utf8");
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  },
  async writeAtomic(path, text) {
    await mkdir(dirname(path), { recursive: true });
    const temp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(temp, text, "utf8");
    // Antivirus scanners or Discord reading the file can hold it for a moment.
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temp, path);
        return;
      } catch (error) {
        if (attempt >= 4 || !isTransient(error)) {
          await rm(temp, { force: true });
          throw error;
        }
        await sleep(100 * (attempt + 1));
      }
    }
  },
  async remove(path) {
    await rm(path, { force: true });
  },
};

interface SettingsStyle {
  bom: boolean;
  indent: string;
  eol: "\n" | "\r\n";
  finalNewline: boolean;
}

export interface SettingsDocument {
  data: Record<string, unknown>;
  style: SettingsStyle;
}

/** null = not a JSON object (then the file is left alone). */
export function parseSettings(text: string): SettingsDocument | null {
  const bom = text.startsWith("﻿");
  const body = bom ? text.slice(1) : text;
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return null;
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) return null;
  const multiline = body.trimEnd().includes("\n");
  const indent = multiline ? (/\n([ \t]+)"/.exec(body)?.[1] ?? "  ") : "";
  return {
    data: data as Record<string, unknown>,
    style: { bom, indent, eol: body.includes("\r\n") ? "\r\n" : "\n", finalNewline: /\n$/.test(body) },
  };
}

/** Same indentation, line endings, final newline and BOM as the original; key order kept. */
export function serializeSettings(document: SettingsDocument): string {
  const { data, style } = document;
  let text = JSON.stringify(data, null, style.indent === "" ? undefined : style.indent);
  // JSON.stringify escapes newlines inside strings, so every "\n" here is layout.
  if (style.eol === "\r\n") text = text.replace(/\n/g, "\r\n");
  if (style.finalNewline) text += style.eol;
  return style.bom ? `﻿${text}` : text;
}

const journalSchema = z.object({
  version: z.literal(1),
  entries: z.array(
    z.object({
      variant: z.enum(["stable", "ptb", "canary"]),
      /** The install's value before us; null = the key was absent. */
      previous: z.string().nullable(),
      /** What we wrote. */
      value: z.string(),
    }),
  ),
});

type Journal = z.infer<typeof journalSchema>;
type JournalEntry = Journal["entries"][number];

export interface DiscordUpdateEndpointOptions {
  /** %APPDATA% */
  appData: string;
  /** Our journal (in the app's userData directory). */
  statePath: string;
  files?: TextFiles;
}

export class DiscordUpdateEndpoint {
  readonly #appData: string;
  readonly #statePath: string;
  readonly #files: TextFiles;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(options: DiscordUpdateEndpointOptions) {
    this.#appData = options.appData;
    this.#statePath = options.statePath;
    this.#files = options.files ?? nodeTextFiles;
  }

  settingsPath(variant: DiscordVariant): string {
    return join(this.#appData, DISCORD_SETTINGS_DIRS[variant], "settings.json");
  }

  /** True while some Discord install may still point at the relay. */
  hasState(): Promise<boolean> {
    return this.#serialize(async () => (await this.#loadJournal()) !== null);
  }

  /**
   * Points every installed variant at `url`. Returns the variants that now
   * point at it (already pointing counts). Idempotent.
   */
  set(url: string): Promise<DiscordVariant[]> {
    if (!isRelayEndpoint(url)) return Promise.reject(new RangeError("Not a relay URL"));
    return this.#serialize(async () => {
      const journal = (await this.#loadJournal()) ?? { version: 1 as const, entries: [] };
      const entries = new Map(journal.entries.map((entry) => [entry.variant, entry]));
      const writes: Array<{ path: string; document: SettingsDocument }> = [];
      const routed: DiscordVariant[] = [];

      for (const variant of Object.keys(DISCORD_SETTINGS_DIRS) as DiscordVariant[]) {
        const path = this.settingsPath(variant);
        const text = await this.#files.read(path);
        const document = text === null ? null : parseSettings(text);
        if (!document) continue;
        const raw = document.data[UPDATE_ENDPOINT_KEY];
        const current = typeof raw === "string" ? raw : undefined;
        if (raw !== undefined && current === undefined) continue; // not a string: not ours to interpret
        const known = entries.get(variant);
        if (current === url) {
          if (!known) entries.set(variant, { variant, previous: null, value: url });
          routed.push(variant);
          continue;
        }
        // A value we wrote earlier (another port, or a lost journal) is not the user's.
        const previous = known && current === known.value ? known.previous : isRelayEndpoint(current) ? null : current;
        entries.set(variant, { variant, previous: previous ?? null, value: url });
        document.data[UPDATE_ENDPOINT_KEY] = url;
        writes.push({ path, document });
        routed.push(variant);
      }

      if (entries.size > 0) await this.#saveJournal({ version: 1, entries: [...entries.values()] });
      for (const { path, document } of writes) await this.#files.writeAtomic(path, serializeSettings(document));
      return routed;
    });
  }

  /**
   * Puts back what each install had before. Also clears a relay URL of ours
   * found without a journal entry (a crash between the two writes, or a lost
   * state file). Returns the variants that were changed.
   */
  restore(): Promise<DiscordVariant[]> {
    return this.#serialize(async () => {
      const journal = await this.#loadJournal();
      const entries = new Map<DiscordVariant, JournalEntry>((journal?.entries ?? []).map((e) => [e.variant, e]));
      const restored: DiscordVariant[] = [];
      const failed: JournalEntry[] = [];
      let lastError: unknown = null;

      for (const variant of Object.keys(DISCORD_SETTINGS_DIRS) as DiscordVariant[]) {
        const entry = entries.get(variant);
        try {
          if (await this.#restoreOne(variant, entry)) restored.push(variant);
        } catch (error) {
          lastError = error;
          if (entry) failed.push(entry);
        }
      }

      if (failed.length > 0) {
        await this.#saveJournal({ version: 1, entries: failed });
        throw lastError instanceof Error ? lastError : new Error("Could not restore Discord's settings");
      }
      if (journal) await this.#files.remove(this.#statePath);
      return restored;
    });
  }

  async #restoreOne(variant: DiscordVariant, entry: JournalEntry | undefined): Promise<boolean> {
    const path = this.settingsPath(variant);
    const text = await this.#files.read(path);
    const document = text === null ? null : parseSettings(text);
    if (!document) return false;
    const current = document.data[UPDATE_ENDPOINT_KEY];
    // Someone (the user, Discord) changed it since: theirs now.
    if (entry ? current !== entry.value : !isRelayEndpoint(current)) return false;
    const previous = entry?.previous ?? null;
    if (previous === null) {
      document.data = Object.fromEntries(Object.entries(document.data).filter(([key]) => key !== UPDATE_ENDPOINT_KEY));
    } else {
      document.data[UPDATE_ENDPOINT_KEY] = previous;
    }
    await this.#files.writeAtomic(path, serializeSettings(document));
    return true;
  }

  async #loadJournal(): Promise<Journal | null> {
    const text = await this.#files.read(this.#statePath);
    if (text === null) return null;
    try {
      return journalSchema.parse(JSON.parse(text));
    } catch {
      // Unreadable: restore() still clears relay URLs by their shape.
      return { version: 1, entries: [] };
    }
  }

  async #saveJournal(journal: Journal): Promise<void> {
    await this.#files.writeAtomic(this.#statePath, JSON.stringify(journal, null, 2));
  }

  #serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task, task);
    this.#queue = run.catch(() => undefined);
    return run;
  }
}

export function createDiscordUpdateEndpoint(appData: string, userData: string): DiscordUpdateEndpoint {
  return new DiscordUpdateEndpoint({ appData, statePath: join(userData, DISCORD_UPDATER_STATE_FILE) });
}
