import type { Settings } from "@shared/ipc";
import { createContext, use, useEffect, useMemo, type ReactNode } from "react";
import { useSettings } from "@/features/settings/settings-provider";
import { en } from "./messages/en";
import { tr, type Messages } from "./messages/tr";

export type Language = Settings["language"];

const catalogs: Record<Language, Messages> = { tr, en };

interface I18nValue {
  t: Messages;
  lang: Language;
  locale: string;
}

const I18nContext = createContext<I18nValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const { settings } = useSettings();
  const lang: Language = settings.language === "en" ? "en" : "tr";

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const value = useMemo(() => ({ t: catalogs[lang], lang, locale: catalogs[lang].locale }), [lang]);
  return <I18nContext value={value}>{children}</I18nContext>;
}

export function useI18n(): I18nValue {
  const ctx = use(I18nContext);
  if (!ctx) throw new Error("useI18n must be used inside <I18nProvider>");
  return ctx;
}
