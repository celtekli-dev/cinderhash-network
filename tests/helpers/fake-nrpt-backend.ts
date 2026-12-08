import {
  ElevationDeclinedError,
  isOurRule,
  NRPT_NAME_SERVER,
  NRPT_TAG,
  type LegacyStateFile,
  type NrptApplyRequest,
  type NrptBackend,
  type NrptRule,
  type NrptState,
  type NrptStateStore,
  type NrptTable,
} from "../../src/main/engine/nrpt-rules";

/** In-memory NRPT with the elevated script's semantics: remove rules tagged ours, add one dotted + one exact rule. */
export class FakeNrptBackend implements NrptBackend {
  rules: NrptRule[] = [];
  policyRulesPresent = false;
  legacyAdapterDns = false;
  declineElevation = false;
  /** Pretend Windows accepted the call but kept nothing (exercises verification). */
  ignoreWrites = false;
  readonly applyCalls: NrptApplyRequest[] = [];
  reads = 0;
  #nextId = 1;

  read(): Promise<NrptTable> {
    this.reads++;
    return Promise.resolve(structuredClone(this.table()));
  }

  table(): NrptTable {
    return { rules: this.rules, policyRulesPresent: this.policyRulesPresent, legacyAdapterDns: this.legacyAdapterDns };
  }

  apply(request: NrptApplyRequest): Promise<void> {
    this.applyCalls.push(structuredClone(request));
    if (this.declineElevation) return Promise.reject(new ElevationDeclinedError("declined"));
    if (this.ignoreWrites) return Promise.resolve();
    if (request.resetLegacyDns) this.legacyAdapterDns = false;
    this.rules = this.rules.filter((rule) => !isOurRule(rule));
    if (request.domains.length > 0) {
      this.rules.push(this.#rule(request.domains.map((domain) => `.${domain}`)));
      this.rules.push(this.#rule([...request.domains]));
    }
    return Promise.resolve();
  }

  /** A rule some other program (or the user) created. */
  addForeignRule(namespaces: string[], displayName = "", nameServers = ["10.0.0.1"]): void {
    this.rules.push({ id: this.#id(), namespaces, nameServers, displayName, comment: "" });
  }

  ourRules(): NrptRule[] {
    return this.rules.filter(isOurRule);
  }

  #id(): string {
    return `{00000000-0000-0000-0000-${String(this.#nextId++).padStart(12, "0")}}`;
  }

  #rule(namespaces: string[]): NrptRule {
    return { id: this.#id(), namespaces, nameServers: [NRPT_NAME_SERVER], displayName: NRPT_TAG, comment: "test" };
  }
}

export class MemoryNrptStateStore implements NrptStateStore {
  state: NrptState | null = null;
  corrupt = false;

  load(): Promise<NrptState | null> {
    if (this.corrupt) return Promise.reject(new Error("corrupt"));
    return Promise.resolve(this.state ? structuredClone(this.state) : null);
  }

  save(state: NrptState): Promise<void> {
    this.corrupt = false;
    this.state = structuredClone(state);
    return Promise.resolve();
  }

  clear(): Promise<void> {
    this.corrupt = false;
    this.state = null;
    return Promise.resolve();
  }
}

export class MemoryLegacyFile implements LegacyStateFile {
  present = false;

  exists(): Promise<boolean> {
    return Promise.resolve(this.present);
  }

  remove(): Promise<void> {
    this.present = false;
    return Promise.resolve();
  }
}
