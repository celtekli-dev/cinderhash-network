import { useId } from "react";
import { useI18n } from "@/content/i18n";
import { describeError } from "@/content/describe";
import { useEngine, type ViewState } from "@/features/engine/engine-provider";
import { UpdateNotice } from "@/features/update/update-notice";
import { cx } from "@/lib/cx";
import { ConnectionPanel } from "./connection-panel";
import { DiscordAction } from "./discord-action";
import { EmberCore } from "./ember-core";
import { ProfilePicker } from "./profile-picker";

/** Throughput → 0..1 on a log scale: 1 KB/s ≈ 0, 100 KB/s ≈ 0.5, 10 MB/s ≈ 1. */
function activityLevel(bytesPerSecond: number): number {
  const level = (Math.log10(1 + Math.max(0, bytesPerSecond)) - 3) / 4;
  return Math.min(1, Math.max(0, level));
}

const titleTone: Record<ViewState, string> = {
  idle: "text-bone",
  connecting: "text-ember",
  connected: "text-mint",
  disconnecting: "text-muted",
  error: "text-danger",
};

export function HomeScreen() {
  const { t } = useI18n();
  const engine = useEngine();
  const { view, rates, busy, errorCount, errorCode, noticeCode, toggle } = engine;
  const statusId = useId();

  // The core keeps saying "Connect" after an error; the explicit retry button sits under the reason.
  const coreLabel =
    view === "idle" || view === "error"
      ? t.core.connect
      : view === "connecting"
        ? t.core.cancel
        : view === "connected"
          ? t.core.disconnect
          : t.core.busy;

  const hint = view === "error" ? describeError(t, errorCode) : t.state[view].hint;

  return (
    <div className="flex min-h-full flex-col gap-3.5 px-6 pb-4">
      <div className="-mx-6 flex flex-col items-center">
        <h1 className="sr-only">{t.home.heading}</h1>
        <EmberCore
          view={view}
          intensity={activityLevel(rates.up + rates.down)}
          label={coreLabel}
          hint={t.core.hint}
          pressed={view === "connected" || view === "connecting"}
          // connect() stays in flight for the whole "connecting" phase; the core must
          // stay pressable then, because pressing it is how the user cancels.
          inert={view === "disconnecting" || (busy && view !== "connecting")}
          describedBy={statusId}
          errorCount={errorCount}
          onActivate={toggle}
        />
        <div id={statusId} role="status" className="-mt-2 flex min-h-[58px] flex-col items-center px-8 text-center">
          <p className={cx("text-[26px] leading-tight font-semibold tracking-[-0.015em]", titleTone[view])}>
            {t.state[view].title}
          </p>
          <p className="mt-1 max-w-[360px] text-[13.5px] text-muted">{hint}</p>
          {noticeCode && <p className="mt-1 text-[12.5px] text-danger">{describeError(t, noticeCode)}</p>}
        </div>
      </div>

      <UpdateNotice />
      <ConnectionPanel />
      <ProfilePicker />
      <DiscordAction />
    </div>
  );
}
