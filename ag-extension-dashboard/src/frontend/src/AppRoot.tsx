import React, { Suspense, lazy, useEffect } from 'react';
import { Routes, Route, Navigate, useMatch } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { AppErrorBoundary } from '@/components/AppErrorBoundary';
import { useAppTheme } from './hooks/useAppTheme';
import { hasAuthSession, useAppAuth } from './hooks/useAppAuth';
import { safeStorage } from '@/lib/safeStorage';

// Every page is its own chunk, so a visitor downloads only the page they open.
const LandingPage = lazy(() => import('./pages/LandingPage').then(m => ({ default: m.LandingPage })));
const Login = lazy(() => import('./pages/Login').then(m => ({ default: m.Login })));
const Register = lazy(() => import('./pages/Register').then(m => ({ default: m.Register })));
const ForgotPassword = lazy(() => import('./pages/ForgotPassword').then(m => ({ default: m.ForgotPassword })));
const ResetPassword = lazy(() => import('./pages/ResetPassword').then(m => ({ default: m.ResetPassword })));
const VerifyEmail = lazy(() => import('./pages/VerifyEmail').then(m => ({ default: m.VerifyEmail })));
const DemoPage = lazy(() => import('./pages/DemoPage').then(m => ({ default: m.DemoPage })));
const TeleCallJoinPage = lazy(() => import('./pages/TeleCallJoinPage').then(m => ({ default: m.TeleCallJoinPage })));
const KnowledgeBase = lazy(() => import('./components/KnowledgeBase').then(m => ({ default: m.KnowledgeBase })));
const AdvisoryStudioPage = lazy(() => import('./pages/AdvisoryStudioPage').then(m => ({ default: m.AdvisoryStudioPage })));
const DiagnosisPage = lazy(() => import('./pages/DiagnosisPage').then(m => ({ default: m.DiagnosisPage })));
/** The signed-in app (header, sidebar, every tab), downloaded only once someone has signed in. */
const SignedInApp = lazy(() => import('./App'));

/** An officer's video-call invite: the farmer joins from here, full screen, signed in or not. */
const CALL_INVITE = '/tele-call/:roomId';
const callJoinPage = (
  <div className="min-h-screen bg-slate-950">
    <TeleCallJoinPage />
  </div>
);

const PageLoading: React.FC = () => (
  <div className="min-h-screen flex items-center justify-center">
    <Loader2 className="w-8 h-8 animate-spin text-green-600" />
  </div>
);

/**
 * Chooses between the public pages and the signed-in app. Only what both need runs here: the
 * theme and the session check. Everything else belongs to the signed-in app, so the landing
 * page neither downloads it nor runs it (such as asking for the visitor's location).
 */
export const AppRoot: React.FC = () => {
  const { themeName, darkMode, user: storeUser, setUser } = useAppStore();
  useAppTheme(themeName, darkMode);
  const { user, isOfficer } = useAppAuth(storeUser, setUser);
  const callInvite = useMatch(CALL_INVITE);
  // On a call link, a remembered user whose session has lapsed is signed out here, so the join page
  // asks them to sign in and comes back; kept, they saw the call page but could not connect.
  const lapsedOnCall = Boolean(callInvite && storeUser && !hasAuthSession());
  useEffect(() => {
    if (!lapsedOnCall) return;
    setUser(null);
    safeStorage.remove('user');
  }, [lapsedOnCall, setUser]);

  if ((user || storeUser) && !lapsedOnCall) {
    // The join page needs a signed-in person, yet it was listed only among the signed-out pages:
    // a signed-in farmer's invite went to the app, which said there was no page at the link.
    return (
      <Suspense fallback={<PageLoading />}>
        {callInvite ? (
          <AppErrorBoundary componentName="TeleCallJoin">
            <Routes>
              <Route path={CALL_INVITE} element={callJoinPage} />
            </Routes>
          </AppErrorBoundary>
        ) : (
          <SignedInApp user={user} isOfficer={isOfficer} />
        )}
      </Suspense>
    );
  }

  return (
    <AppErrorBoundary componentName="PublicAuth">
      <Suspense fallback={<PageLoading />}>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/signin" element={<Navigate to="/login" replace />} />
          <Route path="/register" element={<Register />} />
          <Route path="/signup" element={<Navigate to="/register" replace />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/verify-email" element={<VerifyEmail />} />
          <Route path={CALL_INVITE} element={callJoinPage} />
          <Route path="/demo" element={<DemoPage />} />
          <Route path="/demo/rag" element={<DemoPage initialTab="rag" />} />
          <Route path="/demo/synthesis" element={<DemoPage initialTab="synthesis" />} />
          <Route path="/demo/telemetry" element={<DemoPage initialTab="telemetry" />} />
          <Route path="/knowledge" element={<div className="min-h-screen bg-theme-bg-primary"><KnowledgeBase /></div>} />
          <Route path="/advisory-studio" element={<AdvisoryStudioPage />} />
          <Route path="/diagnosis" element={<DiagnosisPage />} />
          <Route path="/disease-diagnosis" element={<DiagnosisPage />} />
          <Route path="*" element={<LandingPage />} />
        </Routes>
      </Suspense>
    </AppErrorBoundary>
  );
};
