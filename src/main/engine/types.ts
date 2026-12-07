import type { LogCode, LogLevel, ProfileId } from "@shared/ipc";

/** A concrete bypass profile (everything except "auto"). */
export type BypassProfile = Exclude<ProfileId, "auto">;

export const BYPASS_PROFILES: readonly BypassProfile[] = ["light", "balanced", "aggressive"];

export type LogFn = (level: LogLevel, code: LogCode, detail?: string) => void;

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

/** Anything that can turn a hostname into connectable addresses. */
export interface Resolver {
  resolve(hostname: string): Promise<ResolvedAddress[]>;
}

export const noopLog: LogFn = () => undefined;
