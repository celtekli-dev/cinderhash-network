import type { DiagnosticResult, DiagnosticTarget, ProfileId } from "@shared/ipc";
import type { ProbeFn } from "./profile-prober";
import { probeTls } from "./tls-probe";
import { BYPASS_PROFILES, type BypassProfile, type Resolver } from "./types";

export const DIAGNOSTIC_TARGETS: readonly DiagnosticTarget[] = [
  { id: "discord", label: "Discord", host: "discord.com" },
  { id: "discord-gateway", label: "Discord Gateway", host: "gateway.discord.gg" },
  { id: "discord-cdn", label: "Discord CDN", host: "cdn.discordapp.com" },
  { id: "roblox", label: "Roblox", host: "www.roblox.com" },
  { id: "wattpad", label: "Wattpad", host: "www.wattpad.com" },
  { id: "control", label: "Cloudflare", host: "www.cloudflare.com" },
];

export interface DiagnosticsOptions {
  resolver: Resolver;
  /** "auto" tries each profile in order until one works for that target. */
  profile: ProfileId;
  targets?: readonly DiagnosticTarget[];
  probe?: ProbeFn;
  timeoutMs?: number;
}

export async function runDiagnostics(options: DiagnosticsOptions): Promise<DiagnosticResult[]> {
  const { resolver, profile, targets = DIAGNOSTIC_TARGETS, probe = probeTls, timeoutMs = 6000 } = options;
  const profiles: readonly BypassProfile[] = profile === "auto" ? BYPASS_PROFILES : [profile];

  return Promise.all(
    targets.map(async (target): Promise<DiagnosticResult> => {
      const directPromise = probe({ host: target.host, profile: null, timeoutMs });
      let viaEngine = false;
      let latencyMs: number | null = null;
      for (const candidate of profiles) {
        const result = await probe({ host: target.host, profile: candidate, resolver, timeoutMs });
        if (result.ok) {
          viaEngine = true;
          latencyMs = result.handshakeMs;
          break;
        }
      }
      const direct = await directPromise;
      return { target: { ...target }, direct: direct.ok, viaEngine, latencyMs };
    }),
  );
}
