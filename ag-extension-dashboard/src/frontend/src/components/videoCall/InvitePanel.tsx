import { useId } from 'react';
import { Copy, Share2 } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';
import { copyWithToast } from '@/lib/copyText';
import { callInviteLink } from './callLinks';
import { CALL_MUTED, CALL_PANEL, CALL_SECONDARY, CALL_TEXT } from './callStyles';

/** Whether this browser can hand the link to the phone's share sheet (WhatsApp, SMS and the like). */
const canShare = (): boolean => typeof navigator !== 'undefined' && typeof navigator.share === 'function';

/** The link a farmer opens to join, shown in full, with Copy and, where the browser can, Share. */
export function InvitePanel({ roomId }: { roomId: string }) {
  const { t } = useLanguage();
  const fieldId = useId();
  const link = callInviteLink(roomId);

  const copy = () => {
    void copyWithToast(link, t('call_link_copied_toast', { defaultValue: 'Invite link copied. Send it to the farmer to join this call.' }));
  };

  const share = async () => {
    try {
      await navigator.share({ title: t('call_window_title', { defaultValue: 'Video call' }), text: t('call_share_text', { defaultValue: 'Join my video call on GPExts' }), url: link });
    } catch (error) {
      // Closing the share sheet is not a failure; anything else falls back to copying.
      if (!(error instanceof DOMException && error.name === 'AbortError')) copy();
    }
  };

  return (
    <section className={`${CALL_PANEL} p-4 flex flex-col gap-3 self-start`} aria-labelledby={`${fieldId}-title`}>
      <div>
        <h3 id={`${fieldId}-title`} className={`text-base font-medium ${CALL_TEXT}`}>
          {t('call_invite_title', { defaultValue: 'Invite the farmer' })}
        </h3>
        <p className={`mt-1 text-sm leading-5 ${CALL_MUTED}`}>
          {t('call_invite_hint', { defaultValue: 'Send this link. The farmer signs in, then joins from their phone.' })}
        </p>
      </div>
      <label htmlFor={fieldId} className="sr-only">{t('call_invite_link_label', { defaultValue: 'Invite link' })}</label>
      <input
        id={fieldId}
        readOnly
        value={link}
        onFocus={event => event.currentTarget.select()}
        className="w-full h-10 px-3 rounded-lg font-mono text-xs text-slate-700 dark:text-theme-text-secondary bg-white dark:bg-theme-bg-primary border border-slate-900/[0.1] dark:border-white/[0.1] truncate focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70"
      />
      <div className="flex gap-2">
        <button type="button" onClick={copy} className={`${CALL_SECONDARY} flex-1`}>
          <Copy className="w-4 h-4" aria-hidden="true" />
          {t('call_copy_link', { defaultValue: 'Copy link' })}
        </button>
        {canShare() && (
          <button type="button" onClick={() => void share()} className={`${CALL_SECONDARY} flex-1`}>
            <Share2 className="w-4 h-4" aria-hidden="true" />
            {t('call_share_link', { defaultValue: 'Share' })}
          </button>
        )}
      </div>
    </section>
  );
}
