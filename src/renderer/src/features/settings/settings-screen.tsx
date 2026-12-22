import type { Settings } from "@shared/ipc";
import { CirclePlay, Trash, Wrench, X } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { InfoTip } from "@/components/ui/tooltip";
import { useI18n } from "@/content/i18n";
import { describeError } from "@/content/describe";
import { useEngine } from "@/features/engine/engine-provider";
import { useTour } from "@/features/tour/tour-provider";
import { api } from "@/lib/api";
import { sound } from "@/lib/sound";
import { useAsyncAction } from "@/lib/use-async-action";
import { DnsPicker } from "./dns-picker";
import { RowText, SettingsGroup, ToggleRow } from "./setting-parts";
import { useSettings } from "./settings-provider";
import { SystemWideSection } from "./system-wide-section";
import { UninstallDialog } from "./uninstall-dialog";
import { VolumeRow } from "./volume-row";

type RepairOutcome = { ok: true } | { ok: false; message: string };

export function SettingsScreen() {
  const { t } = useI18n();
  const { settings, update, saveFailed, dismissSaveError } = useSettings();
  const { view, appInfo } = useEngine();
  const { start } = useTour();
  const [uninstallOpen, setUninstallOpen] = useState(false);
  const [repair, setRepair] = useState<RepairOutcome | null>(null);
  const repairAction = useAsyncAction(() => api().repairNetwork());
  const languageId = useId();
  const tourTitleId = useId();
  const tourDescId = useId();
  const repairTitleId = useId();
  const repairDescId = useId();
  const uninstallTitleId = useId();
  const uninstallDescId = useId();

  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    sound.play("click");
    void update({ [key]: value });
  };

  const runRepair = async () => {
    setRepair(null);
    const result = await repairAction.run();
    if (!result) return;
    if (!result.ok) setRepair({ ok: false, message: describeError(t, null) });
    else if (result.value.ok) setRepair({ ok: true });
    else setRepair({ ok: false, message: describeError(t, result.value.errorCode) });
  };

  return (
    <div className="flex flex-col gap-6 px-6 pt-3 pb-6">
      <h1 className="text-[22px] leading-tight font-semibold tracking-[-0.01em]">{t.settings.heading}</h1>

      {saveFailed && (
        <div
          role="alert"
          className="-mt-2 flex items-center gap-3 rounded-xl border border-danger/40 bg-danger/10 px-3 py-2 text-[13px] text-danger"
        >
          <span className="flex-1">{t.settings.saveFailed}</span>
          <button
            type="button"
            onClick={dismissSaveError}
            aria-label={t.titleBar.close}
            className="grid size-7 place-items-center rounded-lg hover:bg-danger/15"
          >
            <X aria-hidden="true" size={15} />
          </button>
        </div>
      )}

      <SettingsGroup title={t.settings.groupConnection}>
        <DnsPicker
          value={settings.dnsProvider}
          connected={view === "connected"}
          onChange={(dnsProvider) => {
            if (dnsProvider !== settings.dnsProvider) set("dnsProvider", dnsProvider);
          }}
        />
        <ToggleRow
          label={t.settings.autoConnect}
          hint={t.settings.autoConnectHint}
          checked={settings.autoConnect}
          onChange={(v) => set("autoConnect", v)}
          tourId="auto-connect"
        />
      </SettingsGroup>

      <SettingsGroup title={t.settings.groupApp}>
        <ToggleRow
          label={t.settings.launchAtStartup}
          hint={t.settings.launchAtStartupHint}
          checked={settings.launchAtStartup}
          onChange={(v) => set("launchAtStartup", v)}
          tourId="launch-at-startup"
        />
        <ToggleRow
          label={t.settings.openWindowAtStartup}
          hint={t.settings.openWindowAtStartupHint}
          checked={settings.openWindowAtStartup}
          onChange={(v) => set("openWindowAtStartup", v)}
          disabled={!settings.launchAtStartup}
        />
        <ToggleRow
          label={t.settings.minimizeToTray}
          hint={t.settings.minimizeToTrayHint}
          checked={settings.minimizeToTray}
          onChange={(v) => set("minimizeToTray", v)}
        />
        <ToggleRow
          label={t.settings.autoUpdate}
          hint={t.settings.autoUpdateHint}
          checked={settings.autoUpdate}
          onChange={(v) => set("autoUpdate", v)}
        />
        <div className="flex items-center gap-4 px-4 py-3">
          <div className="flex w-28 shrink-0 items-center gap-0.5">
            <p id={languageId} className="text-[14px] font-medium">
              {t.settings.language}
            </p>
            <InfoTip label={t.common.moreAbout(t.settings.language)} content={t.settings.languageHint} />
          </div>
          <Segmented
            className="flex-1"
            labelledBy={languageId}
            value={settings.language}
            onChange={(language) => {
              if (language !== settings.language) set("language", language);
            }}
            options={[
              { value: "tr", label: "Türkçe", lang: "tr" },
              { value: "en", label: "English", lang: "en" },
            ]}
          />
        </div>
      </SettingsGroup>

      <SystemWideSection />

      <SettingsGroup title={t.settings.groupSound}>
        <ToggleRow
          label={t.settings.sound}
          hint={t.settings.soundHint}
          checked={settings.soundEnabled}
          onChange={(v) => set("soundEnabled", v)}
        />
        <VolumeRow
          value={settings.soundVolume}
          enabled={settings.soundEnabled}
          onCommit={(soundVolume) => void update({ soundVolume })}
        />
      </SettingsGroup>

      <SettingsGroup title={t.settings.groupHelp}>
        <div className="flex flex-col gap-3 px-4 py-3.5">
          <RowText
            title={t.settings.tourTitle}
            description={t.settings.tourDescription}
            titleId={tourTitleId}
            descriptionId={tourDescId}
          />
          <div>
            <Button
              icon={CirclePlay}
              aria-haspopup="dialog"
              aria-describedby={tourDescId}
              data-tour-trigger="settings"
              onClick={() => start("settings")}
            >
              {t.settings.tourAction}
            </Button>
          </div>
        </div>
        <div data-tour="repair" className="flex flex-col gap-3 px-4 py-3.5">
          <RowText
            title={t.settings.repairTitle}
            description={t.settings.repairDescription}
            titleId={repairTitleId}
            descriptionId={repairDescId}
          />
          <div className="flex items-center gap-3">
            <Button
              icon={Wrench}
              loading={repairAction.pending}
              aria-describedby={repairDescId}
              onClick={() => void runRepair()}
            >
              {t.settings.repairAction}
            </Button>
            <p role="status" className="min-w-0 text-[12.5px]">
              {repair?.ok && <span className="text-mint">{t.settings.repairDone}</span>}
              {repair && !repair.ok && <span className="text-danger">{repair.message}</span>}
            </p>
          </div>
        </div>
        <div data-tour="uninstall" className="flex flex-col gap-3 px-4 py-3.5">
          <RowText
            title={t.settings.uninstallTitle}
            description={t.settings.uninstallDescription}
            titleId={uninstallTitleId}
            descriptionId={uninstallDescId}
          />
          <div>
            <Button
              variant="danger"
              icon={Trash}
              aria-haspopup="dialog"
              aria-describedby={uninstallDescId}
              onClick={() => setUninstallOpen(true)}
            >
              {t.settings.uninstallAction}
            </Button>
          </div>
        </div>
      </SettingsGroup>

      <UninstallDialog
        open={uninstallOpen}
        onClose={() => setUninstallOpen(false)}
        distribution={appInfo?.distribution ?? null}
      />
    </div>
  );
}
