import { appLocale } from '@/lib/appLocale';

/** A check's date and time in the reader's language, for the history and a reopened result. */
export const formatWhen = (iso: string) => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(appLocale(), { dateStyle: 'medium', timeStyle: 'short' });
};
