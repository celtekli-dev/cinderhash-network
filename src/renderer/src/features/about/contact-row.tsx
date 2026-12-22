import { CONTACT_DISCORD } from "@shared/ipc";
import { Check, Copy, MessageCircle } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { useI18n } from "@/content/i18n";
import { api } from "@/lib/api";
import { useAsyncAction } from "@/lib/use-async-action";

/** How long "Copied." stays before the button reads "Copy" again. */
const FEEDBACK_MS = 2200;

/** About: the author's Discord username with a copy button (the main process writes the fixed value). */
export function ContactRow() {
  const { t } = useI18n();
  const copy = useAsyncAction(() => api().copyContact());
  const [outcome, setOutcome] = useState<"copied" | "failed" | null>(null);
  const headingId = useId();
  const copyText = t.about.contact;

  useEffect(() => {
    if (outcome !== "copied") return;
    const timer = setTimeout(() => setOutcome(null), FEEDBACK_MS);
    return () => clearTimeout(timer);
  }, [outcome]);

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h2 id={headingId} className="px-1 text-[15px] font-semibold">
        {copyText.heading}
      </h2>
      <div className="flex flex-col gap-2 rounded-2xl bg-ash px-4 py-3.5">
        <p className="text-[13px] leading-snug text-muted">{copyText.body}</p>
        <div className="flex items-center gap-3">
          <MessageCircle aria-hidden="true" size={17} className="shrink-0 text-ember" />
          <p className="min-w-0 flex-1 font-mono text-[14px] select-all">@{CONTACT_DISCORD}</p>
          <Tooltip content={copyText.copyHint}>
            {(trigger) => (
              <Button
                {...trigger}
                size="sm"
                icon={outcome === "copied" ? Check : Copy}
                loading={copy.pending}
                onClick={() => {
                  setOutcome(null);
                  void copy.run().then((result) => {
                    if (result) setOutcome(result.ok && result.value.ok ? "copied" : "failed");
                  });
                }}
              >
                {outcome === "copied" ? copyText.copied : copyText.copy}
              </Button>
            )}
          </Tooltip>
        </div>
        {/* Always mounted so screen readers hear the change; only a failure needs visible text. */}
        <p role="status" className={outcome === "failed" ? "text-[12px] text-danger" : "sr-only"}>
          {outcome === "failed" ? copyText.copyFailed : outcome === "copied" ? copyText.copied : ""}
        </p>
      </div>
    </section>
  );
}
