import { isUpdateErrorCode, RELEASES_URL, type UpdateErrorCode, type UpdateStatus } from "@shared/ipc";
import { ArrowUpRight, RotateCw } from "lucide-react";
import { useState } from "react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import type { Messages } from "@/content/messages/tr";
import { useI18n } from "@/content/i18n";
import { api } from "@/lib/api";
import { useAsyncAction } from "@/lib/use-async-action";
import { automaticUpdateFailed, openReleasePage } from "./update-provider";

export type UpdateTone = "muted" | "mint" | "ember" | "danger";

/** One sentence for the current update state. */
export function updateLine(t: Messages, status: UpdateStatus): { text: string; tone: UpdateTone } {
  const copy = t.about.updates;
  const version = status.availableVersion ?? "?";
  if (status.mode === "off") return { text: copy.devNote, tone: "muted" };
  switch (status.state) {
    case "idle":
      return { text: copy.idle, tone: "muted" };
    case "checking":
      return { text: copy.checking, tone: "muted" };
    case "up-to-date":
      return { text: copy.upToDate, tone: "mint" };
    case "available":
      return {
        text: status.mode === "notify" ? copy.availablePortable(version) : copy.available(version),
        tone: "ember",
      };
    case "downloading":
      return { text: copy.downloading(version, String(status.progress ?? 0)), tone: "ember" };
    case "ready":
      return { text: copy.ready(version), tone: "mint" };
    case "error":
      return { text: status.errorCode ? copy.errors[status.errorCode] : t.common.actionFailed, tone: "danger" };
  }
}

/**
 * The action an update state asks for: "Restart and install" for a downloaded update
 * (installed build), or "Open the download page" for a newer release (portable build) and
 * for one the installed build could not download or verify. Nothing otherwise.
 */
export function UpdateAction({ status, size = "md" }: { status: UpdateStatus; size?: ButtonProps["size"] }) {
  const { t } = useI18n();
  const install = useAsyncAction(() => api().installUpdate());
  const [failed, setFailed] = useState<UpdateErrorCode | null>(null);
  const copy = t.about.updates;

  if (status.mode === "auto" && status.state === "ready") {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Tooltip content={copy.restartHint}>
          {(trigger) => (
            <Button
              {...trigger}
              variant="primary"
              size={size}
              icon={RotateCw}
              loading={install.pending}
              onClick={() => {
                setFailed(null);
                void install.run().then((result) => {
                  if (!result) return;
                  const code = result.ok ? result.value.errorCode : undefined;
                  if (!result.ok || !result.value.ok) setFailed(isUpdateErrorCode(code) ? code : "INSTALL_FAILED");
                });
              }}
            >
              {copy.restart}
            </Button>
          )}
        </Tooltip>
        {failed && (
          <p role="alert" className="text-[12.5px] text-danger">
            {copy.errors[failed]}
          </p>
        )}
      </div>
    );
  }

  const portable = status.mode === "notify" && status.state === "available";
  if (portable || automaticUpdateFailed(status)) {
    return (
      <Tooltip content={portable ? copy.openReleaseHint : copy.openReleaseHintSetup}>
        {(trigger) => (
          <Button {...trigger} size={size} icon={ArrowUpRight} onClick={() => openReleasePage(RELEASES_URL)}>
            {copy.openRelease}
          </Button>
        )}
      </Tooltip>
    );
  }

  return null;
}
