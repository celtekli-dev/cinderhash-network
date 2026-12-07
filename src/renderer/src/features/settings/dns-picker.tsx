import type { DnsProviderId } from "@shared/ipc";
import { useId } from "react";
import { InfoTip, Tooltip } from "@/components/ui/tooltip";
import { useRovingRadio } from "@/components/ui/use-roving-radio";
import { useI18n } from "@/content/i18n";
import { cx } from "@/lib/cx";

const PROVIDERS: readonly DnsProviderId[] = ["cloudflare", "google", "quad9", "adguard"];

interface DnsPickerProps {
  value: DnsProviderId;
  onChange: (value: DnsProviderId) => void;
  connected: boolean;
}

export function DnsPicker({ value, onChange, connected }: DnsPickerProps) {
  const { t } = useI18n();
  const labelId = useId();
  const descId = useId();
  const { selectedIndex, itemProps } = useRovingRadio(PROVIDERS, value, onChange);

  return (
    <div className="flex flex-col gap-3 px-4 py-3.5">
      <div>
        {/* The "?" sits beside the label, not inside it, so the radio group's name stays just the label. */}
        <div className="flex items-center gap-1">
          <p id={labelId} className="text-[14px] font-medium">
            {t.settings.dnsLabel}
          </p>
          <InfoTip label={t.common.moreAbout("DNS")} content={t.settings.dnsHint} />
        </div>
        <p id={descId} className="text-[12.5px] leading-snug text-muted">
          {t.settings.dnsDescription}
        </p>
      </div>
      <div role="radiogroup" aria-labelledby={labelId} aria-describedby={descId} className="grid grid-cols-2 gap-2">
        {PROVIDERS.map((id, index) => {
          const selected = index === selectedIndex;
          return (
            <Tooltip key={id} content={t.settings.dns[id].hint}>
              {(trigger) => (
                <button
                  type="button"
                  {...itemProps(index)}
                  {...trigger}
                  className={cx(
                    "flex flex-col items-start rounded-xl px-3 py-2 text-left",
                    selected
                      ? "bg-raised shadow-[inset_0_0_0_1.5px_var(--color-ember)]"
                      : "bg-coal/50 shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-raised/60",
                  )}
                >
                  <span className="flex items-center gap-1.5 text-[13.5px] font-medium">
                    <span
                      aria-hidden="true"
                      className={cx(
                        "grid size-3.5 place-items-center rounded-full border",
                        selected ? "border-ember" : "border-muted",
                      )}
                    >
                      {selected && <span className="size-1.5 rounded-full bg-ember" />}
                    </span>
                    {t.settings.dns[id].name}
                  </span>
                  <span className="pl-5 text-[11.5px] leading-snug text-muted">{t.settings.dns[id].note}</span>
                </button>
              )}
            </Tooltip>
          );
        })}
      </div>
      {connected && <p className="text-[12px] text-muted">{t.settings.dnsWhileConnected}</p>}
    </div>
  );
}
