import type { LogEntry } from "@shared/ipc";
import { ArrowDown, ArrowUp, RotateCw } from "lucide-react";
import { Fragment } from "react";
import { Button } from "@/components/ui/button";
import { HintText } from "@/components/ui/tooltip";
import { useI18n } from "@/content/i18n";
import { CALL_FAILED, profileName } from "@/content/describe";
import { useEngine } from "@/features/engine/engine-provider";
import { useLogs } from "@/features/logs/logs-provider";
import { formatBytes, formatDuration, formatInteger, formatRate } from "@/lib/format";
import { cx } from "@/lib/cx";
import { useNow } from "@/lib/use-now";

/** The profile the engine is probing right now, from the newest log lines of this attempt. */
function currentProbe(logs: readonly LogEntry[]): string | null {
  for (let i = logs.length - 1; i >= 0; i--) {
    const entry = logs[i];
    if (!entry || entry.code === "ENGINE_STARTING") return null;
    if (entry.code === "PROFILE_PROBING") return entry.detail ?? null;
  }
  return null;
}

/**
 * The block under the core. Same footprint in every state so the profile
 * picker and Discord row below never jump around.
 */
export function ConnectionPanel() {
  const { t, locale } = useI18n();
  const { view, status, rates, errorCode, connect, busy } = useEngine();
  const logs = useLogs();
  const now = useNow(view === "connected");

  return (
    <div
      className={cx(
        "flex flex-col items-center justify-center text-center",
        // Error copy above is longer, so the panel gives the space back.
        view === "error" ? "min-h-[96px]" : "min-h-[116px]",
      )}
    >
      {view === "idle" && <p className="max-w-[330px] text-[13px] text-muted">{t.home.intro}</p>}

      {view === "connecting" && (
        <p className="flex items-center gap-2 text-[13px] text-muted">
          <span aria-hidden="true" className="size-1.5 animate-breathe rounded-full bg-ember" />
          {(() => {
            const probe = currentProbe(logs);
            return probe ? t.home.probing(profileName(t, probe)) : t.home.preparing;
          })()}
        </p>
      )}

      {view === "connected" && (
        <div className="flex w-full flex-col items-center gap-2">
          <p className="font-mono text-[22px] leading-none font-medium tracking-tight tabular-nums">
            <HintText content={t.home.uptimeHint} underline={false}>
              <span className="sr-only">{t.home.uptime}: </span>
              {formatDuration(status.connectedAt ? now - status.connectedAt : 0)}
            </HintText>
          </p>
          <dl className="grid w-full max-w-[340px] grid-cols-2 divide-x divide-line">
            <div className="flex flex-col items-center gap-0.5 px-3">
              <dt className="flex items-center gap-1 text-[12px] text-muted">
                <ArrowUp aria-hidden="true" size={12} className="text-ember" />
                <HintText content={t.home.uploadHint}>{t.home.upload}</HintText>
              </dt>
              <dd className="font-mono text-[15px] tabular-nums">
                {formatRate(rates.up, locale, t.units.bytes, t.units.perSecond)}
              </dd>
              <dd className="font-mono text-[11px] text-muted tabular-nums">
                {t.home.total(formatBytes(status.stats.bytesUp, locale, t.units.bytes))}
              </dd>
            </div>
            <div className="flex flex-col items-center gap-0.5 px-3">
              <dt className="flex items-center gap-1 text-[12px] text-muted">
                <ArrowDown aria-hidden="true" size={12} className="text-mint" />
                <HintText content={t.home.downloadHint}>{t.home.download}</HintText>
              </dt>
              <dd className="font-mono text-[15px] tabular-nums">
                {formatRate(rates.down, locale, t.units.bytes, t.units.perSecond)}
              </dd>
              <dd className="font-mono text-[11px] text-muted tabular-nums">
                {t.home.total(formatBytes(status.stats.bytesDown, locale, t.units.bytes))}
              </dd>
            </div>
          </dl>
          <p className="text-[12px] text-muted">
            {[
              status.activeProfile
                ? {
                    key: "profile",
                    text: t.home.profileInUse(profileName(t, status.activeProfile)),
                    hint: t.home.profileInUseHint,
                  }
                : null,
              status.port !== null
                ? { key: "port", text: t.home.port(String(status.port)), hint: t.home.portHint }
                : null,
              {
                key: "connections",
                text: t.home.activeConnections(formatInteger(status.stats.activeConnections, locale)),
                hint: t.home.activeConnectionsHint,
              },
            ]
              .filter((item) => item !== null)
              .map((item, i) => (
                <Fragment key={item.key}>
                  {i > 0 && " · "}
                  <HintText content={item.hint}>{item.text}</HintText>
                </Fragment>
              ))}
          </p>
        </div>
      )}

      {view === "error" && (
        <div className="flex flex-col items-center gap-2">
          <Button variant="primary" icon={RotateCw} loading={busy} onClick={() => void connect()}>
            {t.core.retry}
          </Button>
          {errorCode && errorCode !== CALL_FAILED && (
            <p className="selectable font-mono text-[11px] text-muted">{t.common.errorCode(errorCode)}</p>
          )}
        </div>
      )}
    </div>
  );
}
