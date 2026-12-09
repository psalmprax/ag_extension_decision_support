import React from 'react';
import { useState, Suspense } from 'react';
import { Loader2 } from 'lucide-react';
import { logout as apiLogout } from '@/api/authService';
import { fetchFarmers } from '@/api/farmerService';
import { generateReport, Report } from '@/api/reportService';
import { useThemeClasses } from '@/hooks/useThemeClasses';
import { useAppStore } from '@/store/useAppStore';
import { useLanguage } from '@/lib/LanguageContext';
import { useRoleTabGuard } from '@/hooks/useRoleTabGuard';
import { AppErrorBoundary } from '@/components/AppErrorBoundary';
import { getNavItems } from './config/navItems';
import { HubTabs } from '@/components/layout/HubTabs';
import { useDemoMode } from '@/demo';
import { AppHeader } from './components/layout/AppHeader';
import { AppSidebar } from './components/layout/AppSidebar';
import { AppModals } from './components/AppModals';
import { TabContent } from './components/TabContent';
import { PwaInstallPrompt } from './components/PwaInstallPrompt';
import { MobileBottomNav } from './components/layout/MobileBottomNav';
import { FloatingAIPill } from './components/FloatingAIPill';
import { USSDSimulatorDrawer } from './components/USSDSimulatorDrawer';
import { Farmer } from './types/dashboard';
import { useAppSync } from './hooks/useAppSync';
import { useAppShortcuts } from './hooks/useAppShortcuts';
import { useBulkActions } from './hooks/useBulkActions';
import { useAppSearch } from './hooks/useAppSearch';
import { useAppChat } from './hooks/useAppChat';
import { useAppBootstrap } from './hooks/useAppBootstrap';
import { hasAuthSession, type useAppAuth } from './hooks/useAppAuth';
import { useAppModalState } from './hooks/useAppModalState';
import { useAppQueries } from './hooks/useAppQueries';
import { useAppMenuActions } from './hooks/useAppMenuActions';
import { PATH_TO_TAB, useTabUrlSync } from './hooks/useTabUrlSync';
import { fetchUnreadCount } from '@/api/notificationService';
import { ensurePersistentQueueStorage } from '@/api/syncQueueService';
import { OfflineQueueBanner } from './components/common/OfflineQueueBanner';
import { safeStorage } from '@/lib/safeStorage';

type SignedInAppProps = ReturnType<typeof useAppAuth>;

/**
 * The signed-in app: header, sidebar, every tab, and the work behind them (data, chat, offline
 * queue, location for the weather). AppRoot loads it lazily once someone has signed in, and
 * passes the session it checked.
 */
function App({ user, isOfficer }: SignedInAppProps) {
  const { t, language } = useLanguage();
  const {
    darkMode,
    sidebarOpen,
    setSidebarOpen,
    activeTab,
    setActiveTab,
    user: storeUser,
    setUser,
    addNotification,
    contextMenu,
    hideContextMenu,
    shareModal,
    hideShareModal,
    removeFarmers,
  } = useAppStore();
  const { isDemo } = useDemoMode();

  React.useEffect(() => {
    // Request persistent storage once so the offline mutation queue survives
    // browser storage pressure (eviction = silent field-data loss).
    void ensurePersistentQueueStorage();
  }, []);

  const { headingClass } = useThemeClasses();

  // Theme, auth, and bootstrap hooks
  const { weatherLocation, setWeatherLocation } = useAppBootstrap(storeUser, setActiveTab);
  const effectiveUser = user || storeUser;

  // Logout handler — the backend clears the auth cookies; only the cached
  // profile lives in localStorage.
  const handleLogout = async () => {
    await apiLogout();
    safeStorage.remove('user');
    setUser(null);
    window.location.href = '/login';
  };

  // Consolidated modal/UI state
  const {
    isNotificationPanelOpen,
    setIsNotificationPanelOpen,
    isProfileMenuOpen,
    setIsProfileMenuOpen,
    showProfileModal,
    setShowProfileModal,
    showSettingsPanel,
    setShowSettingsPanel,
    showHelpCenter,
    setShowHelpCenter,
    isDetailPanelOpen,
    setIsDetailPanelOpen,
    showVisitModal,
    setShowVisitModal,
    showFarmerModal,
    setShowFarmerModal,
    viewingReport,
    setViewingReport,
    showBulkSmsComposer,
    setShowBulkSmsComposer,
    bulkSmsMessage,
    setBulkSmsMessage,
    confirmModal,
    setConfirmModal,
  } = useAppModalState();

  const [isUSSDSimulatorOpen, setIsUSSDSimulatorOpen] = useState(false);

  // Data state
  const [searchQuery, setSearchQuery] = useState('');
  const [isMapExpanded, setIsMapExpanded] = useState(false);
  const [isGeneratingReport, setIsGeneratingReport] = useState(false);
  const [selectedFarmer, setSelectedFarmer] = useState<Farmer | null>(null);
  const [selectedFarmers, setSelectedFarmers] = useState<Set<string>>(new Set());
  const [isLoadingReport, setIsLoadingReport] = useState(false);
  const [reportContent, setReportContent] = useState<string | null>(null);
  const [apiUnreadCount, setApiUnreadCount] = useState(0);
  const [isBulkUpdateModalOpen, setIsBulkUpdateModalOpen] = useState(false);
  const [isUpdatingBulk, setIsUpdatingBulk] = useState(false);
  const [farmerList, setFarmerList] = useState<Farmer[]>([]);
  const [isLoadingFarmers, setIsLoadingFarmers] = useState(false);
  const [farmerSearchQuery, setFarmerSearchQuery] = useState('');

  // Fetch unread notification count
  React.useEffect(() => {
    if (!storeUser || !hasAuthSession()) return;
    const loadUnreadCount = async () => {
      try {
        setApiUnreadCount(await fetchUnreadCount());
      } catch {
        /* fallback */
      }
    };
    loadUnreadCount();
    const interval = setInterval(loadUnreadCount, 60000);
    return () => clearInterval(interval);
  }, [storeUser]);

  const handleOpenFarmerDetail = (farmer: Farmer) => {
    setSelectedFarmer(farmer);
    setIsDetailPanelOpen(true);
  };

  const { handleMenuAction } = useAppMenuActions();

  // Data queries
  const {
    dashboardData,
    isLoading,
    isError,
    refetchDashboard,
    effectiveFarmers,
    visits,
    refetchVisits,
    reports,
    refetchReports,
    performanceData,
    transactions,
  } = useAppQueries(activeTab, searchQuery);

  // Custom hooks
  const { isDragOver, handleDragOver, handleDragLeave, handleDrop } = useAppSync(addNotification);
  const {
    showGlobalSearch,
    setShowGlobalSearch,
    isGlobalSearching,
    globalSearchResults,
    handleGlobalSearch,
  } = useAppSearch(effectiveFarmers, visits, reports, transactions);
  const {
    activeConvId,
    loadConversations,
    loadMessages,
    loadFarmerConversations,
    loadFarmerMessages,
    farmerConversations,
    activeFarmerConvId,
    setActiveFarmerConvId,
    farmerChatMessages, farmerHasEarlier, loadEarlierFarmerMessages,
    farmerChatInput, setFarmerChatInput,
    handleFarmerChatSend,
    handleStartConversation,
    handleDeleteConversation,
  } = useAppChat(language);
  const {
    isSendingBulkSms,
    handleSelectFarmer,
    handleBulkSMS,
    onBulkSmsSend,
    handleBulkDelete,
    onBulkUpdateFarmers,
    handleBulkExport,
  } = useBulkActions({
    effectiveFarmers,
    selectedFarmers,
    setSelectedFarmers,
    addNotification,
    setActiveTab,
    setShowBulkSmsComposer,
    setConfirmModal,
    setIsUpdatingBulk,
    setIsBulkUpdateModalOpen,
    removeFarmers,
    setFarmerList,
  });
  useAppShortcuts({
    sidebarOpen,
    setSidebarOpen,
    isNotificationPanelOpen,
    setIsNotificationPanelOpen,
    isProfileMenuOpen,
    setIsProfileMenuOpen,
    showProfileModal,
    setShowProfileModal,
    showSettingsPanel,
    setShowSettingsPanel,
    showHelpCenter,
    setShowHelpCenter,
    isDetailPanelOpen,
    setIsDetailPanelOpen,
    showVisitModal,
    setShowVisitModal,
    showFarmerModal,
    setShowFarmerModal,
    showGlobalSearch,
    setShowGlobalSearch,
    viewingReport,
    setViewingReport,
    showBulkSmsComposer,
    setShowBulkSmsComposer,
    confirmModal,
    setConfirmModal,
  });

  // Chat data loading effects. The demo uses built-in sample chats; the server refuses it conversations.
  React.useEffect(() => {
    if (!user || isDemo) return;
    if (activeTab === 'aiassistant') loadConversations();
    if (activeTab === 'farmerchat' || activeTab === 'officerchat') loadFarmerConversations();
  }, [activeTab, loadConversations, loadFarmerConversations, user, isDemo]);

  React.useEffect(() => {
    if (!user || !activeConvId) return;
    loadMessages(activeConvId);
  }, [activeConvId, loadMessages, user]);

  const [localGeneratedReports, setLocalGeneratedReports] = useState<Report[]>([]);

  // Report generation handler
  const handleGenerateReport = async () => {
    setIsGeneratingReport(true);
    try {
      const res = await generateReport('activity_report'); // a type /reporting/generate makes
      if (!res?.data) {
        throw new Error('Report service returned no report data');
      }
      const newReport: Report = res.data;
      setLocalGeneratedReports(prev => [newReport, ...prev]);
      addNotification({
        type: 'success',
        message: t('reports_generated_success') || 'Report generated!',
      });
      refetchReports();
    } catch {
      addNotification({
        type: 'error',
        message:
          t('reports_generation_failed') || 'Report generation failed. No report was created.',
      });
    } finally {
      setIsGeneratingReport(false);
    }
  };

  const loadFarmers = async () => {
    try {
      setIsLoadingFarmers(true);
      const res = await fetchFarmers();
      setFarmerList(res.data?.farmers || []);
    } catch {
      setFarmerList([]);
    } finally {
      setIsLoadingFarmers(false);
    }
  };

  const navItems = getNavItems().filter(item => {
    if (!effectiveUser || !item.roles.includes(effectiveUser.role)) return false;
    if ((isDemo && item.hiddenInDemo) || item.hiddenFor?.(effectiveUser)) return false;
    return true;
  });
  const pathname = useTabUrlSync({
    activeTab,
    setActiveTab,
    signedIn: Boolean(storeUser),
    onUnknownPath: path =>
      addNotification({ type: 'warning', message: t('page_not_found', { defaultValue: 'There is no page at {path}.', path }) }),
    menuTabIds: navItems.map(item => item.id),
  });
  useRoleTabGuard(activeTab, setActiveTab, navItems.map(item => item.id), Boolean(effectiveUser), PATH_TO_TAB[pathname]);

  return (
    <>
      <div
        className={`h-screen flex flex-col ${darkMode ? 'dark' : ''} bg-theme-bg-primary transition-colors duration-300 overflow-hidden relative z-0`}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {/* Drag overlay */}
        {isDragOver && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
            <div className="bg-white dark:bg-theme-bg-tertiary rounded-xl p-12 shadow-2xl text-center">
              <Loader2 className="w-16 h-16 text-primary-500 mx-auto mb-4 animate-spin" />
              <h3 className="text-xl font-medium text-gray-900 dark:text-white">
                {t('upload_processing')}
              </h3>
            </div>
          </div>
        )}

        {/* Accessible Skip to Main Content link */}
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:start-3 focus:z-[9999] focus:px-4 focus:py-2.5 focus:bg-emerald-600 focus:text-white focus:font-medium focus:text-sm focus:rounded-lg focus:shadow-2xl focus:ring-2 focus:ring-white focus:outline-none transition-all"
        >
          {t('skip_to_main_content') || 'Skip to main content'}
        </a>

        <OfflineQueueBanner />

        <AppHeader
          sidebarOpen={sidebarOpen}
          setSidebarOpen={setSidebarOpen}
          setActiveTab={setActiveTab}
          searchQuery={searchQuery}
          setSearchQuery={setSearchQuery}
          showGlobalSearch={showGlobalSearch}
          setShowGlobalSearch={setShowGlobalSearch}
          isGlobalSearching={isGlobalSearching}
          globalSearchResults={globalSearchResults}
          handleGlobalSearch={handleGlobalSearch}
          weatherLocation={weatherLocation}
          setWeatherLocation={setWeatherLocation}
          apiUnreadCount={apiUnreadCount}
          storeUser={storeUser}
          handleLogout={handleLogout}
          handleOpenFarmerDetail={handleOpenFarmerDetail}
          farmers={effectiveFarmers}
          addNotification={addNotification}
          setIsNotificationPanelOpen={setIsNotificationPanelOpen}
          isProfileMenuOpen={isProfileMenuOpen}
          setIsProfileMenuOpen={setIsProfileMenuOpen}
          setShowProfileModal={setShowProfileModal}
          setShowSettingsPanel={setShowSettingsPanel}
        />

        <div className="flex flex-1 overflow-hidden pt-[calc(4rem+env(safe-area-inset-top))]">
          <AppSidebar
            sidebarOpen={sidebarOpen}
            setSidebarOpen={setSidebarOpen}
            navItems={navItems}
            activeTab={activeTab}
            setActiveTab={setActiveTab}
            setShowHelpCenter={setShowHelpCenter}
            onOpenSettings={() => setShowSettingsPanel(true)}
            onGenerateReport={handleGenerateReport}
          />

          <main
            id="main-content" tabIndex={0} aria-label="Main content"
            className={`flex-1 overflow-y-auto overflow-x-hidden outline-none transition-all duration-300 ${sidebarOpen ? 'md:ms-64' : ''} relative pb-[calc(7rem+env(safe-area-inset-bottom)+var(--ai-button-lift,0px))] md:pb-20`}
          >
            <AppErrorBoundary componentName="MainContent">
              <Suspense
                fallback={
                  <div className="p-6" data-testid="screen-loading">
                    <Loader2 className="w-8 h-8 animate-spin text-primary-400" />
                  </div>
                }
              >
                <div className="p-3 sm:p-6 max-w-full overflow-x-hidden">
                  <HubTabs activeTab={activeTab} navItems={navItems} setActiveTab={setActiveTab} />
                  <TabContent
                    activeTab={activeTab}
                    headingClass={headingClass}
                    isOfficer={isOfficer}
                    user={user}
                    addNotification={addNotification as (n: unknown) => void}
                    dashboardData={dashboardData}
                    isLoading={isLoading}
                    dashboardError={isError}
                    onRetryDashboard={() => void refetchDashboard()}
                    performanceData={performanceData}
                    effectiveFarmers={effectiveFarmers}
                    isMapExpanded={isMapExpanded}
                    setIsMapExpanded={setIsMapExpanded}
                    handleStartConversation={
                      handleStartConversation as (farmer: Farmer, type: 'ai' | 'farmer') => Promise<boolean>
                    }
                    handleOpenFarmerDetail={handleOpenFarmerDetail}
                    selectedFarmers={selectedFarmers}
                    handleSelectFarmer={handleSelectFarmer}
                    showBulkSmsComposer={showBulkSmsComposer}
                    setShowBulkSmsComposer={setShowBulkSmsComposer}
                    bulkSmsMessage={bulkSmsMessage}
                    setBulkSmsMessage={setBulkSmsMessage}
                    handleBulkSMS={handleBulkSMS}
                    handleBulkExport={handleBulkExport}
                    handleBulkDelete={handleBulkDelete}
                    setSelectedFarmers={setSelectedFarmers}
                    visits={visits}
                    setShowVisitModal={setShowVisitModal}
                    refetchVisits={refetchVisits}
                    reports={[...localGeneratedReports, ...(reports || [])]}
                    handleGenerateReport={handleGenerateReport}
                    isGeneratingReport={isGeneratingReport}
                    viewingReport={viewingReport}
                    setViewingReport={setViewingReport}
                    reportContent={reportContent}
                    setReportContent={setReportContent}
                    isLoadingReport={isLoadingReport}
                    setIsLoadingReport={setIsLoadingReport}
                    farmerConversations={farmerConversations}
                    activeFarmerConvId={activeFarmerConvId}
                    setActiveFarmerConvId={setActiveFarmerConvId}
                    loadFarmerMessages={loadFarmerMessages}
                    farmerChatMessages={farmerChatMessages}
                    farmerHistory={{ hasEarlier: farmerHasEarlier, loadEarlier: loadEarlierFarmerMessages }}
                    farmerChatInput={farmerChatInput} setFarmerChatInput={setFarmerChatInput}
                    handleFarmerChatSend={handleFarmerChatSend as (...args: unknown[]) => void}
                    loadFarmers={loadFarmers}
                    setShowFarmerModal={setShowFarmerModal}
                    handleDeleteConversation={handleDeleteConversation}
                    onOpenUSSDSimulator={() => setIsUSSDSimulatorOpen(true)}
                  />
                </div>
              </Suspense>
            </AppErrorBoundary>
          </main>
        </div>

        <AppModals
          showVisitModal={showVisitModal}
          setShowVisitModal={setShowVisitModal}
          refetchVisits={refetchVisits}
          isDetailPanelOpen={isDetailPanelOpen}
          setIsDetailPanelOpen={setIsDetailPanelOpen}
          selectedFarmer={selectedFarmer}
          visits={visits}
          isNotificationPanelOpen={isNotificationPanelOpen}
          setIsNotificationPanelOpen={setIsNotificationPanelOpen}
          contextMenu={contextMenu}
          hideContextMenu={hideContextMenu}
          handleMenuAction={handleMenuAction}
          shareModal={shareModal}
          hideShareModal={hideShareModal}
          showProfileModal={showProfileModal}
          setShowProfileModal={setShowProfileModal}
          showSettingsPanel={showSettingsPanel}
          setShowSettingsPanel={setShowSettingsPanel}
          showHelpCenter={showHelpCenter}
          setShowHelpCenter={setShowHelpCenter}
          showBulkSmsComposer={showBulkSmsComposer}
          setShowBulkSmsComposer={setShowBulkSmsComposer}
          onBulkSmsSend={onBulkSmsSend}
          selectedFarmersCount={selectedFarmers.size}
          isSendingBulkSms={isSendingBulkSms}
          isBulkUpdateModalOpen={isBulkUpdateModalOpen}
          setIsBulkUpdateModalOpen={setIsBulkUpdateModalOpen}
          onBulkUpdateFarmers={onBulkUpdateFarmers}
          isUpdatingBulk={isUpdatingBulk}
          confirmModal={confirmModal}
          setConfirmModal={setConfirmModal}
          isGeneratingReport={isGeneratingReport}
          viewingReport={viewingReport}
          setViewingReport={setViewingReport}
          reportContent={reportContent}
          setReportContent={setReportContent}
          isLoadingReport={isLoadingReport}
          showFarmerModal={showFarmerModal}
          setShowFarmerModal={setShowFarmerModal}
          farmerList={farmerList}
          isLoadingFarmers={isLoadingFarmers}
          farmerSearchQuery={farmerSearchQuery}
          setFarmerSearchQuery={setFarmerSearchQuery}
          handleStartConversation={handleStartConversation}
          activeTab={activeTab}
          addNotification={addNotification}
        />

        <FloatingAIPill
          onOpenUSSDSandbox={() => setIsUSSDSimulatorOpen(true)}
          onNavigateToDiagnosis={() => setActiveTab('disease_diagnosis')}
        />

        {/* ── Interactive USSD & SMS Sandbox Drawer ── */}
        <USSDSimulatorDrawer
          isOpen={isUSSDSimulatorOpen}
          onClose={() => setIsUSSDSimulatorOpen(false)}
        />

        <MobileBottomNav
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          sidebarOpen={sidebarOpen}
          setSidebarOpen={setSidebarOpen}
        />
        <PwaInstallPrompt />
      </div>
    </>
  );
}

export default App;
