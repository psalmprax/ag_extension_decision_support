import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { LanguageProvider } from '@/lib/LanguageContext';
import { Navbar } from '@/pages/landing/sections/Navbar';

const renderNavbar = async () => {
  render(
    <LanguageProvider>
      <MemoryRouter>
        <Navbar />
      </MemoryRouter>
    </LanguageProvider>,
  );
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
};

const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
const menu = () => screen.getByRole('navigation', { name: 'Page sections' });
const menuLink = (name: string) => within(menu()).getByRole('link', { name });

describe('landing page menu', () => {
  it('lists every section of the page, in page order', async () => {
    await renderNavbar();
    openMenu();
    expect(within(menu()).getAllByRole('link').map(link => link.textContent)).toEqual([
      'Services', 'How it works', 'Why GPExts', 'Who it is for', 'Trust & safety', 'For organisations',
      'Data pipeline', 'Capabilities', 'FAQ', 'Mission', 'Contact', 'Farm advisor',
    ]);
  });

  it('repeats no link the top bar already shows at that width', async () => {
    await renderNavbar();
    openMenu();
    // The bar shows these from 1280px, so the menu hides them there.
    for (const name of ['Services', 'How it works', 'Trust & safety', 'FAQ']) expect(menuLink(name)).toHaveClass('xl:hidden');
    // The bar shows these from 1536px.
    for (const name of ['Why GPExts', 'Who it is for', 'For organisations', 'Farm advisor']) expect(menuLink(name)).toHaveClass('2xl:hidden');
    // These are only ever in the menu, so the menu button stays at every width.
    for (const name of ['Data pipeline', 'Capabilities', 'Mission', 'Contact']) expect(menuLink(name).className).not.toMatch(/hidden/);
    expect(screen.getByRole('button', { name: 'Close menu' }).className).not.toMatch(/2xl:hidden/);
  });

  it('keeps the menu-only links out of the top bar', async () => {
    await renderNavbar();
    const bar = screen.getByRole('navigation', { name: 'Main' });
    for (const name of ['Data pipeline', 'Capabilities', 'Mission', 'Contact']) {
      expect(within(bar).queryByRole('link', { name })).toBeNull();
    }
  });

  it('offers sign-in in the menu only on phones, where the bar hides it', async () => {
    await renderNavbar();
    openMenu();
    // One "Sign in" is in the bar (shown from 640px), the other in the menu (phones only).
    const [inBar, inMenu] = screen.getAllByRole('button', { name: 'Sign in' });
    expect(inBar).toHaveClass('hidden', 'sm:inline-flex');
    expect(inMenu.parentElement).toHaveClass('sm:hidden');
  });

  it('closes with Escape, a click outside, or a link, and dims the page while open', async () => {
    await renderNavbar();
    openMenu();
    const backdrop = screen.getByTestId('landing-menu-backdrop');
    expect(backdrop).toHaveClass('fixed', 'inset-0');
    // The menu animates closed, so it leaves the page a moment later.
    const closed = () => waitFor(() => expect(screen.queryByRole('navigation', { name: 'Page sections' })).toBeNull());
    fireEvent.keyDown(document, { key: 'Escape' });
    await closed();
    expect(screen.getByRole('button', { name: 'Open menu' })).toHaveFocus();

    openMenu();
    fireEvent.click(screen.getByTestId('landing-menu-backdrop'));
    await closed();

    openMenu();
    fireEvent.click(menuLink('Mission'));
    await closed();
  });

  it('sits above the floating assistant button while open', async () => {
    await renderNavbar();
    openMenu();
    // The assistant button is z-[60]; the open menu and its backdrop cover it.
    expect(screen.getByTestId('landing-menu-backdrop')).toHaveClass('z-[65]');
    expect(screen.getByRole('navigation', { name: 'Main' })).toHaveClass('z-[70]');
  });
});
