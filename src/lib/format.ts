// Formatage français centralisé : nombres, prix, durées et dates.
// Intl insère lui-même les espaces insécables (« 12 540 », « 79 € », « 75 % »).

const LOCALE = "fr-FR";

const numberFmt = new Intl.NumberFormat(LOCALE);
const priceFmt = new Intl.NumberFormat(LOCALE, {
  style: "currency",
  currency: "EUR",
  maximumFractionDigits: 0,
});
const compactPriceFmt = new Intl.NumberFormat(LOCALE, {
  style: "currency",
  currency: "EUR",
  notation: "compact",
  maximumFractionDigits: 1,
});
const percentFmt = new Intl.NumberFormat(LOCALE, { style: "percent", maximumFractionDigits: 0 });
const dateFmt = new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "long", year: "numeric" });
const shortDateFmt = new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "short", year: "numeric" });
const monthYearFmt = new Intl.DateTimeFormat(LOCALE, { month: "long", year: "numeric" });
const monthShortFmt = new Intl.DateTimeFormat(LOCALE, { month: "short" });
const relativeFmt = new Intl.RelativeTimeFormat(LOCALE, { numeric: "auto" });

export const NBSP = "\u00a0";

export function formatNumber(value: number): string {
  return numberFmt.format(value);
}

export function isFree(priceEur: number | null | undefined): boolean {
  return priceEur === null || priceEur === undefined || priceEur <= 0;
}

export function formatPrice(priceEur: number | null | undefined): string {
  return isFree(priceEur) ? "Gratuit" : priceFmt.format(priceEur as number);
}

export function formatMoney(amountEur: number): string {
  return priceFmt.format(amountEur);
}

export function formatMoneyCompact(amountEur: number): string {
  return compactPriceFmt.format(amountEur);
}

/** `value` est un pourcentage entre 0 et 100. */
export function formatPercent(value: number): string {
  return percentFmt.format(value / 100);
}

/** 45 → « 45 min », 150 → « 2 h 30 », 120 → « 2 h ». */
export function formatDuration(minutes: number): string {
  const total = Math.max(0, Math.round(minutes));
  if (total < 60) return `${total}${NBSP}min`;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return m === 0 ? `${h}${NBSP}h` : `${h}${NBSP}h${NBSP}${String(m).padStart(2, "0")}`;
}

/** Durée totale arrondie à l'heure, pour les cartes : « 24 h ». */
export function formatHours(minutes: number): string {
  const h = minutes / 60;
  if (h < 1) return formatDuration(minutes);
  return `${numberFmt.format(Math.round(h))}${NBSP}h`;
}

export function formatDate(iso: string): string {
  return dateFmt.format(new Date(iso));
}

/** Jour sans heure (« AAAA-MM-JJ ») : lu à minuit local, sans décalage de fuseau. */
export function formatDay(day: string): string {
  return formatDate(`${day}T00:00`);
}

const dateTimeFmt = new Intl.DateTimeFormat(LOCALE, {
  day: "numeric",
  month: "long",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** « 15 janvier 2027 à 09:30 », dans le fuseau du navigateur. */
export function formatDateTime(iso: string): string {
  return dateTimeFmt.format(new Date(iso));
}

const timeFmt = new Intl.DateTimeFormat(LOCALE, { hour: "2-digit", minute: "2-digit" });
const weekdayFmt = new Intl.DateTimeFormat(LOCALE, { weekday: "long", day: "numeric", month: "long" });

/** « 09:30 », dans le fuseau du navigateur. */
export function formatTime(date: Date): string {
  return timeFmt.format(date);
}

/** « jeudi 24 décembre ». */
export function formatWeekday(date: Date): string {
  return weekdayFmt.format(date);
}

/** Valeur d'un champ `datetime-local` (heure locale du navigateur) ↔ ISO 8601 UTC. */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function formatShortDate(iso: string): string {
  return shortDateFmt.format(new Date(iso));
}

export function formatMonthYear(iso: string): string {
  return monthYearFmt.format(new Date(iso));
}

/** « janv. », « févr. »… sans point final superflu. */
export function formatMonthShort(date: Date): string {
  const label = monthShortFmt.format(date);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

const RELATIVE_UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["week", 7 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
];

/** « il y a 2 heures », « hier », « à l'instant ». */
export function formatRelative(iso: string, now: Date = new Date()): string {
  const seconds = Math.round((new Date(iso).getTime() - now.getTime()) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 60) return "à l'instant";
  for (const [unit, size] of RELATIVE_UNITS) {
    if (abs >= size) return relativeFmt.format(Math.round(seconds / size), unit);
  }
  return "à l'instant";
}

export function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${formatNumber(count)}${NBSP}${count > 1 ? pluralForm : singular}`;
}

/** Initiales pour les avatars : « Marie Dupont » → « MD ». */
export function initials(firstName: string, lastName: string): string {
  return `${firstName.charAt(0)}${lastName.charAt(0)}`.toUpperCase();
}

/** Recherche insensible à la casse et aux accents. */
export function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}
