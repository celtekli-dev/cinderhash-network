import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { isValidAppDomain, MAX_CUSTOM_DOMAINS } from "@shared/app-domains";
import { DEFAULT_SETTINGS, type Settings, type SystemWideSettings } from "@shared/ipc";

const profileSchema = z.enum(["auto", "light", "balanced", "aggressive"]);
const dnsProviderSchema = z.enum(["cloudflare", "google", "quad9", "adguard"]);
const languageSchema = z.enum(["tr", "en"]);

const customDomainsSchema = z
  .array(z.string().max(253).refine(isValidAppDomain, "Invalid domain"))
  .max(MAX_CUSTOM_DOMAINS)
  .refine((list) => new Set(list).size === list.length, "Duplicate domain");

const systemWideSchema = z
  .object({
    enabled: z.boolean(),
    presets: z.object({ discord: z.boolean(), roblox: z.boolean() }).strict(),
    customDomains: customDomainsSchema,
  })
  .strict() satisfies z.ZodType<SystemWideSettings>;

const DEFAULT_SYSTEM_WIDE = DEFAULT_SETTINGS.systemWide;

/** Keeps the valid part of a stored list instead of dropping it all. */
function recoverDomains(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const valid = raw.filter((item): item is string => typeof item === "string" && isValidAppDomain(item));
  return [...new Set(valid)].slice(0, MAX_CUSTOM_DOMAINS);
}

const lenientSystemWideSchema = z
  .object({
    enabled: z.boolean().catch(DEFAULT_SYSTEM_WIDE.enabled),
    presets: z
      .object({
        discord: z.boolean().catch(DEFAULT_SYSTEM_WIDE.presets.discord),
        roblox: z.boolean().catch(DEFAULT_SYSTEM_WIDE.presets.roblox),
      })
      .catch({ ...DEFAULT_SYSTEM_WIDE.presets }),
    customDomains: z.unknown().transform(recoverDomains),
  })
  .catch(() => structuredClone(DEFAULT_SYSTEM_WIDE));

export const settingsSchema = z.object({
  profile: profileSchema,
  dnsProvider: dnsProviderSchema,
  autoConnect: z.boolean(),
  launchAtStartup: z.boolean(),
  openWindowAtStartup: z.boolean(),
  restartStuckDiscord: z.boolean(),
  minimizeToTray: z.boolean(),
  autoUpdate: z.boolean(),
  soundEnabled: z.boolean(),
  soundVolume: z.number().min(0).max(1),
  language: languageSchema,
  onboardingDone: z.boolean(),
  systemWide: systemWideSchema,
}) satisfies z.ZodType<Settings>;

/** What the renderer may send: any subset of known keys, nothing else. */
export const settingsPatchSchema = settingsSchema.partial().strict();

/** Field-by-field recovery: one bad value falls back to its default instead of wiping everything. */
const lenientSettingsSchema = z.object({
  profile: profileSchema.catch(DEFAULT_SETTINGS.profile),
  dnsProvider: dnsProviderSchema.catch(DEFAULT_SETTINGS.dnsProvider),
  autoConnect: z.boolean().catch(DEFAULT_SETTINGS.autoConnect),
  launchAtStartup: z.boolean().catch(DEFAULT_SETTINGS.launchAtStartup),
  // Settings files from before this option have no such key: undefined falls back to the default.
  openWindowAtStartup: z.boolean().catch(DEFAULT_SETTINGS.openWindowAtStartup),
  restartStuckDiscord: z.boolean().catch(DEFAULT_SETTINGS.restartStuckDiscord),
  minimizeToTray: z.boolean().catch(DEFAULT_SETTINGS.minimizeToTray),
  // Settings files from before automatic updates have no such key: undefined falls back to the default (on).
  autoUpdate: z.boolean().catch(DEFAULT_SETTINGS.autoUpdate),
  soundEnabled: z.boolean().catch(DEFAULT_SETTINGS.soundEnabled),
  soundVolume: z.number().min(0).max(1).catch(DEFAULT_SETTINGS.soundVolume),
  language: languageSchema.catch(DEFAULT_SETTINGS.language),
  onboardingDone: z.boolean().catch(DEFAULT_SETTINGS.onboardingDone),
  // Settings files from before system-wide mode have no such key: undefined falls back to the defaults.
  systemWide: lenientSystemWideSchema,
});

export function parseStoredSettings(raw: unknown): Settings {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return structuredClone(DEFAULT_SETTINGS);
  return lenientSettingsSchema.parse(raw);
}

export function loadSettingsSync(path: string): Settings {
  try {
    return parseStoredSettings(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

export class SettingsStore {
  readonly #path: string;
  #settings: Settings;
  #writes: Promise<unknown> = Promise.resolve();

  constructor(path: string) {
    this.#path = path;
    this.#settings = loadSettingsSync(path);
  }

  get(): Settings {
    return structuredClone(this.#settings);
  }

  /** Validates, persists atomically and returns the full new settings. */
  async update(patch: Partial<Settings>): Promise<Settings> {
    const next = settingsSchema.parse({ ...this.#settings, ...settingsPatchSchema.parse(patch) });
    this.#settings = next;
    const write = this.#writes.then(() => this.#write(next));
    this.#writes = write.catch(() => undefined);
    await write;
    return structuredClone(next);
  }

  async #write(settings: Settings): Promise<void> {
    await mkdir(dirname(this.#path), { recursive: true });
    const temp = `${this.#path}.tmp`;
    await writeFile(temp, JSON.stringify(settings, null, 2), "utf8");
    await rename(temp, this.#path);
  }
}
