import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { DEFAULT_SETTINGS, type Settings } from "@shared/ipc";

const profileSchema = z.enum(["auto", "light", "balanced", "aggressive"]);
const dnsProviderSchema = z.enum(["cloudflare", "google", "quad9", "adguard"]);
const languageSchema = z.enum(["tr", "en"]);

export const settingsSchema = z.object({
  profile: profileSchema,
  dnsProvider: dnsProviderSchema,
  autoConnect: z.boolean(),
  launchAtStartup: z.boolean(),
  minimizeToTray: z.boolean(),
  soundEnabled: z.boolean(),
  soundVolume: z.number().min(0).max(1),
  language: languageSchema,
  onboardingDone: z.boolean(),
}) satisfies z.ZodType<Settings>;

/** What the renderer may send: any subset of known keys, nothing else. */
export const settingsPatchSchema = settingsSchema.partial().strict();

/** Field-by-field recovery: one bad value falls back to its default instead of wiping everything. */
const lenientSettingsSchema = z.object({
  profile: profileSchema.catch(DEFAULT_SETTINGS.profile),
  dnsProvider: dnsProviderSchema.catch(DEFAULT_SETTINGS.dnsProvider),
  autoConnect: z.boolean().catch(DEFAULT_SETTINGS.autoConnect),
  launchAtStartup: z.boolean().catch(DEFAULT_SETTINGS.launchAtStartup),
  minimizeToTray: z.boolean().catch(DEFAULT_SETTINGS.minimizeToTray),
  soundEnabled: z.boolean().catch(DEFAULT_SETTINGS.soundEnabled),
  soundVolume: z.number().min(0).max(1).catch(DEFAULT_SETTINGS.soundVolume),
  language: languageSchema.catch(DEFAULT_SETTINGS.language),
  onboardingDone: z.boolean().catch(DEFAULT_SETTINGS.onboardingDone),
});

export function parseStoredSettings(raw: unknown): Settings {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ...DEFAULT_SETTINGS };
  return lenientSettingsSchema.parse(raw);
}

export function loadSettingsSync(path: string): Settings {
  try {
    return parseStoredSettings(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return { ...DEFAULT_SETTINGS };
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
    return { ...this.#settings };
  }

  /** Validates, persists atomically and returns the full new settings. */
  async update(patch: Partial<Settings>): Promise<Settings> {
    const next = settingsSchema.parse({ ...this.#settings, ...settingsPatchSchema.parse(patch) });
    this.#settings = next;
    const write = this.#writes.then(() => this.#write(next));
    this.#writes = write.catch(() => undefined);
    await write;
    return { ...next };
  }

  async #write(settings: Settings): Promise<void> {
    await mkdir(dirname(this.#path), { recursive: true });
    const temp = `${this.#path}.tmp`;
    await writeFile(temp, JSON.stringify(settings, null, 2), "utf8");
    await rename(temp, this.#path);
  }
}
