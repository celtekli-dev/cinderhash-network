import type { AppInfo } from "@shared/ipc";
import { Trash } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { useI18n } from "@/content/i18n";
import { describeError } from "@/content/describe";
import { api } from "@/lib/api";
import { useAsyncAction } from "@/lib/use-async-action";

interface UninstallDialogProps {
  open: boolean;
  onClose: () => void;
  distribution: AppInfo["distribution"] | null;
}

/** States exactly what will happen before anything irreversible runs. */
export function UninstallDialog({ open, onClose, distribution }: UninstallDialogProps) {
  const { t } = useI18n();
  const titleId = useId();
  const descId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [finished, setFinished] = useState(false);
  const action = useAsyncAction(() => api().uninstall());

  const finalStep =
    distribution === "portable"
      ? t.uninstall.finalPortable
      : distribution === "dev"
        ? t.uninstall.finalDev
        : t.uninstall.finalInstalled;
  const working = action.pending || finished;

  const confirm = async () => {
    setFailure(null);
    const result = await action.run();
    if (!result) return;
    if (!result.ok) setFailure(describeError(t, null));
    else if (!result.value.ok) setFailure(describeError(t, result.value.errorCode));
    // On success the app quits; keep showing the working state until it does.
    else setFinished(true);
  };

  const close = () => {
    if (working) return;
    setFailure(null);
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      dismissible={!working}
      labelledBy={titleId}
      describedBy={descId}
      initialFocusRef={cancelRef}
    >
      <h2 id={titleId} className="text-[18px] leading-tight font-semibold">
        {t.uninstall.title}
      </h2>
      <div id={descId} className="mt-3 flex flex-col gap-3 text-[13.5px]">
        <p className="text-muted">{t.uninstall.intro}</p>
        <ol className="flex flex-col gap-2">
          {[...t.uninstall.steps, finalStep].map((step, index) => (
            <li key={step} className="flex gap-2.5">
              <span
                aria-hidden="true"
                className="mt-px grid size-5 shrink-0 place-items-center rounded-full bg-raised font-mono text-[11px] text-muted"
              >
                {index + 1}
              </span>
              <span>{step}</span>
            </li>
          ))}
        </ol>
        <p className="font-medium text-danger">{t.uninstall.irreversible}</p>
      </div>
      <p role="alert" className="mt-3 min-h-0 text-[13px] text-danger empty:hidden">
        {failure}
      </p>
      <div className="mt-5 flex justify-end gap-2">
        <Button ref={cancelRef} variant="secondary" disabled={working} onClick={close}>
          {t.uninstall.cancel}
        </Button>
        <Button variant="danger-solid" icon={Trash} loading={working} onClick={() => void confirm()}>
          {working ? t.uninstall.working : t.uninstall.confirm}
        </Button>
      </div>
    </Dialog>
  );
}
