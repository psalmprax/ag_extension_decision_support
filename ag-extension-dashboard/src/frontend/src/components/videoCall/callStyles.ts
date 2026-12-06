/** Shared classes for the video call window, so its parts look like one piece in both themes. */
export const CALL_TEXT = 'text-slate-900 dark:text-theme-text-primary';
export const CALL_MUTED = 'text-slate-600 dark:text-theme-text-muted';
export const CALL_PANEL = 'rounded-xl border border-slate-900/[0.08] dark:border-white/[0.08] bg-slate-50 dark:bg-theme-bg-secondary';
/** Video sits on a dark stage in both themes, as any video player does. */
export const CALL_STAGE = 'relative overflow-hidden rounded-xl bg-slate-950 text-white aspect-video w-full';
/** A solid ring with at least 3:1 contrast: emerald-600 on light surfaces, emerald-400 on dark ones. */
export const CALL_FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 dark:focus-visible:ring-emerald-400';
/** emerald-700: white text on it passes WCAG AA (5.5:1), where emerald-600 does not. */
export const CALL_PRIMARY = `inline-flex items-center justify-center gap-2 h-11 px-5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-medium transition-colors disabled:opacity-60 disabled:cursor-wait ${CALL_FOCUS}`;
export const CALL_SECONDARY = `inline-flex items-center justify-center gap-2 h-10 px-3 rounded-lg border border-slate-900/[0.12] dark:border-white/[0.12] bg-white dark:bg-theme-bg-tertiary text-slate-800 dark:text-theme-text-primary text-sm font-medium hover:bg-slate-100 dark:hover:bg-white/[0.06] transition-colors ${CALL_FOCUS}`;
/** Round buttons in the call's control bar, on the dark stage. */
export const CALL_CONTROL = `inline-flex items-center justify-center w-12 h-12 rounded-full transition-colors ${CALL_FOCUS}`;
