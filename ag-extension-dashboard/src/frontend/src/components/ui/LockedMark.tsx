import React from 'react';
import { Lock } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';

/** The padlock on a button whose screen is outside the plan, as in the tab bar; read out in words. */
export const LockedMark: React.FC = () => {
  const { t } = useLanguage();
  return (
    <>
      <Lock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
      <span className="sr-only">{t('plan_gate_not_in_account', { defaultValue: 'Not included in your account yet' })}</span>
    </>
  );
};
