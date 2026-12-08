import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DiscordUpdateEndpoint,
  isRelayEndpoint,
  nodeTextFiles,
  parseSettings,
  serializeSettings,
  UPDATE_ENDPOINT_KEY,
  type TextFiles,
} from "../src/main/discord-update-endpoint";

const APPDATA = "C:\\Users\\u\\AppData\\Roaming";
const STATE = "C:\\state\\discord-updater.json";
const URL_A = "http://127.0.0.1:18970/";
const URL_B = "http://127.0.0.1:50123/";

/** Discord writes JSON.stringify(settings, null, 2) without a final newline. */
const DISCORD_FILE = JSON.stringify(
  { BACKGROUND_COLOR: "#121214", chromiumSwitches: {}, IS_MAXIMIZED: false, WINDOW_BOUNDS: { x: 1, y: 2 } },
  null,
  2,
);

class MemoryFiles implements TextFiles {
  readonly files = new Map<string, string>();
  readonly ops: string[] = [];
  failWrites = 0;

  read(path: string): Promise<string | null> {
    return Promise.resolve(this.files.get(path) ?? null);
  }

  writeAtomic(path: string, text: string): Promise<void> {
    if (this.failWrites > 0) {
      this.failWrites--;
      return Promise.reject(Object.assign(new Error("EBUSY"), { code: "EBUSY" }));
    }
    this.ops.push(`write ${path}`);
    this.files.set(path, text);
    return Promise.resolve();
  }

  remove(path: string): Promise<void> {
    this.ops.push(`remove ${path}`);
    this.files.delete(path);
    return Promise.resolve();
  }
}

function setup() {
  const files = new MemoryFiles();
  const endpoint = new DiscordUpdateEndpoint({ appData: APPDATA, statePath: STATE, files });
  const path = (dir: string): string => join(APPDATA, dir, "settings.json");
  const value = (dir: string): unknown => {
    const text = files.files.get(path(dir));
    return text === undefined
      ? undefined
      : (JSON.parse(text.replace(/^\uFEFF/, "")) as Record<string, unknown>)[UPDATE_ENDPOINT_KEY];
  };
  return { files, endpoint, path, value };
}

describe("Discord settings format", () => {
  it("keeps indentation, line endings, BOM and the final newline", () => {
    for (const text of [
      DISCORD_FILE,
      '{\r\n\t"a": 1,\r\n\t"b": [\r\n\t\t1\r\n\t]\r\n}\r\n',
      '\uFEFF{\n    "a": "x"\n}\n',
      '{"a":1,"b":{"c":true}}',
    ]) {
      const document = parseSettings(text);
      expect(document).not.toBeNull();
      if (document) expect(serializeSettings(document)).toBe(text);
    }
  });

  it("refuses anything that is not a JSON object", () => {
    for (const text of ["", "{", "[]", "null", "42", '"x"']) expect(parseSettings(text), text).toBeNull();
  });

  it("recognizes only relay URLs", () => {
    expect(isRelayEndpoint(URL_A)).toBe(true);
    expect(isRelayEndpoint("https://updates.discord.com/")).toBe(false);
    expect(isRelayEndpoint("http://127.0.0.1:18970/x")).toBe(false);
    expect(isRelayEndpoint(null)).toBe(false);
  });
});

describe("DiscordUpdateEndpoint", () => {
  it("adds the key, journals first, and restores the file byte for byte", async () => {
    const { files, endpoint, path, value } = setup();
    files.files.set(path("discord"), DISCORD_FILE);
    expect(await endpoint.set(URL_A)).toEqual(["stable"]);
    expect(value("discord")).toBe(URL_A);
    // Every other key and the layout stay; the new key goes last.
    const written = files.files.get(path("discord")) ?? "";
    expect(written.startsWith(DISCORD_FILE.slice(0, -2))).toBe(true);
    expect(written.endsWith(`  "${UPDATE_ENDPOINT_KEY}": "${URL_A}"\n}`)).toBe(true);
    expect(files.ops).toEqual([`write ${STATE}`, `write ${path("discord")}`]);
    expect(await endpoint.hasState()).toBe(true);

    expect(await endpoint.restore()).toEqual(["stable"]);
    expect(files.files.get(path("discord"))).toBe(DISCORD_FILE);
    expect(files.files.has(STATE)).toBe(false);
    expect(await endpoint.hasState()).toBe(false);
  });

  it("puts an existing value back", async () => {
    const { files, endpoint, path, value } = setup();
    const own = "https://updates.example.test/";
    files.files.set(path("discord"), JSON.stringify({ [UPDATE_ENDPOINT_KEY]: own, a: 1 }, null, 2));
    await endpoint.set(URL_A);
    expect(value("discord")).toBe(URL_A);
    await endpoint.restore();
    expect(value("discord")).toBe(own);
  });

  it("handles all three variants and skips missing or unreadable files untouched", async () => {
    const { files, endpoint, path, value } = setup();
    files.files.set(path("discord"), DISCORD_FILE);
    files.files.set(path("discordptb"), "{}");
    files.files.set(path("discordcanary"), "{ not json");
    expect(await endpoint.set(URL_A)).toEqual(["stable", "ptb"]);
    expect(value("discordptb")).toBe(URL_A);
    expect(files.files.get(path("discordcanary"))).toBe("{ not json");
    expect(files.ops.filter((op) => op.includes("discordcanary"))).toEqual([]);
    expect(await endpoint.restore()).toEqual(["stable", "ptb"]);
    expect(files.files.get(path("discordptb"))).toBe("{}");
  });

  it("leaves a non-string value alone", async () => {
    const { files, endpoint, path } = setup();
    const text = JSON.stringify({ [UPDATE_ENDPOINT_KEY]: false });
    files.files.set(path("discord"), text);
    expect(await endpoint.set(URL_A)).toEqual([]);
    expect(files.files.get(path("discord"))).toBe(text);
    expect(files.files.has(STATE)).toBe(false);
  });

  it("is idempotent and keeps the original value across a port change", async () => {
    const { files, endpoint, path, value } = setup();
    files.files.set(path("discord"), DISCORD_FILE);
    await endpoint.set(URL_A);
    const writes = files.ops.length;
    await endpoint.set(URL_A);
    expect(files.ops.filter((op) => op.includes("settings.json")).length).toBe(1);
    expect(files.ops.length).toBe(writes + 1); // only the journal again
    await endpoint.set(URL_B);
    expect(value("discord")).toBe(URL_B);
    await endpoint.restore();
    expect(files.files.get(path("discord"))).toBe(DISCORD_FILE);
  });

  it("does not undo a change someone else made in the meantime", async () => {
    const { files, endpoint, path, value } = setup();
    files.files.set(path("discord"), DISCORD_FILE);
    await endpoint.set(URL_A);
    const theirs = JSON.stringify({ [UPDATE_ENDPOINT_KEY]: "https://mine.example.test/" }, null, 2);
    files.files.set(path("discord"), theirs);
    expect(await endpoint.restore()).toEqual([]);
    expect(value("discord")).toBe("https://mine.example.test/");
    expect(files.files.has(STATE)).toBe(false);
  });

  it("recovers after a restart from the journal, and from the URL shape when the journal is gone", async () => {
    const first = setup();
    first.files.files.set(first.path("discord"), DISCORD_FILE);
    await first.endpoint.set(URL_A);
    // A new process (crash, restart) with the same files.
    const second = new DiscordUpdateEndpoint({ appData: APPDATA, statePath: STATE, files: first.files });
    expect(await second.hasState()).toBe(true);
    expect(await second.restore()).toEqual(["stable"]);
    expect(first.files.files.get(first.path("discord"))).toBe(DISCORD_FILE);

    // No journal (lost state file): a relay URL of ours is still taken out, nothing else is.
    const lost = setup();
    lost.files.files.set(lost.path("discord"), JSON.stringify({ a: 1, [UPDATE_ENDPOINT_KEY]: URL_B }, null, 2));
    lost.files.files.set(lost.path("discordptb"), JSON.stringify({ [UPDATE_ENDPOINT_KEY]: "https://x.example.test/" }));
    expect(await lost.endpoint.hasState()).toBe(false);
    expect(await lost.endpoint.restore()).toEqual(["stable"]);
    expect(lost.value("discord")).toBeUndefined();
    expect(lost.value("discordptb")).toBe("https://x.example.test/");
  });

  it("treats an earlier relay URL found without a journal as not the user's", async () => {
    const { files, endpoint, path, value } = setup();
    files.files.set(path("discord"), JSON.stringify({ [UPDATE_ENDPOINT_KEY]: URL_B }, null, 2));
    await endpoint.set(URL_A);
    await endpoint.restore();
    expect(value("discord")).toBeUndefined();
  });

  it("keeps the journal when a restore fails, so it is retried", async () => {
    const { files, endpoint, path } = setup();
    files.files.set(path("discord"), DISCORD_FILE);
    await endpoint.set(URL_A);
    files.failWrites = 1;
    await expect(endpoint.restore()).rejects.toThrow("EBUSY");
    expect(await endpoint.hasState()).toBe(true);
    expect(await endpoint.restore()).toEqual(["stable"]);
    expect(files.files.get(path("discord"))).toBe(DISCORD_FILE);
  });

  it("only ever writes a relay URL", async () => {
    const { endpoint } = setup();
    await expect(endpoint.set("https://evil.example/")).rejects.toThrow(RangeError);
  });
});

describe("nodeTextFiles", () => {
  let dir = "";
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = "";
  });

  it("reads missing files as null and replaces files atomically", async () => {
    dir = await mkdtemp(join(tmpdir(), "cinderhash-discord-"));
    const path = join(dir, "discord", "settings.json");
    expect(await nodeTextFiles.read(path)).toBeNull();
    await nodeTextFiles.writeAtomic(path, "{}");
    await writeFile(join(dir, "other.txt"), "x");
    await nodeTextFiles.writeAtomic(path, '{"a":1}');
    expect(await readFile(path, "utf8")).toBe('{"a":1}');
    await nodeTextFiles.remove(path);
    expect(await nodeTextFiles.read(path)).toBeNull();
  });
});
