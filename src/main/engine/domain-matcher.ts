/**
 * Suffix matcher on label boundaries: "discord.com" matches "discord.com" and
 * "cdn.discord.com", never "notdiscord.com". Lookups walk the parent names of
 * the query, so the cost does not grow with the length of the list.
 */
export class DomainMatcher {
  readonly #suffixes: ReadonlySet<string>;

  constructor(domains: Iterable<string>) {
    const set = new Set<string>();
    for (const domain of domains) {
      const name = normalize(domain);
      if (name) set.add(name);
    }
    this.#suffixes = set;
  }

  get size(): number {
    return this.#suffixes.size;
  }

  /** The listed suffix that covers `hostname`, or null. */
  match(hostname: string): string | null {
    let name = normalize(hostname);
    while (name) {
      if (this.#suffixes.has(name)) return name;
      const dot = name.indexOf(".");
      if (dot === -1) return null;
      name = name.slice(dot + 1);
    }
    return null;
  }

  matches(hostname: string): boolean {
    return this.match(hostname) !== null;
  }
}

function normalize(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/\.$/, "");
}
