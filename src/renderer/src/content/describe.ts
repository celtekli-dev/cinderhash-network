/**
 * Code → text mapping (pure functions, no React). Unknown codes are shown
 * raw, never swallowed.
 */
import type { EngineErrorCode, LogCode, LogEntry, ProfileId } from "@shared/ipc";
import { LOG_CODES } from "@shared/ipc";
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
  if (isEngineErrorCode(code)) return t.errors[code];
  return t.common.errorCode(code);
}

/** Short label for an error code (used inside log lines). */
export function errorTitle(t: Messages, code: string): string {
  return isEngineErrorCode(code) ? t.errorTitles[code] : code;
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
      return render(profileName(t, detail));
    case "ENGINE_ERROR":
      return render(errorTitle(t, detail || "UNKNOWN"));
    case "PROXY_LISTENING":
      return render(detail || "?");
    default:
      return detail ? `${render(detail)} · ${detail}` : render(detail);
  }
}
