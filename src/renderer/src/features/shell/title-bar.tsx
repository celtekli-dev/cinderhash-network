import { CircleQuestionMark, Minus, X, type LucideIcon } from "lucide-react";
import { EmberMark } from "@/components/ui/ember-mark";
import { Tooltip } from "@/components/ui/tooltip";
import { useI18n } from "@/content/i18n";
import { useSettings } from "@/features/settings/settings-provider";
import { useTour } from "@/features/tour/tour-provider";
import { api } from "@/lib/api";
import { cx } from "@/lib/cx";

function safely(action: () => void) {
  try {
    action();
  } catch (error) {
    console.error("[cinderhash] window action failed:", error);
  }
}

interface ChromeButtonProps {
  icon: LucideIcon;
  label: string;
  hint: string;
  onClick: () => void;
  className?: string;
  opensDialog?: boolean;
  /** Extra data attributes (tour spotlight / focus return). */
  data?: Record<`data-${string}`, string>;
}

function ChromeButton({ icon: Icon, label, hint, onClick, className, opensDialog, data }: ChromeButtonProps) {
  return (
    <Tooltip content={hint}>
      {(trigger) => (
        <button
          type="button"
          aria-label={label}
          aria-haspopup={opensDialog ? "dialog" : undefined}
          {...data}
          {...trigger}
          onClick={onClick}
          className={cx("grid h-8 w-10 place-items-center rounded-lg text-muted", className)}
        >
          <Icon aria-hidden="true" size={16} />
        </button>
      )}
    </Tooltip>
  );
}

/** Frameless window chrome: the bar drags the window, the buttons don't. */
export function TitleBar() {
  const { t } = useI18n();
  const { settings } = useSettings();
  const { start } = useTour();
  const toTray = settings.minimizeToTray;

  return (
    <header className="relative z-10 flex h-10 shrink-0 items-center justify-between pr-1 pl-3.5 drag-region">
      <div className="flex items-center gap-2">
        <EmberMark className="size-[17px]" />
        <span className="text-[13px] font-semibold tracking-[-0.01em]">
          Cinderhash <span className="font-normal text-muted">Network</span>
        </span>
      </div>
      <div className="flex items-center no-drag">
        <ChromeButton
          icon={CircleQuestionMark}
          label={t.titleBar.tour}
          hint={t.titleBar.tourHint}
          onClick={() => start("titlebar")}
          className="hover:bg-ash hover:text-bone"
          opensDialog
          data={{ "data-tour": "help", "data-tour-trigger": "titlebar" }}
        />
        <ChromeButton
          icon={Minus}
          label={t.titleBar.minimize}
          hint={t.titleBar.minimizeHint}
          onClick={() => safely(() => api().minimizeWindow())}
          className="hover:bg-ash hover:text-bone"
        />
        <ChromeButton
          icon={X}
          label={toTray ? t.titleBar.closeToTray : t.titleBar.close}
          hint={toTray ? t.titleBar.closeToTrayHint : t.titleBar.closeHint}
          onClick={() => safely(() => api().closeWindow())}
          className="hover:bg-danger hover:text-coal"
        />
      </div>
    </header>
  );
}
