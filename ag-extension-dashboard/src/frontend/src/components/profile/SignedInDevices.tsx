import React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MonitorSmartphone } from 'lucide-react';
import toast from 'react-hot-toast';
import { fetchSignedInDevices, signOutDevice, signOutOtherDevices } from '@/api/authService';
import { getApiErrorMessage } from '@/lib/apiError';
import { appLocale } from '@/lib/appLocale';
import { useLanguage } from '@/lib/LanguageContext';
import { useAppStore } from '@/store/useAppStore';

const CARD = 'p-4 rounded-xl bg-slate-50 dark:bg-theme-bg-tertiary/60 border border-slate-200 dark:border-white/[0.12]';
const TEXT_BUTTON = 'min-h-9 px-2 -mx-2 rounded-md text-xs font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/30 disabled:opacity-50';

/** Profile → Security: the devices signed in to this account, with a way to sign the others out. */
export const SignedInDevices: React.FC = () => {
  const { t } = useLanguage();
  const queryClient = useQueryClient();
  // Per account, so another account signed in on this browser never sees the previous list.
  const devicesKey = ['auth', 'signed-in-devices', useAppStore(s => s.user?.id ?? null)];
  const devices = useQuery({ queryKey: devicesKey, queryFn: fetchSignedInDevices });
  const onSignOutError = (error: unknown) =>
    toast.error(getApiErrorMessage(error, t('profile_devices_sign_out_failed', "Couldn't sign that device out. Try again.")));
  const refresh = () => queryClient.invalidateQueries({ queryKey: devicesKey });
  const signOutOne = useMutation({ mutationFn: (id: string) => signOutDevice(id), onSuccess: refresh, onError: onSignOutError });
  const signOutOthers = useMutation({ mutationFn: signOutOtherDevices, onSuccess: refresh, onError: onSignOutError });
  const busy = signOutOne.isPending || signOutOthers.isPending;
  const others = (devices.data ?? []).filter(device => !device.isCurrent);
  const listsThisDevice = (devices.data ?? []).some(device => device.isCurrent);

  return (
    <section className={`${CARD} space-y-3`} aria-labelledby="signed-in-devices-heading">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <MonitorSmartphone className="w-4 h-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          <h4 id="signed-in-devices-heading" className="text-xs font-medium text-slate-800 dark:text-theme-text-primary">
            {t('ui_security_settings_modal_active_logged_in_devices')}
          </h4>
        </div>
        {others.length > 0 && (
          <button type="button" className={TEXT_BUTTON} disabled={busy} onClick={() => signOutOthers.mutate()}>
            {t('ui_security_settings_modal_revoke_all_other_devices')}
          </button>
        )}
      </div>

      {devices.isPending && <p className="text-xs text-slate-500 dark:text-theme-text-muted">{t('common_loading')}</p>}
      {devices.isError && (
        <div className="flex items-center justify-between gap-3 text-xs text-rose-700 dark:text-rose-300" role="alert">
          <span>{t('profile_devices_load_failed', "Couldn't load your signed-in devices.")}</span>
          <button type="button" className="font-medium underline underline-offset-2" onClick={() => devices.refetch()}>
            {t('action_try_again')}
          </button>
        </div>
      )}

      {devices.data && (
        <ul className="divide-y divide-slate-200 dark:divide-white/[0.08]">
          {devices.data.map(device => (
            <li key={device.id} className="py-2.5 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-sm text-slate-800 dark:text-theme-text-primary">
                  <span className="truncate">{device.device || t('users_history_unknown_device')}</span>
                  {device.isCurrent && (
                    <span className="shrink-0 px-2 py-0.5 text-[11px] rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">
                      {t('ui_security_settings_modal_current_device')}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 dark:text-theme-text-muted">
                  {[device.location, device.ipAddress].filter(Boolean).join(' • ')}
                  {(device.location || device.ipAddress) && ' • '}
                  {/* Sign-in time: the server does not record later activity on a session. */}
                  {t('profile_devices_signed_in', 'Signed in {date}', {
                    date: new Date(device.createdAt).toLocaleString(appLocale(), { dateStyle: 'medium', timeStyle: 'short' }),
                  })}
                </p>
              </div>
              {!device.isCurrent && (
                <button type="button" className={`${TEXT_BUTTON} shrink-0`} disabled={busy} onClick={() => signOutOne.mutate(device.id)}>
                  {t('profile_sign_out')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {devices.data && others.length === 0 && (
        <p className="text-xs text-slate-500 dark:text-theme-text-muted">
          {listsThisDevice
            ? t('profile_devices_only_this', 'Only this device is signed in.')
            : t('profile_devices_none_other', 'No other devices are signed in.')}
        </p>
      )}
    </section>
  );
};
