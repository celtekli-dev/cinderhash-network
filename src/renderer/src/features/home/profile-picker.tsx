import type { ProfileId } from "@shared/ipc";
import { useId, useState } from "react";
import { Segmented, type SegmentOption } from "@/components/ui/segmented";
import { InfoTip } from "@/components/ui/tooltip";
import { useI18n } from "@/content/i18n";
import { useEngine } from "@/features/engine/engine-provider";
import { useSettings } from "@/features/settings/settings-provider";
import { sound } from "@/lib/sound";

const PROFILES: readonly ProfileId[] = ["auto", "light", "balanced", "aggressive"];

export function ProfilePicker() {
  const { t } = useI18n();
  const { settings, update } = useSettings();
  const { view, profileAtConnect, reconnect, busy } = useEngine();
  const [preview, setPreview] = useState<ProfileId | null>(null);
  const labelId = useId();
  const descId = useId();

  const shown = preview ?? settings.profile;
  const options: SegmentOption<ProfileId>[] = PROFILES.map((id) => ({
    value: id,
    label: t.profile.names[id],
    marker: id === "auto",
    srHint: id === "auto" ? `(${t.profile.recommended})` : undefined,
  }));

  const pendingChange = view === "connected" && profileAtConnect !== null && profileAtConnect !== settings.profile;

  return (
    <section aria-labelledby={labelId} data-tour="profile" className="flex flex-col gap-2">
      <div className="flex items-center gap-1">
        <h2 id={labelId} className="text-[13px] font-semibold text-bone">
          {t.profile.label}
        </h2>
        <InfoTip label={t.common.moreAbout(t.profile.label)} content={t.profile.hint} />
      </div>
      <Segmented
        options={options}
        value={settings.profile}
        labelledBy={labelId}
        describedBy={descId}
        onPreview={setPreview}
        onChange={(profile) => {
          if (profile === settings.profile) return;
          sound.play("click");
          void update({ profile });
        }}
      />
      {/* One line, always: the description, or (after a change while connected) how to apply it. */}
      {pendingChange && preview === null ? (
        <p role="status" className="flex min-h-[20px] flex-wrap items-center gap-x-2 text-[12.5px] text-bone">
          {t.profile.pendingChange}
          <button
            type="button"
            onClick={() => {
              if (!busy) void reconnect();
            }}
            aria-disabled={busy || undefined}
            className="rounded font-medium text-ember underline decoration-ember/40 underline-offset-2 hover:decoration-ember"
          >
            {t.profile.reconnectNow}
          </button>
        </p>
      ) : (
        <p id={descId} className="min-h-[20px] text-[12.5px] text-muted">
          {shown === "auto" && (
            <span className="mr-1.5 inline-flex items-center gap-1 rounded-full bg-ember/12 px-1.5 py-px text-[11px] font-medium text-ember">
              {t.profile.recommended}
            </span>
          )}
          {t.profile.descriptions[shown]}
        </p>
      )}
    </section>
  );
}
