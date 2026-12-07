import type { LogLevel } from "@shared/ipc";
import { useEffect, useId, useRef } from "react";
import { HintText, InfoTip } from "@/components/ui/tooltip";
import { useI18n } from "@/content/i18n";
import { describeLog } from "@/content/describe";
import { useLogs } from "@/features/logs/logs-provider";
import { cx } from "@/lib/cx";
import { formatClock } from "@/lib/format";

const levelDot: Record<LogLevel, string> = {
  info: "bg-muted",
  success: "bg-mint",
  warn: "bg-ember",
  error: "bg-danger",
};

const LEVELS: readonly LogLevel[] = ["info", "success", "warn", "error"];

export function ActivityLog() {
  const { t, locale } = useI18n();
  const logs = useLogs();
  const headingId = useId();
  const listRef = useRef<HTMLOListElement>(null);
  const stickToBottom = useRef(true);

  // Follow new entries, unless the user scrolled up to read.
  useEffect(() => {
    const list = listRef.current;
    if (list && stickToBottom.current) list.scrollTop = list.scrollHeight;
  }, [logs.length]);

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3 px-1">
        <div className="flex items-center gap-1">
          <h2 id={headingId} className="text-[15px] font-semibold">
            {t.about.logHeading}
          </h2>
          <InfoTip label={t.common.moreAbout(t.about.logHeading)} content={t.about.logHint} />
        </div>
        <p className="text-[11.5px] text-muted">{t.about.logNote}</p>
      </div>
      {/* Legend for the coloured dots; each entry explains its level. */}
      <ul aria-label={t.about.levelsLabel} className="flex flex-wrap items-center gap-x-3.5 gap-y-1 px-1">
        {LEVELS.map((level) => (
          <li key={level} className="flex items-center gap-1.5 text-[11.5px] text-muted">
            <span aria-hidden="true" className={cx("size-1.5 rounded-full", levelDot[level])} />
            <HintText content={t.levelHints[level]}>{t.levels[level]}</HintText>
          </li>
        ))}
      </ul>
      {logs.length === 0 ? (
        <p className="rounded-2xl bg-ash px-4 py-6 text-center text-[13px] text-muted">{t.about.logEmpty}</p>
      ) : (
        <ol
          ref={listRef}
          tabIndex={0}
          aria-labelledby={headingId}
          onScroll={(event) => {
            const el = event.currentTarget;
            stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          }}
          className="selectable flex max-h-[232px] flex-col overflow-y-auto rounded-2xl bg-ash py-1.5"
        >
          {logs.map((entry, index) => (
            <li
              key={`${entry.time}-${entry.code}-${index}`}
              className="grid grid-cols-[auto_auto_1fr] items-baseline gap-x-2.5 px-3.5 py-1 text-[12.5px]"
            >
              <time
                dateTime={new Date(entry.time).toISOString()}
                className="font-mono text-[11px] text-muted tabular-nums"
              >
                {formatClock(entry.time, locale)}
              </time>
              <span
                role="img"
                aria-label={t.levels[entry.level]}
                className={cx("size-1.5 translate-y-[-1px] rounded-full", levelDot[entry.level])}
              />
              <span className={cx(entry.level === "error" ? "text-danger" : "text-bone")}>{describeLog(t, entry)}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
