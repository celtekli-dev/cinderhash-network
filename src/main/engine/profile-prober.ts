import { probeTls, type ProbeOptions, type ProbeResult } from "./tls-probe";
import { BYPASS_PROFILES, noopLog, type BypassProfile, type LogFn, type Resolver } from "./types";

/** Commonly blocked hosts used to decide which profile gets through. */
export const PROBE_HOSTS: readonly string[] = ["discord.com", "gateway.discord.gg"];

/** Neutral hosts that tell "no internet" apart from "everything blocked". */
export const CONTROL_HOSTS: readonly string[] = ["www.cloudflare.com", "www.google.com"];

export type ProbeFn = (options: ProbeOptions) => Promise<ProbeResult>;

export type ProfileSelection =
  { ok: true; profile: BypassProfile } | { ok: false; errorCode: "NO_WORKING_PROFILE" | "NO_INTERNET" };

export interface SelectProfileOptions {
  resolver: Resolver;
  log?: LogFn;
  probe?: ProbeFn;
  probeHosts?: readonly string[];
  controlHosts?: readonly string[];
  /** Tried first, e.g. the profile that worked last time in this session. */
  preferred?: BypassProfile | null;
  timeoutMs?: number;
  isCancelled?: () => boolean;
}

export async function hasInternet(
  probe: ProbeFn,
  controlHosts: readonly string[],
  timeoutMs: number,
): Promise<boolean> {
  const results = await Promise.all(controlHosts.map((host) => probe({ host, profile: null, timeoutMs })));
  return results.some((result) => result.ok);
}

/**
 * Tries light → balanced → aggressive and keeps the first profile with which
 * every probe host completes a verified TLS handshake and answers HTTP.
 */
export async function selectProfile(options: SelectProfileOptions): Promise<ProfileSelection> {
  const {
    resolver,
    log = noopLog,
    probe = probeTls,
    probeHosts = PROBE_HOSTS,
    controlHosts = CONTROL_HOSTS,
    preferred = null,
    timeoutMs = 6000,
    isCancelled = () => false,
  } = options;

  const order = preferred ? [preferred, ...BYPASS_PROFILES.filter((p) => p !== preferred)] : [...BYPASS_PROFILES];
  // Runs alongside the first probe so a dead network is detected without extra waiting.
  const internet = hasInternet(probe, controlHosts, timeoutMs);

  for (const profile of order) {
    if (isCancelled()) break;
    log("info", "PROFILE_PROBING", profile);
    const results = await Promise.all(
      probeHosts.map((host) => probe({ host, profile, resolver, timeoutMs, requireHttpResponse: true })),
    );
    if (results.every((result) => result.ok)) return { ok: true, profile };
  }
  return { ok: false, errorCode: (await internet) ? "NO_WORKING_PROFILE" : "NO_INTERNET" };
}
