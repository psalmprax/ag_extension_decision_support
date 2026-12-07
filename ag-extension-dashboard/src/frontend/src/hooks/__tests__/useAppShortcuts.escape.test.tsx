import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import React from 'react';
import { useAppShortcuts } from '../useAppShortcuts';

type Options = Parameters<typeof useAppShortcuts>[0];

function optionsWithDetailPanelOpen(setIsDetailPanelOpen: (open: boolean) => void): Options {
  const closed = {
    sidebarOpen: false,
    isNotificationPanelOpen: false,
    isProfileMenuOpen: false,
    showProfileModal: false,
    showSettingsPanel: false,
    showHelpCenter: false,
    showVisitModal: false,
    showFarmerModal: false,
    showGlobalSearch: false,
    viewingReport: null,
    showBulkSmsComposer: false,
    confirmModal: null,
  };
  const ignore = () => undefined;
  return {
    ...closed,
    isDetailPanelOpen: true,
    setIsDetailPanelOpen,
    setSidebarOpen: ignore,
    setIsNotificationPanelOpen: ignore,
    setIsProfileMenuOpen: ignore,
    setShowProfileModal: ignore,
    setShowSettingsPanel: ignore,
    setShowHelpCenter: ignore,
    setShowVisitModal: ignore,
    setShowFarmerModal: ignore,
    setShowGlobalSearch: ignore,
    setViewingReport: ignore,
    setShowBulkSmsComposer: ignore,
    setConfirmModal: ignore,
  };
}

function Shell({ options, children }: { options: Options; children?: React.ReactNode }) {
  useAppShortcuts(options);
  return <>{children}</>;
}

describe('Escape across the app', () => {
  it('closes the farmer panel when nothing sits above it', () => {
    const setIsDetailPanelOpen = vi.fn();
    render(<Shell options={optionsWithDetailPanelOpen(setIsDetailPanelOpen)} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(setIsDetailPanelOpen).toHaveBeenCalledWith(false);
  });

  it('leaves the farmer panel open while a modal dialog above it (the call window) takes the Escape', () => {
    const setIsDetailPanelOpen = vi.fn();
    const { getByRole } = render(
      <Shell options={optionsWithDetailPanelOpen(setIsDetailPanelOpen)}>
        <div role="dialog" aria-modal="true">
          <button type="button">Start call</button>
        </div>
      </Shell>
    );
    fireEvent.keyDown(getByRole('button', { name: 'Start call' }), { key: 'Escape' });
    expect(setIsDetailPanelOpen).not.toHaveBeenCalled();
  });

  it('leaves it open when the dialog handled the Escape first and has already gone', () => {
    // As Headless UI does when its listener was added before this one: it handles the Escape and
    // the dialog has unmounted by the time this listener runs.
    const dialog = document.createElement('div');
    dialog.setAttribute('aria-modal', 'true');
    document.body.appendChild(dialog);
    const dialogHandlesEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      dialog.remove();
    };
    window.addEventListener('keydown', dialogHandlesEscape);
    try {
      const setIsDetailPanelOpen = vi.fn();
      render(<Shell options={optionsWithDetailPanelOpen(setIsDetailPanelOpen)} />);
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(setIsDetailPanelOpen).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', dialogHandlesEscape);
    }
  });
});
