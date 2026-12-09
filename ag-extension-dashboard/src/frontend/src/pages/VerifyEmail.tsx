import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AuthNarrowFrame } from '@/components/auth/AuthLayout';
import { Loader2, CheckCircle, AlertCircle } from 'lucide-react';
import { verifyEmail } from '@/api/authService';
import { getApiErrorMessage } from '@/lib/apiError';
import { useLanguage } from '@/lib/LanguageContext';

export const VerifyEmail: React.FC = () => {
  const { t } = useLanguage();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [status, setStatus] = useState<'pending' | 'success' | 'error'>('pending');
  const [message, setMessage] = useState('Verifying your email…');

  useEffect(() => {
    if (!token) {
      setStatus('error');
      setMessage('This verification link is missing its token.');
      return;
    }
    verifyEmail(token)
      .then(res => {
        setStatus(res.success ? 'success' : 'error');
        setMessage(res.success ? 'Your email is verified. You can sign in now.' : res.error || 'Verification failed.');
      })
      .catch(err => {
        setStatus('error');
        setMessage(getApiErrorMessage(err, 'Verification link is invalid or has expired.'));
      });
  }, [token]);

  return (
    <AuthNarrowFrame label={t('verify_email_page_label', { defaultValue: 'Confirm your email' })}>
      <div className="w-full max-w-md bg-white dark:bg-theme-bg-tertiary rounded-lg shadow-2xl p-8 text-center space-y-4">
        {status === 'pending' && <Loader2 className="w-10 h-10 mx-auto animate-spin text-primary-600" />}
        {status === 'success' && <CheckCircle className="w-10 h-10 mx-auto text-green-600" />}
        {status === 'error' && <AlertCircle className="w-10 h-10 mx-auto text-red-600" />}
        <h1 className="text-lg font-medium text-gray-900 dark:text-theme-text-primary">{t('verify_email_page_label', { defaultValue: 'Confirm your email' })}</h1>
        <p className="text-sm text-gray-700 dark:text-theme-text-secondary">{message}</p>
        <button type="button" onClick={() => navigate('/login')} className="w-full py-3 bg-primary-600 hover:bg-primary-700 text-white font-medium rounded-lg transition-colors">
          {t('ui_verify_email_go_to_sign_in')}
        </button>
      </div>
    </AuthNarrowFrame>
  );
};

export default VerifyEmail;
