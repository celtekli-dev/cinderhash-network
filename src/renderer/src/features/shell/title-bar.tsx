import { Minus, X } from "lucide-react";
import { EmberMark } from "@/components/ui/ember-mark";
import { useI18n } from "@/content/i18n";
import { useSettings } from "@/features/settings/settings-provider";
import { api } from "@/lib/api";

function safely(action: () => void) {
  try {
    action();
  } catch (error) {
    console.error("[cinderhash] window action failed:", error);
  }
}

/** Frameless window chrome: the bar drags the window, the buttons don't. */
export function TitleBar() {
  const { t } = useI18n();
  const { settings } = useSettings();
  const closeLabel = settings.minimizeToTray ? t.titleBar.closeToTray : t.titleBar.close;

  return (
    <header className="drag-region relative z-10 flex h-10 shrink-0 items-center justify-between pr-1 pl-3.5">
      <div className="flex items-center gap-2">
        <EmberMark className="size-[17px]" />
        <span className="text-[13px] font-semibold tracking-[-0.01em]">
          Cinderhash <span className="font-normal text-muted">Network</span>
        </span>
      </div>
      <div className="no-drag flex items-center">
        <button
          type="button"
          aria-label={t.titleBar.minimize}
          title={t.titleBar.minimize}
          onClick={() => safely(() => api().minimizeWindow())}
          className="grid h-8 w-10 place-items-center rounded-lg text-muted hover:bg-ash hover:text-bone"
        >
          <Minus aria-hidden="true" size={16} />
        </button>
        <button
          type="button"
          aria-label={closeLabel}
          title={closeLabel}
          onClick={() => safely(() => api().closeWindow())}
          className="grid h-8 w-10 place-items-center rounded-lg text-muted hover:bg-danger hover:text-coal"
        >
          <X aria-hidden="true" size={16} />
        </button>
      </div>
    </header>
  );
}
