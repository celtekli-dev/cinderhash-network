import { RefreshCw } from "lucide-react";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { InfoTip, Tooltip } from "@/components/ui/tooltip";
import { useI18n } from "@/content/i18n";
import { api } from "@/lib/api";
import { cx } from "@/lib/cx";
import { formatClock } from "@/lib/format";
import { useAsyncAction } from "@/lib/use-async-action";
import { UpdateAction, updateLine, type UpdateTone } from "./update-actions";
import { useUpdateStatus } from "./update-provider";

const toneClass: Record<UpdateTone, string> = {
  muted: "text-muted",
  mint: "text-mint",
  ember: "text-ember",
  danger: "text-danger",
};

/** About: current version, update state, "Check now" and the action a found update asks for. */
export function UpdatePanel() {
  const { t, locale } = useI18n();
  const status = useUpdateStatus();
  const check = useAsyncAction(() => api().checkForUpdates());
  const headingId = useId();
  const copy = t.about.updates;

  if (!status) return null;
  const line = updateLine(t, status);
  const busy = check.pending || status.state === "checking" || status.state === "downloading";

  return (
    <section aria-labelledby={headingId} data-focus-target="updates" className="flex flex-col gap-2">
      <div className="flex items-center gap-1 px-1">
        <h2 id={headingId} className="text-[15px] font-semibold">
          {copy.heading}
        </h2>
        <InfoTip label={t.common.moreAbout(copy.heading)} content={copy.hint} />
      </div>
      <div className="flex flex-col gap-3 rounded-2xl bg-ash px-4 py-3.5">
        <div className="min-w-0">
          <p role="status" className={cx("text-[13.5px] leading-snug", toneClass[line.tone])}>
            {line.text}
          </p>
          {status.lastCheckedAt !== null && (
            <p className="mt-0.5 text-[11.5px] text-muted">
              {copy.lastChecked(formatClock(status.lastCheckedAt, locale))}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <UpdateAction status={status} size="sm" />
          {status.mode !== "off" && (
            <Tooltip content={copy.checkNowHint}>
              {(trigger) => (
                <Button
                  {...trigger}
                  size="sm"
                  icon={RefreshCw}
                  loading={busy}
                  disabled={status.state === "ready"}
                  onClick={() => void check.run()}
                >
                  {copy.checkNow}
                </Button>
              )}
            </Tooltip>
          )}
        </div>
      </div>
    </section>
  );
}
