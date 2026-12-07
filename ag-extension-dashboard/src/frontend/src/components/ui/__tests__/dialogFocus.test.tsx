import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import React, { useState } from 'react';
import { Dialog, DialogTitle } from '../Dialog';

/**
 * When a dialog opens, Headless UI hides the rest of the page (aria-hidden and inert). If the button
 * that opened it still has focus, a screen reader is left on a hidden button, and Chrome refuses the
 * attribute ("Blocked aria-hidden on an element because its descendant retained focus").
 */
let hiddenOverFocus: string[] = [];
const setAttribute = Element.prototype.setAttribute;

beforeEach(() => {
  hiddenOverFocus = [];
  Element.prototype.setAttribute = function (this: Element, name: string, value: string) {
    const focused = document.activeElement;
    if (
      name === 'aria-hidden' &&
      value === 'true' &&
      focused &&
      focused !== document.body &&
      this.contains(focused)
    ) {
      hiddenOverFocus.push(focused.textContent ?? focused.tagName);
    }
    setAttribute.call(this, name, value);
  };
});

afterEach(() => {
  Element.prototype.setAttribute = setAttribute;
});

function Opener() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Video
      </button>
      <Dialog open={open} onClose={() => setOpen(false)}>
        <DialogTitle>Video call</DialogTitle>
        <button type="button" onClick={() => setOpen(false)}>
          Close
        </button>
      </Dialog>
    </>
  );
}

describe('a dialog and the button that opened it', () => {
  it("lets go of the button's focus before hiding the page, takes focus, and gives it back on close", async () => {
    render(<Opener />);
    const opener = screen.getByRole('button', { name: 'Video' });

    // As a browser does on a click: the button takes focus, then the click opens the dialog.
    opener.focus();
    await act(async () => opener.click());
    const dialog = await screen.findByRole('dialog');

    expect(hiddenOverFocus).toEqual([]);
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('gives focus back to the button after a click on its icon or label, not to the icon', async () => {
    function IconButton() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            <span data-testid="label">Video</span>
          </button>
          <Dialog open={open} onClose={() => setOpen(false)}>
            <button type="button" onClick={() => setOpen(false)}>
              Close
            </button>
          </Dialog>
        </>
      );
    }
    render(<IconButton />);
    const opener = screen.getByRole('button', { name: 'Video' });
    const label = screen.getByTestId('label');
    // A mouse click: the button takes focus on mousedown, but the label is what was clicked.
    fireEvent.mouseDown(label);
    opener.focus();
    await act(async () => fireEvent.click(label));
    await screen.findByRole('dialog');
    expect(hiddenOverFocus).toEqual([]);

    await act(async () => screen.getByRole('button', { name: 'Close' }).click());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('waits for the closing dialog to leave before restoring focus after a non-focusable click', async () => {
    function LabelClose() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Video
          </button>
          <Dialog open={open} onClose={() => setOpen(false)}>
            <div data-testid="close-label" onClick={() => setOpen(false)}>
              Close
            </div>
          </Dialog>
        </>
      );
    }

    render(<LabelClose />);
    const opener = screen.getByRole('button', { name: 'Video' });
    opener.focus();
    await act(async () => opener.click());
    await screen.findByRole('dialog');
    await act(async () => fireEvent.click(screen.getByTestId('close-label')));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('invalidates an earlier focus return when another dialog opens before it finishes', async () => {
    function TwoDialogs() {
      const [firstOpen, setFirstOpen] = useState(false);
      const [secondOpen, setSecondOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setFirstOpen(true)}>
            Open first
          </button>
          <button type="button" onClick={() => setSecondOpen(true)}>
            Open second
          </button>
          <Dialog open={firstOpen} onClose={() => setFirstOpen(false)}>
            <button type="button" onClick={() => setFirstOpen(false)}>
              Close first
            </button>
          </Dialog>
          <Dialog open={secondOpen} onClose={() => setSecondOpen(false)}>
            <button type="button" onClick={() => setSecondOpen(false)}>
              Close second
            </button>
          </Dialog>
        </>
      );
    }

    render(<TwoDialogs />);
    const secondOpener = screen.getByRole('button', { name: 'Open second' });
    await act(async () => screen.getByRole('button', { name: 'Open first' }).click());
    await screen.findByRole('dialog');
    await act(async () => screen.getByRole('button', { name: 'Close first' }).click());
    secondOpener.focus();
    await act(async () => secondOpener.click());
    await screen.findByRole('button', { name: 'Close second' });
    await act(async () => screen.getByRole('button', { name: 'Close second' }).click());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(secondOpener));
  });

  it("does not hand focus back while the dialog is still opening, under React's development double effects", async () => {
    render(
      <React.StrictMode>
        <Opener />
      </React.StrictMode>
    );
    const opener = screen.getByRole('button', { name: 'Video' });
    opener.focus();
    await act(async () => opener.click());
    const dialog = await screen.findByRole('dialog');
    // Long enough for a wrongly scheduled hand-back to have run.
    await act(() => new Promise(resolve => setTimeout(resolve, 100)));
    expect(hiddenOverFocus).toEqual([]);
    expect(opener).not.toBe(document.activeElement);
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  });

  it('does the same for a dialog that opens already open, as the call window does', async () => {
    function MountsOpen() {
      const [shown, setShown] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setShown(true)}>
            Video
          </button>
          {shown && (
            <Dialog open onClose={() => setShown(false)}>
              <button type="button">Start call</button>
            </Dialog>
          )}
        </>
      );
    }
    render(<MountsOpen />);
    const opener = screen.getByRole('button', { name: 'Video' });
    opener.focus();
    await act(async () => opener.click());
    await screen.findByRole('dialog');
    expect(hiddenOverFocus).toEqual([]);
  });
});

describe('every Headless UI dialog in the app', () => {
  it('goes through the shared Dialog, or lets go of focus before it opens', () => {
    const src = join(__dirname, '..', '..', '..');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          if (name !== '__tests__' && name !== 'node_modules') walk(path);
        } else if (/\.tsx$/.test(name)) files.push(path);
      }
    };
    walk(src);
    // A dialog root is rendered as <HeadlessDialog ...> or <Dialog ...> imported from Headless UI itself.
    const unguarded = files.filter(path => {
      const text = readFileSync(path, 'utf8');
      const importsRoot =
        /import\s*\{[^}]*\bDialog\b(\s+as\s+(\w+))?[^}]*\}\s*from\s*'@headlessui\/react'/.exec(
          text
        );
      if (!importsRoot) return false;
      const name = importsRoot[2] ?? 'Dialog';
      const rendersRoot = new RegExp(`<${name}[\\s>]`).test(text);
      return rendersRoot && !/<DialogFocusHandoff[\s/]/.test(text);
    });
    expect(unguarded.map(path => relative(src, path))).toEqual([]);
  });
});
