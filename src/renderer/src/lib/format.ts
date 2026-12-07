/** Pure formatting helpers. Locale-aware through `Intl`, no dependencies. */

const numberFormats = new Map<string, Intl.NumberFormat>();

function numberFormat(locale: string, maxFraction: number): Intl.NumberFormat {
  const key = `${locale}|${maxFraction}`;
  let format = numberFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, {
      minimumFractionDigits: 0,
      maximumFractionDigits: maxFraction,
    });
    numberFormats.set(key, format);
  }
  return format;
}

export function formatInteger(value: number, locale: string): string {
  return numberFormat(locale, 0).format(Math.max(0, Math.round(value)));
}

/** 1536 → "1,5 KB" (tr) / "1.5 KB" (en). Binary steps, one decimal below 100. */
export function formatBytes(bytes: number, locale: string, units: readonly string[]): string {
  let value = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1;
  return `${numberFormat(locale, digits).format(value)} ${units[unit] ?? ""}`.trim();
}

export function formatRate(
  bytesPerSecond: number,
  locale: string,
  units: readonly string[],
  perSecond: string,
): string {
  return `${formatBytes(bytesPerSecond, locale, units)}${perSecond}`;
}

/** Elapsed time as HH:MM:SS (fixed width so the timer never shifts). */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return [h, m, s].map((n) => String(n).padStart(2, "0")).join(":");
}

/** Wall-clock time of an epoch ms value, 24h with seconds. */
export function formatClock(epochMs: number, locale: string): string {
  return new Date(epochMs).toLocaleTimeString(locale, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}
