import type { DiagnosticResult } from "@shared/ipc";
import { Activity, Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HintText } from "@/components/ui/tooltip";
import { useI18n } from "@/content/i18n";
import { cx } from "@/lib/cx";
import { formatClock, formatInteger } from "@/lib/format";
import { useDiagnostics } from "./diagnostics-provider";

function Reach({ ok, latencyMs }: { ok: boolean; latencyMs?: number | null }) {
  const { t, locale } = useI18n();
  return (
    <span className="flex flex-col gap-0.5">
      <span className={cx("flex items-center gap-1.5 text-[13px]", ok ? "text-bone" : "text-muted")}>
        {ok ? (
          <Check aria-hidden="true" size={15} strokeWidth={2.5} className="text-mint" />
        ) : (
          <X aria-hidden="true" size={15} strokeWidth={2.5} className="text-danger" />
        )}
        {ok ? t.diagnostics.reachable : t.diagnostics.blocked}
      </span>
      {ok && latencyMs != null && (
        <span className="pl-[21px] font-mono text-[11px] text-muted tabular-nums">
          {t.diagnostics.latency(formatInteger(latencyMs, locale))}
        </span>
      )}
    </span>
  );
}

function ResultsTable({ results }: { results: readonly DiagnosticResult[] }) {
  const { t } = useI18n();
  return (
    <table className="w-full table-fixed border-collapse text-left">
      <caption className="sr-only">{t.diagnostics.heading}</caption>
      <colgroup>
        <col className="w-[44%]" />
        <col className="w-[26%]" />
        <col className="w-[30%]" />
      </colgroup>
      <thead>
        <tr className="text-[12px] text-muted">
          <th scope="col" className="pb-2 font-medium">
            {t.diagnostics.columnSite}
          </th>
          <th scope="col" className="pb-2 font-medium">
            {/* The header text itself carries the explanation, so the column name stays clean for screen readers. */}
            <HintText content={t.diagnostics.columnDirectHint}>{t.diagnostics.columnDirect}</HintText>
          </th>
          <th scope="col" className="pb-2 font-medium">
            <HintText content={t.diagnostics.columnAppHint}>{t.diagnostics.columnApp}</HintText>
          </th>
        </tr>
      </thead>
      <tbody>
        {results.map((result) => (
          <tr key={result.target.id} className="border-t border-line/70 align-top">
            <th scope="row" className="py-2.5 pr-3 font-normal">
              <span className="block truncate text-[13.5px] font-medium">{result.target.label}</span>
              <span className="selectable block truncate font-mono text-[11px] text-muted">{result.target.host}</span>
            </th>
            <td className="py-2.5 pr-2">
              <Reach ok={result.direct} />
            </td>
            <td className="py-2.5">
              <Reach ok={result.viaEngine} latencyMs={result.latencyMs} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function GhostRows({ busy }: { busy: boolean }) {
  return (
    <div aria-hidden="true" className="flex flex-col">
      {[0, 1, 2, 3].map((i) => (
        <div
          key={i}
          className={cx("flex items-center gap-4 border-t border-line/60 py-3.5", busy && "animate-breathe")}
          style={busy ? { animationDelay: `${i * 160}ms` } : undefined}
        >
          <span className="h-2.5 w-[34%] rounded-full bg-raised" />
          <span className="h-2.5 w-[18%] rounded-full bg-raised" />
          <span className="h-2.5 w-[22%] rounded-full bg-raised" />
        </div>
      ))}
    </div>
  );
}

export function DiagnosticsScreen() {
  const { t, locale } = useI18n();
  const { phase, results, ranAt, run } = useDiagnostics();

  const okCount = results.filter((r) => r.viaEngine).length;
  const summaryTone = okCount === results.length ? "text-mint" : okCount === 0 ? "text-danger" : "text-bone";

  return (
    <div className="flex flex-col gap-5 px-6 pt-3 pb-6">
      <header data-tour="diagnostics-intro" className="flex flex-col gap-1.5">
        <h1 className="text-[22px] leading-tight font-semibold tracking-[-0.01em]">{t.diagnostics.heading}</h1>
        <p className="text-[13px] text-muted">{t.diagnostics.intro}</p>
      </header>

      <div data-tour="diagnostics-run" className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button variant="primary" icon={Activity} loading={phase === "running"} onClick={() => void run()}>
          {phase === "running" ? t.diagnostics.running : phase === "idle" ? t.diagnostics.run : t.diagnostics.rerun}
        </Button>
        {ranAt !== null && phase !== "running" && (
          <p className="text-[12px] text-muted">{t.diagnostics.lastRun(formatClock(ranAt, locale))}</p>
        )}
      </div>

      <p role="status" className="min-h-[20px] text-[13.5px]">
        {phase === "running" && <span className="text-muted">{t.diagnostics.runningHint}</span>}
        {phase === "failed" && <span className="text-danger">{t.diagnostics.failed}</span>}
        {phase === "done" && results.length === 0 && <span className="text-muted">{t.diagnostics.empty}</span>}
        {phase === "done" && results.length > 0 && (
          <span className={cx("font-medium", summaryTone)}>
            {t.diagnostics.summary(formatInteger(okCount, locale), formatInteger(results.length, locale))}
          </span>
        )}
        {phase === "idle" && <span className="text-muted">{t.diagnostics.placeholder}</span>}
      </p>

      {phase === "done" && results.length > 0 ? (
        <ResultsTable results={results} />
      ) : (
        <GhostRows busy={phase === "running"} />
      )}
    </div>
  );
}
