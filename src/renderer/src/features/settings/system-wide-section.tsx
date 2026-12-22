import {
  APP_PRESET_IDS,
  APP_PRESETS,
  hasPendingDomains,
  isCoveredBy,
  MAX_CUSTOM_DOMAINS,
  normalizeAppDomain,
  type AppPresetId,
  type DomainProblem,
} from "@shared/app-domains";
import type { SystemWideSettings } from "@shared/ipc";
import { ListChecks, Plus, ShieldAlert, X } from "lucide-react";
import { useId, useState, type SyntheticEvent } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { InfoTip } from "@/components/ui/tooltip";
import { useI18n } from "@/content/i18n";
import { describeError } from "@/content/describe";
import { useEngine } from "@/features/engine/engine-provider";
import { api } from "@/lib/api";
import { cx } from "@/lib/cx";
import { sound } from "@/lib/sound";
import { useAsyncAction } from "@/lib/use-async-action";
import { RowText, SettingsGroup, ToggleRow } from "./setting-parts";
import { useSettings } from "./settings-provider";

type Problem = DomainProblem | "duplicate" | "preset" | "full";
type Pending = "enable" | "disable" | "apply" | null;

/** Where the Home screen's "turn on system-wide mode" link lands (see features/shell/navigation.tsx). */
export const SYSTEM_WIDE_FOCUS_TARGET = "system-wide";

export function SystemWideSection() {
  const { t } = useI18n();
  const copy = t.settings.systemWide;
  const { status, view } = useEngine();
  const { settings, update } = useSettings();
  const [pending, setPending] = useState<Pending>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [justApplied, setJustApplied] = useState(false);
  const enableAction = useAsyncAction(() => api().enableSystemWide());
  const disableAction = useAsyncAction(() => api().disableSystemWide());
  const applyAction = useAsyncAction(() => api().applySystemWideDomains());
  const titleId = useId();
  const descId = useId();
  const noteId = useId();

  const { enabled, dnsServerRunning, appliedDomains } = status.systemWide;
  const systemWide = settings.systemWide;
  // Edited while on: Windows still has the rules for the previous list until it is applied.
  const listPending = hasPendingDomains(enabled, appliedDomains, systemWide);

  const run = async (kind: Exclude<Pending, null>) => {
    if (pending) return;
    sound.play("click");
    setErrorCode(null);
    setJustApplied(false);
    setPending(kind);
    const action = kind === "enable" ? enableAction : kind === "disable" ? disableAction : applyAction;
    const result = await action.run();
    setPending(null);
    if (!result) return;
    if (!result.ok) setErrorCode("CALL_FAILED");
    else if (!result.value.ok) setErrorCode(result.value.errorCode ?? "UNKNOWN");
    else if (kind === "apply") setJustApplied(true);
  };

  const saveSelection = (patch: Partial<Omit<SystemWideSettings, "enabled">>) => {
    // The main process keeps `enabled` as it is; it changes only through the switch above.
    setJustApplied(false);
    void update({ systemWide: { ...systemWide, ...patch } });
  };

  const setPreset = (id: AppPresetId, value: boolean) => {
    sound.play("click");
    saveSelection({ presets: { ...systemWide.presets, [id]: value } });
  };

  let statusLine: { tone: "muted" | "mint" | "danger"; text: string } | null = null;
  if (pending) {
    statusLine = {
      tone: "muted",
      text: { enable: copy.enabling, disable: copy.disabling, apply: copy.applying }[pending],
    };
  } else if (errorCode) statusLine = { tone: "danger", text: describeError(t, errorCode) };
  else if (enabled && !dnsServerRunning) statusLine = { tone: "danger", text: copy.dnsDown };
  else if (listPending) statusLine = { tone: "muted", text: copy.onPending };
  else if (enabled) statusLine = { tone: "mint", text: view === "connected" ? copy.onConnected : copy.onIdle };

  return (
    <SettingsGroup title={copy.group}>
      <div
        data-tour="system-wide"
        data-focus-target={SYSTEM_WIDE_FOCUS_TARGET}
        tabIndex={-1}
        className="flex scroll-mt-10 flex-col gap-2.5 px-4 py-3.5 outline-none"
      >
        <div className="flex items-start gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-0.5">
              <p id={titleId} className="text-[14px] font-medium">
                {copy.title}
              </p>
              <InfoTip label={t.common.moreAbout(copy.group)} content={copy.hint} />
            </div>
            <p id={descId} className="text-[12.5px] leading-snug text-muted">
              {copy.description}
            </p>
          </div>
          <div className="pt-1">
            <Switch
              checked={pending === "enable" || pending === "disable" ? pending === "enable" : enabled}
              onChange={(next) => void run(next ? "enable" : "disable")}
              labelledBy={titleId}
              describedBy={`${descId} ${noteId}`}
              disabled={pending !== null}
            />
          </div>
        </div>
        <p id={noteId} className="flex gap-2 rounded-xl bg-raised/60 px-3 py-2 text-[12px] leading-snug text-muted">
          <ShieldAlert aria-hidden="true" size={14} className="mt-px shrink-0 text-ember" />
          <span>{copy.adminNote}</span>
        </p>
        <p role="status" className="-mt-1 flex items-center gap-2 text-[12.5px] leading-snug">
          {statusLine && (
            <>
              {pending && <Spinner size={14} className="text-ember" />}
              <span
                className={cx(
                  statusLine.tone === "mint" && "text-mint",
                  statusLine.tone === "danger" && "text-danger",
                  statusLine.tone === "muted" && "text-muted",
                )}
              >
                {statusLine.text}
              </span>
            </>
          )}
        </p>
      </div>

      <div role="group" aria-label={copy.appsTitle} className="flex flex-col divide-y divide-line/60">
        {APP_PRESET_IDS.map((id) => (
          <ToggleRow
            key={id}
            label={copy.presets[id].label}
            hint={copy.presets[id].hint}
            checked={systemWide.presets[id]}
            onChange={(value) => setPreset(id, value)}
          />
        ))}
        <ToggleRow
          label={copy.restartStuckDiscord}
          hint={copy.restartStuckDiscordHint}
          checked={settings.restartStuckDiscord}
          onChange={(value) => {
            sound.play("click");
            void update({ restartStuckDiscord: value });
          }}
          disabled={!systemWide.presets.discord}
        />
      </div>

      <CustomDomains selection={systemWide} onChange={(customDomains) => saveSelection({ customDomains })} />

      {(listPending || justApplied) && (
        <ApplyList
          missing={appliedDomains.length === 0}
          done={!listPending}
          busy={pending === "apply"}
          blocked={pending !== null}
          onApply={() => void run("apply")}
        />
      )}
    </SettingsGroup>
  );
}

/** Shown while the edited list differs from the Windows rules: one explicit step, one prompt. */
function ApplyList({
  missing,
  done,
  busy,
  blocked,
  onApply,
}: {
  missing: boolean;
  done: boolean;
  busy: boolean;
  blocked: boolean;
  onApply: () => void;
}) {
  const { t } = useI18n();
  const copy = t.settings.systemWide;
  const titleId = useId();
  const bodyId = useId();

  if (done) {
    return (
      <p role="status" className="px-4 py-3 text-[12.5px] leading-snug text-mint">
        {copy.applied}
      </p>
    );
  }
  return (
    <div role="group" aria-labelledby={titleId} aria-describedby={bodyId} className="flex flex-col gap-2.5 px-4 py-3.5">
      <div className="flex gap-2.5">
        <ListChecks aria-hidden="true" size={16} className="mt-0.5 shrink-0 text-ember" />
        <div className="min-w-0">
          <p id={titleId} className="text-[14px] font-medium">
            {copy.pendingTitle}
          </p>
          <p id={bodyId} className="text-[12.5px] leading-snug text-muted">
            {missing ? copy.missingBody : copy.pendingBody}
          </p>
        </div>
      </div>
      <Button variant="primary" className="self-start" loading={busy} disabled={blocked && !busy} onClick={onApply}>
        {copy.applyAction}
      </Button>
    </div>
  );
}

function CustomDomains({
  selection,
  onChange,
}: {
  selection: SystemWideSettings;
  onChange: (customDomains: string[]) => void;
}) {
  const { t } = useI18n();
  const copy = t.settings.systemWide;
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<Problem | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const titleId = useId();
  const hintId = useId();
  const inputId = useId();
  const feedbackId = useId();
  const domains = selection.customDomains;
  const full = domains.length >= MAX_CUSTOM_DOMAINS;

  const submit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (full) {
      setProblem("full");
      return;
    }
    const check = normalizeAppDomain(draft);
    if (!check.ok) {
      setProblem(check.problem);
      return;
    }
    const enabledPresets = APP_PRESET_IDS.filter((id) => selection.presets[id]).flatMap((id) => APP_PRESETS[id]);
    if (isCoveredBy(check.domain, enabledPresets)) {
      setProblem("preset");
      return;
    }
    if (isCoveredBy(check.domain, domains)) {
      setProblem("duplicate");
      return;
    }
    sound.play("click");
    onChange([...domains, check.domain]);
    setDraft("");
    setAdded(check.domain);
  };

  const remove = (domain: string) => {
    sound.play("click");
    setAdded(null);
    onChange(domains.filter((item) => item !== domain));
  };

  const nothingRouted = domains.length === 0 && !APP_PRESET_IDS.some((id) => selection.presets[id]);

  return (
    <div className="flex flex-col gap-2.5 px-4 py-3.5">
      <RowText title={copy.customTitle} description={copy.customHint} titleId={titleId} descriptionId={hintId} />
      <form onSubmit={submit} className="flex items-center gap-2" aria-labelledby={titleId}>
        <label htmlFor={inputId} className="sr-only">
          {copy.customLabel}
        </label>
        <input
          id={inputId}
          type="text"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          maxLength={300}
          value={draft}
          placeholder={copy.customPlaceholder}
          onChange={(event) => {
            // Typing again clears the old verdict.
            setDraft(event.target.value);
            setProblem(null);
            setAdded(null);
          }}
          aria-invalid={problem !== null || undefined}
          aria-describedby={`${hintId} ${feedbackId}`}
          className={cx(
            "h-10 min-w-0 flex-1 rounded-xl border bg-coal/60 px-3 text-[14px] placeholder:text-muted/70",
            problem ? "border-danger/60" : "border-line",
          )}
        />
        <Button type="submit" icon={Plus} disabled={full}>
          {copy.customAdd}
        </Button>
      </form>
      <p id={feedbackId} role="status" className="text-[12px] leading-snug">
        {problem ? (
          <span className="text-danger">{copy.problems[problem]}</span>
        ) : added ? (
          <span className="text-mint">{copy.customAdded(added)}</span>
        ) : nothingRouted ? (
          <span className="text-muted">{copy.emptyList}</span>
        ) : (
          <span className="text-muted">{copy.customCount(String(domains.length), String(MAX_CUSTOM_DOMAINS))}</span>
        )}
      </p>
      {domains.length > 0 && (
        <ul aria-label={copy.customTitle} className="flex flex-wrap gap-1.5">
          {domains.map((domain) => (
            <li
              key={domain}
              className="flex max-w-full items-center gap-1 rounded-lg bg-raised py-1 pr-1 pl-2.5 text-[13px]"
            >
              <span className="truncate">{domain}</span>
              <button
                type="button"
                onClick={() => remove(domain)}
                aria-label={copy.customRemove(domain)}
                className="grid size-6 shrink-0 place-items-center rounded-md text-muted hover:bg-line hover:text-bone"
              >
                <X aria-hidden="true" size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
