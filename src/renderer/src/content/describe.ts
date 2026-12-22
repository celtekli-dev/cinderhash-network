/**
 * Code → text mapping (pure functions, no React). Unknown codes are shown
 * raw, never swallowed.
 */
import type { EngineErrorCode, LogCode, LogEntry, ProfileId, SystemWideErrorCode } from "@shared/ipc";
import { LOG_CODES, SYSTEM_WIDE_ERROR_CODES } from "@shared/ipc";
import type { Messages } from "./messages/tr";

const ENGINE_ERROR_CODES: readonly EngineErrorCode[] = [
  "PORT_UNAVAILABLE",
  "SYSTEM_PROXY_FAILED",
  "NO_WORKING_PROFILE",
  "NO_INTERNET",
  "UNKNOWN",
];

const PROFILE_IDS: readonly ProfileId[] = ["auto", "light", "balanced", "aggressive"];

export function isEngineErrorCode(code: string): code is EngineErrorCode {
  return (ENGINE_ERROR_CODES as readonly string[]).includes(code);
}

/** Every code with its own localized text: engine errors plus system-wide mode errors. */
function isKnownErrorCode(code: string): code is EngineErrorCode | SystemWideErrorCode {
  return isEngineErrorCode(code) || (SYSTEM_WIDE_ERROR_CODES as readonly string[]).includes(code);
}

function isLogCode(code: string): code is LogCode {
  return (LOG_CODES as readonly string[]).includes(code);
}

function isProfileId(value: string): value is ProfileId {
  return (PROFILE_IDS as readonly string[]).includes(value);
}

/** Special local code for "the call itself failed" (IPC rejected). */
export const CALL_FAILED = "CALL_FAILED";

/** Full, friendly sentence for an error code. */
export function describeError(t: Messages, code: string | null | undefined): string {
  if (!code || code === CALL_FAILED) return t.common.actionFailed;
  if (isKnownErrorCode(code)) return t.errors[code];
  return t.common.errorCode(code);
}

/** Short label for an error code (used inside log lines). */
export function errorTitle(t: Messages, code: string): string {
  return isKnownErrorCode(code) ? t.errorTitles[code] : code;
}

export function profileName(t: Messages, id: string): string {
  return isProfileId(id) ? t.profile.names[id] : id;
}

export function describeLog(t: Messages, entry: LogEntry): string {
  const detail = entry.detail ?? "";
  if (!isLogCode(entry.code)) {
    return detail ? `${entry.code} · ${detail}` : entry.code;
  }
  const render: (detail: string) => string = t.logs[entry.code];
  switch (entry.code) {
    case "PROFILE_PROBING":
    case "PROFILE_SELECTED":
    case "FIRST_FLIGHT_FALLBACK":
      return render(profileName(t, detail));
    case "ENGINE_ERROR":
      return render(errorTitle(t, detail || "UNKNOWN"));
    case "PROXY_LISTENING":
    case "DNS_SERVER_LISTENING":
    case "FORWARDER_LISTENING":
    case "UPDATE_RELAY_LISTENING":
    case "NAME_RULES_SET":
    case "DISCORD_UPDATER_ROUTED":
    case "APP_UPDATE_AVAILABLE":
    case "APP_UPDATE_READY":
      return render(detail || "?");
    case "APP_UPDATE_FAILED":
      return render(detail);
    case "STALE_STATE_RECOVERED":
      return render(detail);
    default:
      return detail ? `${render(detail)} · ${detail}` : render(detail);
  }
}
