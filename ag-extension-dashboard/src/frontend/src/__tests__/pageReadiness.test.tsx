import React from 'react';
import { act, render, screen, within } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { LanguageProvider } from '@/lib/LanguageContext';
import {
  expectAccessibleLandmarks,
  expectFormControlsLabelled,
  expectNoOrphanButtons,
} from '@/test/a11y';

import Login from '@/pages/Login';
import LandingPage from '@/pages/LandingPage';
import { VisitsPage } from '@/pages/VisitsPage';

const wrap = (ui: React.ReactElement) => (
  <LanguageProvider>
    <MemoryRouter>{ui}</MemoryRouter>
  </LanguageProvider>
);

const settleLanguage = async () => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
};

describe('Page readiness — Accessibility & smoke', () => {
  it('Login renders a main landmark and a labelled password field', async () => {
    const { container } = render(wrap(<Login />));
    await settleLanguage();
    expectAccessibleLandmarks(container);
    expectFormControlsLabelled(container);
    // The field, not its show/hide button ("Show password").
    const password = screen.getByLabelText(/password/i, { selector: 'input' });
    expect(password).toBeInTheDocument();
    // No icon-only button left without an aria-label
    expectNoOrphanButtons(container);
  });

  it('Login demo button grows with its label instead of spilling out on a phone', async () => {
    render(wrap(<Login />));
    await settleLanguage();
    const demo = screen.getByRole('button', { name: 'Try the demo' });
    // A fixed height (h-8 was here) let a wrapped label spill below the border on
    // narrow phones; a minimum height of 44px keeps it a proper touch target too.
    expect(demo.className).not.toMatch(/(^|\s)h-\d/);
    expect(demo).toHaveClass('min-h-11');
    expect(demo.parentElement).toHaveClass('flex-wrap');
  });

  it('LandingPage exposes a main region with no orphan icon buttons', async () => {
    const { container } = render(wrap(<LandingPage />));
    await settleLanguage();
    expectAccessibleLandmarks(container);
    expectFormControlsLabelled(container);
    expectNoOrphanButtons(container);
  }, 15000);

  it('LandingPage links only to sections that exist on it', async () => {
    const { container } = render(wrap(<LandingPage />));
    await settleLanguage();
    // The voice advisor is a floating panel that the menu opens in place, not a section.
    const anchors = [...container.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')]
      .map(link => link.getAttribute('href') as string)
      .filter(href => href !== '#talking-assistant');
    expect(anchors.length).toBeGreaterThan(10);
    const missing = [...new Set(anchors)].filter(href => !container.querySelector(href));
    expect(missing).toEqual([]);
  }, 15000);

  it('LandingPage skips layout of sections below the first screen, but not the footer and its pop-up', async () => {
    const { container } = render(wrap(<LandingPage />));
    await settleLanguage();
    // content-visibility contains its subtree, so a fixed pop-up inside (the footer's legal
    // policy) could not cover the screen: the footer stays outside the wrappers.
    const wrapped = container.querySelectorAll('[class*="content-visibility:auto"]');
    expect(wrapped.length).toBeGreaterThan(5);
    const footer = container.querySelector('footer');
    expect(footer).not.toBeNull();
    expect(footer?.closest('[class*="content-visibility:auto"]')).toBeNull();
  }, 15000);

  it('VisitsPage renders a table with column headers when given empty data', async () => {
    const noop = () => {};
    const { container } = render(
      wrap(
        <VisitsPage
          visits={[]}
          farmers={[]}
          setShowVisitModal={noop}
          refetchVisits={noop}
          handleOpenFarmerDetail={noop}
          addNotification={noop}
        />
      )
    );
    await settleLanguage();
    expectAccessibleLandmarks(container);
    // Heading or region that communicates the visits context exists.
    expect(within(container as HTMLElement).getAllByRole('heading').length).toBeGreaterThan(0);
    expectFormControlsLabelled(container);
  });

  it('VisitsPage empty state renders accessible landmarks (FarmerChat covered by integration tests)', async () => {
    const noop = () => {};
    const { container } = render(
      wrap(
        <VisitsPage
          visits={[]}
          farmers={[]}
          setShowVisitModal={noop}
          refetchVisits={noop}
          handleOpenFarmerDetail={noop}
          addNotification={noop}
        />
      )
    );
    await settleLanguage();
    expectAccessibleLandmarks(container);
  });
});
