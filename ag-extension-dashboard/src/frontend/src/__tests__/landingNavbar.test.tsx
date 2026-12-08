import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { LanguageProvider } from '@/lib/LanguageContext';
import { Navbar } from '@/pages/landing/sections/Navbar';
import { linksThatFit } from '@/pages/landing/sections/navFit';
import english from '../../public/locales/en.json';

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

/** The two menu buttons, in page order: before the logo (from 768px), then at the end (phones). */
const menuButtons = (name = 'Open menu') => {
  const [beforeLogo, atEnd] = screen.getAllByRole('button', { name });
  return { beforeLogo, atEnd };
};
const openMenu = () => fireEvent.click(menuButtons().atEnd);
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

  describe('with room in the bar for some links', () => {
    // jsdom lays nothing out, so give each label 8px a letter and the bar 400px of room.
    // Fractional widths, as a browser gives them: each label 7.6px a letter (spaces at the ends take
    // none, as in a browser), the bar 400.4px.
    const original = Element.prototype.getBoundingClientRect;
    let room = 400.4;
    beforeEach(() => {
      room = 400.4;
      Element.prototype.getBoundingClientRect = function (this: Element) {
        const width = this.getAttribute('data-testid') === 'landing-bar-links' ? room : (this.textContent ?? '').trim().length * 7.6;
        return { x: 0, y: 0, top: 0, left: 0, bottom: 0, right: width, width, height: 0, toJSON: () => ({}) } as DOMRect;
      };
    });
    afterEach(() => {
      vi.restoreAllMocks();
      Element.prototype.getBoundingClientRect = original;
    });

    it('leaves a link whose translation is blank to the menu, and still fills the bar', async () => {
      // A blank label measures nothing; counted, it would stop the bar from showing any link.
      // The test setup serves the locale files; this once, English with the FAQ label blank.
      vi.mocked(globalThis.fetch).mockImplementationOnce(
        async () => ({ ok: true, json: async () => ({ ...english, ui_navbar_faq: ' ' }) }) as Response,
      );
      await renderNavbar();
      const bar = screen.getByRole('navigation', { name: 'Main' });
      // 61 + 92 + 107 and two gaps fill 308 of 399; "For organisations" (130px) does not fit.
      expect(within(bar).getAllByRole('link').map(link => link.textContent)).toEqual([
        'Services', 'How it works', 'Trust & safety',
      ]);
    });

    it('counts the gap the page really uses and rounds every width up', async () => {
      // A text setting of 17px makes gap-6 25.5px. The four top links then need 61 + 92 + 107 + 23
      // and three 26px gaps: 361px, one more than the 360.2 this bar has, so FAQ goes to the menu.
      // Counting 24px gaps, or unrounded widths or gaps, would have squeezed it in.
      room = 361.2;
      const real = window.getComputedStyle.bind(window);
      vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) =>
        element.classList.contains('w-max') ? ({ columnGap: '25.5px' } as CSSStyleDeclaration) : real(element, pseudo),
      );
      await renderNavbar();
      const bar = screen.getByRole('navigation', { name: 'Main' });
      expect(within(bar).getAllByRole('link').map(link => link.textContent)).toEqual([
        'Services', 'How it works', 'Trust & safety',
      ]);
    });

    it('shows the most important links that fit, and the menu lists only the rest', async () => {
      await renderNavbar();
      const bar = screen.getByRole('navigation', { name: 'Main' });
      // Labels of 61, 92, 107 and 23px (each rounded up) and three 24px gaps fill 355 of 399;
      // "For organisations" (130px) does not fit.
      expect(within(bar).getAllByRole('link').map(link => link.textContent)).toEqual([
        'Services', 'How it works', 'Trust & safety', 'FAQ',
      ]);
      openMenu();
      expect(within(menu()).getAllByRole('link').map(link => link.textContent)).toEqual([
        'Why GPExts', 'Who it is for', 'For organisations', 'Data pipeline', 'Capabilities', 'Mission', 'Contact', 'Farm advisor',
      ]);
    });

    it('keeps the menu-only links out of the top bar, and its measuring copy unseen', async () => {
      await renderNavbar();
      const bar = screen.getByRole('navigation', { name: 'Main' });
      for (const name of ['Data pipeline', 'Capabilities', 'Mission', 'Contact']) {
        expect(within(bar).queryByRole('link', { name })).toBeNull();
      }
      // The copy of every candidate the bar measures is hidden from screen readers and from sight.
      const copy = within(screen.getByTestId('landing-bar-links')).getByText('Farm advisor');
      expect(copy.closest('[aria-hidden="true"]')).toHaveClass('invisible', 'overflow-hidden');
    });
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
    expect(menuButtons().atEnd).toHaveFocus();

    // Escape gives focus back to whichever button opened the menu.
    fireEvent.click(menuButtons().beforeLogo);
    fireEvent.keyDown(document, { key: 'Escape' });
    await closed();
    expect(menuButtons().beforeLogo).toHaveFocus();

    // Opened before the logo, then the window narrowed to a phone: that button is hidden, so focus
    // goes to the one on screen. (jsdom lays nothing out; say which one has a box.)
    fireEvent.click(menuButtons().beforeLogo);
    const { atEnd } = menuButtons('Close menu');
    atEnd.getClientRects = () => [atEnd.getBoundingClientRect()] as unknown as DOMRectList;
    fireEvent.keyDown(document, { key: 'Escape' });
    await closed();
    expect(atEnd).toHaveFocus();

    openMenu();
    fireEvent.click(screen.getByTestId('landing-menu-backdrop'));
    await closed();

    openMenu();
    fireEvent.click(menuLink('Mission'));
    await closed();
  });

  it('places the menu button as the app header does: before the logo from 768px, at the end on phones', async () => {
    await renderNavbar();
    const { beforeLogo, atEnd } = menuButtons();
    const logo = screen.getByRole('button', { name: 'GPExts' });
    const getStarted = screen.getByRole('button', { name: 'Get started' });
    // One shows at each width, and each sits where it shows, so keyboard order follows the screen.
    expect(beforeLogo).toHaveClass('hidden', 'md:flex', 'h-10', 'w-10');
    expect(atEnd).toHaveClass('flex', 'md:hidden');
    expect(beforeLogo.compareDocumentPosition(logo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(getStarted.compareDocumentPosition(atEnd) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Both say whether the menu is open, whichever opened it.
    fireEvent.click(beforeLogo);
    for (const button of Object.values(menuButtons('Close menu'))) expect(button).toHaveAttribute('aria-expanded', 'true');
  });

  it('sits above the floating assistant button while open', async () => {
    await renderNavbar();
    openMenu();
    // The assistant button is z-[60]; the open menu and its backdrop cover it.
    expect(screen.getByTestId('landing-menu-backdrop')).toHaveClass('z-[65]');
    expect(screen.getByRole('navigation', { name: 'Main' })).toHaveClass('z-[70]');
  });
});

describe('which links fit in the top bar', () => {
  it('shows none until there is room measured, or while any label is unmeasured', () => {
    expect(linksThatFit([50, 50], [1, 2], 0, 10)).toEqual([]);
    // A width that is not a number never lets every link through.
    expect(linksThatFit([50, 50], [1, 2], Number.NaN, 10)).toEqual([]);
    expect(linksThatFit([50, 0], [1, 2], 500, 10)).toEqual([]);
  });

  it('shows none when widths and priorities do not correspond one-to-one', () => {
    expect(linksThatFit([50, 50], [1], 500, 10)).toEqual([]);
    expect(linksThatFit([50], [1, 2], 500, 10)).toEqual([]);
  });

  it('counts the gap between links, not before the first', () => {
    expect(linksThatFit([10, 10], [1, 2], 25, 5)).toEqual([0, 1]);
    expect(linksThatFit([10, 10], [1, 2], 24, 5)).toEqual([0]);
  });

  it('keeps strictly to importance: a short link does not take the place of a longer, more important one', () => {
    expect(linksThatFit([50, 200, 50], [1, 2, 3], 150, 10)).toEqual([0]);
  });

  it('chooses by importance and shows in page order', () => {
    expect(linksThatFit([10, 10, 10], [3, 1, 2], 21, 1)).toEqual([1, 2]);
    expect(linksThatFit([10, 10, 10], [3, 1, 2], 100, 1)).toEqual([0, 1, 2]);
  });
});
