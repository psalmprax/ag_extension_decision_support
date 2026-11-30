import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  X,
  User as UserIcon,
  MapPin,
  Shield,
  Save,
  Loader2,
  Lock,
  KeyRound,
  Sliders,
  Trash2,
  Check,
  Smartphone,
  UserCheck,
  AlertTriangle,
  Download,
} from 'lucide-react';
import { NotificationPreferencesSection } from '@/components/settings/NotificationPreferencesSection';
import { useNotificationPreferences } from '@/hooks/useNotificationPreferences';
import { useLanguage } from '@/lib/LanguageContext';
import { Language } from '@/lib/i18n';
import { useAppStore, type ProfileSettings } from '@/store/useAppStore';
import toast from 'react-hot-toast';
import apiClient from '@/api/client';
import { logout } from '@/api/authService';
import { PasswordChangeInput } from '@/components/profile/PasswordChangeInput';
import { SignedInDevices } from '@/components/profile/SignedInDevices';
import { AVATAR_PRESETS, DEFAULT_PREFERENCES, getSavedProfileData, saveProfileLocally } from './profileDefaults';
import { TAB_ROW, tabButtonClass } from '@/components/ui/controlStyles';

const PROFILE_TABS = [
  { id: 'profile', label: 'ui_profile_modal_profile_avatar', icon: UserIcon },
  { id: 'preferences', label: 'common_preferences', icon: Sliders },
  { id: 'security', label: 'ui_profile_modal_security_account', icon: Lock },
] as const;
import { saveBlob } from '@/lib/saveBlob';
import { safeStorage } from '@/lib/safeStorage';

interface ProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
}

type TabType = 'profile' | 'preferences' | 'security';

export const ProfileModal: React.FC<ProfileModalProps> = ({ isOpen, onClose }) => {
  const { t, language, setLanguage } = useLanguage();
  const { user, setUser } = useAppStore();
  const [activeTab, setActiveTab] = useState<TabType>('profile');
  const [isEditing, setIsEditing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  // Form State
  const [formData, setFormData] = useState({
    firstName: '',
    lastName: '',
    username: '',
    email: '',
    phone: '',
    region: '',
    avatarId: 'agronomist',
  });

  // Preferences State
  const [preferences, setPreferences] = useState(DEFAULT_PREFERENCES);
  const notifications = useNotificationPreferences();

  // Security State
  const [passwordState, setPasswordState] = useState({
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
  });
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteConfirmation, setDeleteConfirmation] = useState('');
  const [isDeleting, setIsDeleting] = useState(false);
  const [isExporting, setIsExporting] = useState(false);

  useEffect(() => {
    if (!user || !isOpen) return;
    const { parsedPrefs, savedAvatar, savedUsername, savedPhone } = getSavedProfileData(user);

    setFormData({
      firstName: user.firstName || '',
      lastName: user.lastName || '',
      username: savedUsername,
      email: user.email || '',
      phone: user.phone || savedPhone,
      region: user.region || '',
      avatarId: savedAvatar,
    });

    setPreferences({ ...DEFAULT_PREFERENCES, ...parsedPrefs });
    setIsEditing(false);
    setShowDeleteConfirm(false);
  }, [user, isOpen]);

  const handleSaveProfile = async () => {
    setIsSaving(true);
    try {
      const profileSettings = {
        handle: formData.username.trim() || undefined,
        avatarId: formData.avatarId,
        areaUnit: preferences.areaUnit,
        tempUnit: preferences.tempUnit,
        highContrast: preferences.highContrast,
      } as ProfileSettings;
      // Saved on the account, so the handle and avatar follow the user to other devices.
      await apiClient.patch('/auth/me', {
        firstName: formData.firstName,
        lastName: formData.lastName,
        phone: formData.phone,
        profileSettings,
      });
      const personalizationSaved = saveProfileLocally(user?.id, formData, preferences);
      window.dispatchEvent(new Event('gpexts:avatar-updated'));

      if (user) {
        setUser({
          ...user,
          firstName: formData.firstName,
          lastName: formData.lastName,
          email: formData.email,
          phone: formData.phone,
          profileSettings: { ...user.profileSettings, ...profileSettings },
        });
      }

      setIsEditing(false);
      toast.success(personalizationSaved
        ? 'Profile and preferences updated successfully'
        : 'Profile updated, but device preferences could not be saved.');
    } catch (error) {
      console.error('Failed to update profile:', error);
      toast.error('Failed to update profile. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passwordState.currentPassword || !passwordState.newPassword) {
      toast.error('Please enter your current and new password');
      return;
    }
    if (passwordState.newPassword.length < 10 || !/[a-zA-Z]/.test(passwordState.newPassword) || !/\d/.test(passwordState.newPassword)) {
      toast.error('New password must be at least 10 characters and include a letter and a number');
      return;
    }
    if (passwordState.newPassword !== passwordState.confirmPassword) {
      toast.error('New passwords do not match');
      return;
    }
    try {
      await apiClient.post('/account/password', {
        currentPassword: passwordState.currentPassword,
        newPassword: passwordState.newPassword,
      });
      toast.success('Password updated. Please sign in again.');
      setPasswordState({ currentPassword: '', newPassword: '', confirmPassword: '' });
      await logout();
      safeStorage.remove('user');
      setUser(null);
      window.location.href = '/login';
    } catch {
      toast.error('Password could not be updated. Check your current password and try again.');
    }
  };

  const handleAccountDeletion = async () => {
    if (deleteConfirmation !== 'DELETE MY ACCOUNT') {
      toast.error('Enter DELETE MY ACCOUNT to confirm account deletion.');
      return;
    }
    setIsDeleting(true);
    try {
      await apiClient.delete('/account', {
        data: {
          confirm: deleteConfirmation,
          ...(deletePassword ? { password: deletePassword } : {}),
        },
      });
      toast.success('Account deleted. Your session has ended.');
      await logout();
      safeStorage.remove('user');
      setUser(null);
      window.location.href = '/login';
    } catch {
      toast.error('Account deletion failed. Verify your password and try again.');
    } finally {
      setIsDeleting(false);
    }
  };

  const handleAccountExport = async () => {
    setIsExporting(true);
    try {
      const response = await apiClient.get('/account/export', { responseType: 'blob' });
      saveBlob(response.data as Blob, 'gpexts-personal-data.json');
      toast.success('Your account data export has downloaded.');
    } catch {
      toast.error('Account data export failed. Please try again.');
    } finally {
      setIsExporting(false);
    }
  };

  const selectedAvatar = AVATAR_PRESETS.find(a => a.id === formData.avatarId) || AVATAR_PRESETS[0];
  const SelectedIcon = selectedAvatar.icon;

  if (!user) return null;

  return (
    <AnimatePresence>
      {isOpen && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-slate-950/80 backdrop-blur-md z-[80]"
          />
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            className="fixed inset-0 z-[90] flex items-center justify-center p-3 sm:p-4"
          >
            <div className="bg-white dark:bg-theme-bg-secondary border border-slate-200 dark:border-white/10 text-slate-900 dark:text-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[calc(100dvh-2rem)] sm:max-h-[88vh] flex flex-col overflow-hidden">
              {/* Header */}
              <div className="relative p-5 sm:p-6 bg-slate-50 dark:bg-white/[0.03] border-b border-slate-900/[0.08] dark:border-white/[0.08] shrink-0">
                <button
                  onClick={onClose}
                  className="absolute top-4 end-4 p-2 rounded-xl text-slate-500 hover:bg-slate-900/[0.06] dark:text-white/60 dark:hover:bg-white/10 transition-colors"
                  aria-label="Close modal"
                >
                  <X className="w-5 h-5" />
                </button>
                <div className="flex items-center gap-4">
                  <div className="relative group">
                    <div className="w-16 h-16 sm:w-20 sm:h-20 bg-white dark:bg-white/[0.06] rounded-2xl flex items-center justify-center border border-slate-900/[0.08] dark:border-white/[0.08] shrink-0">
                      <SelectedIcon className="w-7 h-7 text-emerald-700 dark:text-emerald-400" strokeWidth={1.5} aria-hidden="true" />
                    </div>
                    <span className="absolute -bottom-1 -end-1 p-1 bg-white dark:bg-theme-bg-secondary rounded-full border border-slate-900/[0.08] dark:border-white/[0.1]">
                      <UserCheck className="w-3 h-3 text-emerald-600" />
                    </span>
                  </div>

                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="text-xl sm:text-2xl font-medium truncate">
                        {formData.firstName || user.firstName} {formData.lastName || user.lastName}
                      </h2>
                    </div>
                    <p className="text-xs sm:text-sm text-slate-500 dark:text-white/60 font-mono">@{formData.username}</p>
                    <div className="flex items-center gap-2 mt-1.5">
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-slate-900/[0.06] dark:bg-white/10 text-slate-700 dark:text-white/80 text-xs font-medium">
                        <Shield className="w-3 h-3" />
                        <span className="capitalize">{user.role?.replace('_', ' ') || 'Extension Officer'}</span>
                      </span>
                      <span className="text-xs text-slate-500 dark:text-white/60 flex items-center gap-1 truncate">
                        <MapPin className="w-3 h-3 shrink-0" />
                        <span className="truncate">{formData.region}</span>
                      </span>
                    </div>
                  </div>
                </div>

                {/* Tabs */}
                <div className={`${TAB_ROW} mt-5`} role="tablist">
                  {PROFILE_TABS.map(tab => (
                    <button
                      key={tab.id}
                      role="tab"
                      aria-selected={activeTab === tab.id}
                      onClick={() => setActiveTab(tab.id)}
                      className={tabButtonClass(activeTab === tab.id)}
                    >
                      <tab.icon className="w-4 h-4" aria-hidden="true" />
                      <span>{t(tab.label)}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Scrollable Tab Content */}
              <div className="p-5 sm:p-6 overflow-y-auto space-y-6 flex-1">
                {activeTab === 'profile' && (
                  <div className="space-y-6">
                    {/* Avatar Picker (QA #23) */}
                    <div>
                      <label className="text-xs font-medium text-slate-700 dark:text-theme-text-secondary block mb-2">
                        {t('ui_profile_modal_select_field_avatar_persona')}
                      </label>
                      <div className="grid grid-cols-3 sm:grid-cols-6 gap-2.5">
                        {AVATAR_PRESETS.map(preset => {
                          const isSelected = formData.avatarId === preset.id;
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              onClick={() => setFormData(prev => ({ ...prev, avatarId: preset.id }))}
                              className={`p-2.5 rounded-xl border flex flex-col items-center gap-1 text-center transition-all ${
                                isSelected
                                  ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 ring-2 ring-emerald-500/30'
                                  : 'border-slate-200 dark:border-white/[0.12] hover:border-slate-300 dark:hover:border-white/[0.12] bg-slate-50 dark:bg-theme-bg-tertiary/60'
                              }`}
                            >
                              <preset.icon className="w-[18px] h-[18px] text-slate-700 dark:text-theme-text-primary" strokeWidth={1.5} aria-hidden="true" />
                              <span className="text-[10px] font-medium text-slate-700 dark:text-theme-text-secondary truncate w-full">
                                {preset.label}
                              </span>
                              {isSelected && (
                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 mt-0.5" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Inputs */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="text-xs font-medium text-slate-700 dark:text-theme-text-secondary">
                          {t('common_first_name') || 'First name'}
                        </label>
                        <input
                          type="text"
                          disabled={!isEditing}
                          value={formData.firstName}
                          onChange={e => setFormData(prev => ({ ...prev, firstName: e.target.value }))}
                          className="w-full mt-1 px-3.5 py-2.5 bg-slate-50 dark:bg-theme-bg-tertiary border border-slate-300 dark:border-white/[0.12] rounded-xl focus:ring-2 focus:ring-emerald-500 focus:bg-white dark:focus:bg-theme-bg-secondary text-slate-900 dark:text-white outline-none transition-colors text-sm disabled:opacity-75 disabled:cursor-not-allowed"
                        />
                      </div>

                      <div>
                        <label className="text-xs font-medium text-slate-700 dark:text-theme-text-secondary">
                          {t('common_last_name') || 'Last name'}
                        </label>
                        <input
                          type="text"
                          disabled={!isEditing}
                          value={formData.lastName}
                          onChange={e => setFormData(prev => ({ ...prev, lastName: e.target.value }))}
                          className="w-full mt-1 px-3.5 py-2.5 bg-slate-50 dark:bg-theme-bg-tertiary border border-slate-300 dark:border-white/[0.12] rounded-xl focus:ring-2 focus:ring-emerald-500 focus:bg-white dark:focus:bg-theme-bg-secondary text-slate-900 dark:text-white outline-none transition-colors text-sm disabled:opacity-75 disabled:cursor-not-allowed"
                        />
                      </div>

                      <div>
                        <label className="text-xs font-medium text-slate-700 dark:text-theme-text-secondary">
                          {t('ui_profile_modal_custom_handle_this_device')}
                        </label>
                        <div className="relative mt-1">
                          <span className="absolute inset-y-0 start-0 ps-3 flex items-center text-slate-400 text-sm">@</span>
                          <input
                            type="text"
                            disabled={!isEditing}
                            value={formData.username}
                            onChange={e => setFormData(prev => ({ ...prev, username: e.target.value }))}
                            className="w-full ps-8 pe-3.5 py-2.5 bg-slate-50 dark:bg-theme-bg-tertiary border border-slate-300 dark:border-white/[0.12] rounded-xl focus:ring-2 focus:ring-emerald-500 focus:bg-white dark:focus:bg-theme-bg-secondary text-slate-900 dark:text-white outline-none transition-colors text-sm disabled:opacity-75 disabled:cursor-not-allowed"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="text-xs font-medium text-slate-700 dark:text-theme-text-secondary">
                          {t('login_email')}
                        </label>
                        <div className="relative mt-1">
                          <input
                            type="email"
                            disabled
                            value={formData.email}
                            onChange={e => setFormData(prev => ({ ...prev, email: e.target.value }))}
                            className="w-full ps-3.5 pe-8 py-2.5 bg-slate-50 dark:bg-theme-bg-tertiary border border-slate-300 dark:border-white/[0.12] rounded-xl focus:ring-2 focus:ring-emerald-500 focus:bg-white dark:focus:bg-theme-bg-secondary text-slate-900 dark:text-white outline-none transition-colors text-sm disabled:opacity-75 disabled:cursor-not-allowed"
                          />
                          <span className="absolute inset-y-0 end-0 pe-3 flex items-center text-emerald-500">
                            <Check className="w-4 h-4" />
                          </span>
                        </div>
                      </div>

                      <div>
                        <label className="text-xs font-medium text-slate-700 dark:text-theme-text-secondary">
                          {t('ui_profile_modal_field_mobile_number_sms_bot_link')}
                        </label>
                        <div className="relative mt-1">
                          <input
                            type="text"
                            disabled={!isEditing}
                            value={formData.phone}
                            onChange={e => setFormData(prev => ({ ...prev, phone: e.target.value }))}
                            className="w-full ps-9 pe-3.5 py-2.5 bg-slate-50 dark:bg-theme-bg-tertiary border border-slate-300 dark:border-white/[0.12] rounded-xl focus:ring-2 focus:ring-emerald-500 focus:bg-white dark:focus:bg-theme-bg-secondary text-slate-900 dark:text-white outline-none transition-colors text-sm disabled:opacity-75 disabled:cursor-not-allowed"
                          />
                          <span className="absolute inset-y-0 start-0 ps-3 flex items-center text-slate-400">
                            <Smartphone className="w-4 h-4" />
                          </span>
                        </div>
                      </div>

                      <div>
                        <label className="text-xs font-medium text-slate-700 dark:text-theme-text-secondary">
                          {t('common_region') || 'Assigned District / Region'}
                        </label>
                        <div className="relative mt-1">
                          <input
                            type="text"
                            disabled
                            value={formData.region}
                            className="w-full ps-9 pe-3.5 py-2.5 bg-slate-50 dark:bg-theme-bg-tertiary border border-slate-300 dark:border-white/[0.12] rounded-xl focus:ring-2 focus:ring-emerald-500 focus:bg-white dark:focus:bg-theme-bg-secondary text-slate-900 dark:text-white outline-none transition-colors text-sm disabled:opacity-75 disabled:cursor-not-allowed"
                          />
                          <span className="absolute inset-y-0 start-0 ps-3 flex items-center text-slate-400">
                            <MapPin className="w-4 h-4" />
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {activeTab === 'preferences' && (
                  <div className="space-y-6">
                    {/* Language Preference */}
                    <div>
                      <label className="text-xs font-medium text-slate-700 dark:text-theme-text-secondary block mb-2">
                        {t('ui_profile_modal_system_interface_language_this_devic')}
                      </label>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        {[
                          { code: 'en', label: 'English' },
                          { code: 'sw', label: 'Kiswahili' },
                          { code: 'fr', label: 'Français' },
                          { code: 'pt', label: 'Português' },
                          { code: 'es', label: 'Español' },
                          { code: 'de', label: 'Deutsch' },
                          { code: 'ar', label: 'العربية' },
                          { code: 'hi', label: 'हिन्दी' },
                        ].map(item => (
                          <button
                            key={item.code}
                            type="button"
                            onClick={() => {
                              setLanguage(item.code as Language);
                              toast.success(`Language set to ${item.label}`);
                            }}
                            className={`p-2.5 rounded-xl border text-xs font-medium flex items-center justify-between transition-all ${
                              language === item.code
                                ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                                : 'border-slate-200 dark:border-white/[0.12] text-slate-700 dark:text-theme-text-secondary hover:border-slate-300 dark:hover:border-white/[0.12] bg-slate-50 dark:bg-theme-bg-tertiary/60'
                            }`}
                          >
                            <span>{item.label}</span>
                            {language === item.code && <Check className="w-3.5 h-3.5 text-emerald-500" />}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Measurement Units */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="p-4 rounded-xl bg-slate-50 dark:bg-theme-bg-tertiary/60 border border-slate-200 dark:border-white/[0.12] space-y-2">
                        <label className="text-xs font-medium text-slate-700 dark:text-theme-text-secondary block">
                          {t('ui_profile_modal_land_area_measurement')}
                        </label>
                        <div className="flex gap-2">
                          {['hectares', 'acres'].map(u => (
                            <button
                              key={u}
                              type="button"
                              onClick={() => setPreferences(p => ({ ...p, areaUnit: u }))}
                              className={`flex-1 py-1.5 rounded-lg text-xs font-medium capitalize transition-all ${
                                preferences.areaUnit === u
                                  ? 'bg-emerald-600 text-white shadow-sm'
                                  : 'bg-white dark:bg-white/[0.08] text-slate-700 dark:text-theme-text-primary border border-slate-200 dark:border-white/[0.12]'
                              }`}
                            >
                              {u}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="p-4 rounded-xl bg-slate-50 dark:bg-theme-bg-tertiary/60 border border-slate-200 dark:border-white/[0.12] space-y-2">
                        <label className="text-xs font-medium text-slate-700 dark:text-theme-text-secondary block">
                          {t('ui_profile_modal_temperature_scale')}
                        </label>
                        <div className="flex gap-2">
                          {[
                            { id: 'celsius', label: 'Celsius (°C)' },
                            { id: 'fahrenheit', label: 'Fahrenheit (°F)' },
                          ].map(tItem => (
                            <button
                              key={tItem.id}
                              type="button"
                              onClick={() => setPreferences(p => ({ ...p, tempUnit: tItem.id }))}
                              className={`flex-1 py-1.5 rounded-lg text-xs font-medium transition-all ${
                                preferences.tempUnit === tItem.id
                                  ? 'bg-emerald-600 text-white shadow-sm'
                                  : 'bg-white dark:bg-white/[0.08] text-slate-700 dark:text-theme-text-primary border border-slate-200 dark:border-white/[0.12]'
                              }`}
                            >
                              {tItem.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Notifications: the account's real delivery settings (same as Settings). */}
                    <NotificationPreferencesSection {...notifications} />
                  </div>
                )}

                {activeTab === 'security' && (
                  <div className="space-y-6">
                    {/* Password Change Form */}
                    <form onSubmit={handlePasswordChange} className="p-4 rounded-xl bg-slate-50 dark:bg-theme-bg-tertiary/60 border border-slate-200 dark:border-white/[0.12] space-y-3">
                      <div className="flex items-center gap-2 mb-2">
                        <KeyRound className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                        <h4 className="text-xs font-medium text-slate-800 dark:text-theme-text-primary">
                          {t('ui_profile_modal_change_account_password')}
                        </h4>
                      </div>

                      <div className="space-y-2">
                        <PasswordChangeInput
                          autoComplete="current-password"
                          placeholder="Current password"
                          value={passwordState.currentPassword}
                          onChange={v => setPasswordState(p => ({ ...p, currentPassword: v }))}
                        />
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <PasswordChangeInput
                            autoComplete="new-password"
                            placeholder="New password (min 10 chars, letter + number)"
                            value={passwordState.newPassword}
                            onChange={v => setPasswordState(p => ({ ...p, newPassword: v }))}
                          />
                          <PasswordChangeInput
                            autoComplete="new-password"
                            placeholder="Confirm new password"
                            value={passwordState.confirmPassword}
                            onChange={v => setPasswordState(p => ({ ...p, confirmPassword: v }))}
                          />
                        </div>
                      </div>

                      <div className="flex justify-end pt-2">
                        <button
                          type="submit"
                          className="px-4 py-1.5 bg-slate-900 dark:bg-white text-white dark:text-slate-900 font-medium text-xs rounded-xl hover:opacity-90 transition-opacity"
                        >
                          {t('ui_profile_modal_update_password')}
                        </button>
                      </div>
                    </form>
                    <SignedInDevices />
                    <div className="p-4 rounded-xl bg-slate-50 dark:bg-theme-bg-tertiary/60 border border-slate-200 dark:border-white/[0.12] flex items-center justify-between">
                      <div>
                        <div className="text-xs font-medium text-slate-800 dark:text-theme-text-primary">
                          {t('ui_profile_modal_two_factor_authentication_2fa')}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-theme-text-muted">
                          {t('ui_profile_modal_two_factor_enrollment_is_managed_by')}
                        </div>
                      </div>
                      <span className="text-[11px] text-slate-600 dark:text-theme-text-secondary">{t('ui_profile_modal_managed_by_administrator')}</span>
                    </div>

                    {/* Danger Zone */}
                    <div className="p-4 rounded-xl border border-rose-200 dark:border-rose-900/40 bg-rose-50/50 dark:bg-rose-950/20 space-y-3">
                      <div className="flex items-center gap-2 text-rose-600 dark:text-rose-400">
                        <AlertTriangle className="w-4 h-4" />
                        <h4 className="text-xs font-medium">{t('ui_profile_modal_account_data_danger_zone')}</h4>
                      </div>
                      <p className="text-xs text-rose-900 dark:text-rose-200">
                        {t('ui_profile_modal_export_your_personal_data_or_request')}
                      </p>
                      <button
                        type="button"
                        onClick={() => void handleAccountExport()}
                        disabled={isExporting}
                        className="px-3 py-1.5 bg-white dark:bg-theme-bg-secondary border border-slate-300 dark:border-white/[0.12] text-slate-800 dark:text-theme-text-primary rounded-xl text-xs font-medium flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <Download className="w-3.5 h-3.5" />
                        {isExporting ? 'Preparing export…' : 'Download my account data'}
                      </button>

                      {showDeleteConfirm ? (
                        <div className="p-3 bg-white dark:bg-theme-bg-secondary rounded-xl border border-rose-300 dark:border-rose-800 space-y-2">
                          <p className="text-xs font-medium text-rose-600">{t('ui_profile_modal_are_you_sure_this_cannot_be_undone')}</p>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => setShowDeleteConfirm(false)}
                              className="px-3 py-1.5 bg-slate-100 dark:bg-theme-bg-tertiary text-xs font-medium rounded-lg text-slate-700 dark:text-theme-text-secondary"
                            >
                              {t('common_cancel')}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleAccountDeletion()}
                              disabled={isDeleting}
                              className="px-3 py-1.5 bg-rose-600 text-white text-xs font-medium rounded-lg hover:bg-rose-700"
                            >
                              {isDeleting ? 'Deleting…' : 'Delete my account'}
                            </button>
                          </div>
                          <input
                            type="text"
                            aria-label="Account deletion confirmation"
                            placeholder="Type DELETE MY ACCOUNT"
                            value={deleteConfirmation}
                            onChange={e => setDeleteConfirmation(e.target.value)}
                            className="w-full px-3 py-2 bg-white dark:bg-theme-bg-secondary border border-rose-300 dark:border-rose-800 rounded-lg text-xs text-slate-900 dark:text-white"
                          />
                          <input
                            type="password"
                            aria-label="Current password for account deletion"
                            placeholder="Current password (if your account uses one)"
                            value={deletePassword}
                            onChange={e => setDeletePassword(e.target.value)}
                            className="w-full px-3 py-2 bg-white dark:bg-theme-bg-secondary border border-rose-300 dark:border-rose-800 rounded-lg text-xs text-slate-900 dark:text-white"
                          />
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setShowDeleteConfirm(true)}
                          className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-medium flex items-center gap-1.5 transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>{t('ui_profile_modal_request_account_deletion')}</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Bottom Actions */}
              <div className="p-4 sm:p-5 border-t border-slate-200 dark:border-white/[0.08] bg-slate-50/80 dark:bg-theme-bg-secondary/80 flex items-center justify-between shrink-0">
                <span className="text-[11px] text-slate-500 font-mono">
                  {t('ui_profile_modal_gpexts_id')} {user.id?.slice(0, 8) || 'active-session'}
                </span>

                <div className="flex gap-2.5">
                  {isEditing ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setIsEditing(false)}
                        className="px-4 py-2 bg-slate-200 dark:bg-theme-bg-tertiary text-slate-700 dark:text-theme-text-secondary font-medium text-xs rounded-xl hover:bg-slate-300 dark:hover:bg-white/[0.08] transition-colors"
                      >
                        {t('common_cancel')}
                      </button>
                      <button
                        type="button"
                        onClick={handleSaveProfile}
                        disabled={isSaving}
                        className="px-5 py-2 bg-emerald-600 text-white font-medium text-xs rounded-xl hover:bg-emerald-700 transition-colors flex items-center gap-1.5 disabled:opacity-50 shadow-md"
                      >
                        {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                        <span>{t('ui_profile_modal_save_changes')}</span>
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setIsEditing(true);
                        setActiveTab('profile');
                      }}
                      className="px-5 py-2 bg-emerald-600 text-white font-medium text-xs rounded-xl hover:bg-emerald-700 transition-colors shadow-md"
                    >
                      {t('ui_profile_modal_edit_profile')}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
};

export default ProfileModal;
