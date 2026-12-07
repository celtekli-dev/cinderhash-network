import { RefreshCw } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/content/i18n";
import { describeError } from "@/content/describe";
import { useEngine } from "@/features/engine/engine-provider";
import { api } from "@/lib/api";
import { useAsyncAction } from "@/lib/use-async-action";

type Outcome = { ok: true } | { ok: false; code: string | null };

export function DiscordAction() {
  const { t } = useI18n();
  const { view, appInfo } = useEngine();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const descId = useId();
  const launch = useAsyncAction(() => api().launchDiscord());

  const installed = appInfo?.discordInstalled ?? false;
  const connected = view === "connected";
  const blockedReason = !installed ? t.discord.notInstalled : !connected ? t.discord.needsConnection : null;

  // A result from an earlier session is stale once the connection changes.
  useEffect(() => {
    if (!connected) setOutcome(null);
  }, [connected]);

  const run = async () => {
    setOutcome(null);
    const result = await launch.run();
    if (!result) return;
    if (!result.ok) setOutcome({ ok: false, code: null });
    else if (result.value.ok) setOutcome({ ok: true });
    else setOutcome({ ok: false, code: result.value.errorCode ?? null });
  };

  return (
    <section
      aria-label={t.discord.title}
      data-tour="discord"
      className="flex flex-col gap-2 rounded-2xl border border-line/70 p-3.5"
    >
      <div className="flex items-center gap-3">
        <Button
          icon={RefreshCw}
          loading={launch.pending}
          disabled={blockedReason !== null}
          aria-describedby={descId}
          onClick={() => void run()}
        >
          {t.discord.action}
        </Button>
        <p role="status" className="min-w-0 text-[12.5px] leading-snug">
          {launch.pending ? null : outcome?.ok ? (
            <span className="text-mint">{t.discord.done}</span>
          ) : outcome ? (
            <span className="text-danger">
              {outcome.code === "DISCORD_NOT_FOUND" ? t.discord.notInstalled : describeError(t, outcome.code)}
            </span>
          ) : blockedReason ? (
            <span className="text-muted">{blockedReason}</span>
          ) : null}
        </p>
      </div>
      <p id={descId} className="text-[12px] leading-snug text-muted">
        {t.discord.description}
      </p>
    </section>
  );
}
