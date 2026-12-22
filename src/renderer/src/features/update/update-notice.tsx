import { ArrowDownToLine } from "lucide-react";
import { useI18n } from "@/content/i18n";
import { UpdateAction, updateLine } from "./update-actions";
import { updateNeedsAttention, useUpdateStatus } from "./update-provider";

/**
 * Home: a slim notice when a downloaded update waits for a restart, a newer portable release is
 * out, or the installed build could not download or verify a newer release.
 */
export function UpdateNotice() {
  const { t } = useI18n();
  const status = useUpdateStatus();
  if (!status || !updateNeedsAttention(status)) return null;
  const version = status.availableVersion ?? "?";
  const text =
    status.state === "ready"
      ? t.home.updateReady(version)
      : status.state === "error"
        ? updateLine(t, status).text
        : t.home.updateAvailable(version);

  return (
    <section
      aria-label={t.about.updates.heading}
      className="flex flex-col gap-2.5 rounded-2xl border border-ember/40 bg-ember/8 p-3.5"
    >
      <p role="status" className="flex items-start gap-2 text-[13px] leading-snug">
        <ArrowDownToLine aria-hidden="true" size={16} className="mt-px shrink-0 text-ember" />
        <span>{text}</span>
      </p>
      <UpdateAction status={status} size="sm" />
    </section>
  );
}
