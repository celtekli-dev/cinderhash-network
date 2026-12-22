import { ArrowUpRight, CirclePlay, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmberMark } from "@/components/ui/ember-mark";
import { Tooltip } from "@/components/ui/tooltip";
import { useI18n } from "@/content/i18n";
import { useEngine } from "@/features/engine/engine-provider";
import { useTour } from "@/features/tour/tour-provider";
import { UpdatePanel } from "@/features/update/update-panel";
import { api } from "@/lib/api";
import { ActivityLog } from "./activity-log";
import { ContactRow } from "./contact-row";

const CINDERHASH_URL = "https://github.com/celtekli-dev/cinderhash-network";

export function AboutScreen() {
  const { t } = useI18n();
  const { appInfo } = useEngine();
  const { start } = useTour();

  return (
    <div className="flex flex-col gap-6 px-6 pt-3 pb-6">
      <header className="flex items-center gap-3.5">
        <EmberMark className="size-12 shrink-0" />
        <div className="min-w-0">
          <h1 className="text-[22px] leading-tight font-semibold tracking-[-0.01em]">{t.appName}</h1>
          <p className="text-[12.5px] text-muted">
            {appInfo ? (
              <>
                <span className="font-mono tabular-nums">{t.about.version(appInfo.version)}</span>
                {" · "}
                {t.about.distribution[appInfo.distribution]}
              </>
            ) : (
              " "
            )}
          </p>
        </div>
      </header>

      <div className="-mt-2 flex flex-col items-start gap-3">
        <p className="text-[13.5px] text-muted">{t.about.tagline}</p>
        <Button
          size="sm"
          icon={CirclePlay}
          aria-haspopup="dialog"
          data-tour-trigger="about"
          onClick={() => start("about")}
        >
          {t.about.replayTour}
        </Button>
      </div>

      <section aria-labelledby="privacy-heading" className="flex flex-col gap-2.5">
        <h2 id="privacy-heading" className="flex items-center gap-2 px-1 text-[15px] font-semibold">
          <ShieldCheck aria-hidden="true" size={17} className="text-mint" />
          {t.about.privacyHeading}
        </h2>
        <ul className="flex flex-col gap-2 border-l-2 border-mint/50 pl-4 text-[13.5px] leading-snug">
          {t.about.privacy.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>

      <UpdatePanel />

      <ContactRow />

      <ActivityLog />

      <footer className="flex justify-center pt-1">
        <Tooltip content={t.about.builtByLabel}>
          {(trigger) => (
            <button
              type="button"
              {...trigger}
              onClick={() => {
                try {
                  api().openExternal(CINDERHASH_URL);
                } catch (error) {
                  console.error("[cinderhash] openExternal failed:", error);
                }
              }}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] text-muted hover:text-ember"
            >
              {t.about.builtBy}
              <ArrowUpRight aria-hidden="true" size={13} />
            </button>
          )}
        </Tooltip>
      </footer>
    </div>
  );
}
