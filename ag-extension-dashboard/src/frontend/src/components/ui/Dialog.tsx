import React, { Fragment, useLayoutEffect, useRef } from 'react';
import { Dialog as HeadlessDialog, Transition } from '@headlessui/react';
import { cn } from '@/lib/cn';

interface DialogProps {
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl' | '3xl' | '4xl';
}

const sizeClasses = {
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-lg',
  xl: 'max-w-xl',
  '3xl': 'max-w-3xl',
  '4xl': 'max-w-4xl',
};

/** Frames to wait for a closing dialog to leave (its leave transition is 150ms). */
const RETURN_FOCUS_FRAMES = 60;
let latestReturnAttempt = 0;

/**
 * Once the dialog has gone and the page is no longer inert, focus goes back to the button that opened
 * it, if nothing else has taken it. Headless UI returns focus itself, but to whatever was last clicked:
 * a click on a button's icon or label leaves it on that, which cannot take focus.
 */
function returnFocusWhenDialogLeaves(
  opener: HTMLElement,
  dialog: HTMLElement | null,
  attempt: number,
  frame = 0
): void {
  if (attempt !== latestReturnAttempt || !opener.isConnected || frame > RETURN_FOCUS_FRAMES) return;
  if (dialog?.isConnected || opener.closest('[inert]')) {
    requestAnimationFrame(() => returnFocusWhenDialogLeaves(opener, dialog, attempt, frame + 1));
    return;
  }
  if (
    !document.activeElement ||
    document.activeElement === document.body ||
    !document.activeElement.isConnected
  )
    opener.focus({ preventScroll: true });
}

/**
 * Headless UI hides the rest of the page (aria-hidden and inert on its root) as a dialog opens, while
 * the button that opened it still has focus: a screen reader would be left on a hidden button, and
 * Chrome refuses ("Blocked aria-hidden on an element because its descendant retained focus").
 * Rendered just before the dialog, this lets go of that focus first; the dialog then takes focus. When
 * the dialog closes, focus goes back to that button.
 */
export function DialogFocusHandoff({
  open,
  dialogRef,
}: {
  open: boolean;
  dialogRef: React.RefObject<HTMLDivElement>;
}) {
  const opener = useRef<HTMLElement | null>(null);
  const pendingReturn = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const attempt = ++latestReturnAttempt;
    const openDialog = dialogRef.current;
    // Run again with the dialog still open (React's development double effects): keep the opener
    // and drop the hand-back, which would refocus it before the page is hidden.
    const runAgain = pendingReturn.current !== null;
    if (runAgain) cancelAnimationFrame(pendingReturn.current as number);
    pendingReturn.current = null;
    if (!runAgain) opener.current = null;
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused !== document.body) {
      opener.current = focused;
      focused.blur();
    }
    return () => {
      const returnTo = opener.current;
      if (!returnTo) return;
      pendingReturn.current = requestAnimationFrame(() => {
        pendingReturn.current = null;
        returnFocusWhenDialogLeaves(returnTo, openDialog, attempt);
      });
    };
  }, [dialogRef, open]);
  return null;
}

/** A Headless UI dialog root for a dialog styled on its own: the same focus hand-over as Dialog. */
export function FocusSafeDialogRoot({
  open,
  onClose,
  className,
  children,
}: {
  open: boolean;
  onClose: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  return (
    <>
      <DialogFocusHandoff open={open} dialogRef={dialogRef} />
      <HeadlessDialog ref={dialogRef} open={open} onClose={onClose} className={className}>
        {children}
      </HeadlessDialog>
    </>
  );
}

export function Dialog(props: DialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  return (
    <>
      <DialogFocusHandoff open={props.open} dialogRef={dialogRef} />
      <DialogFrame {...props} dialogRef={dialogRef} />
    </>
  );
}

function DialogFrame({
  open,
  onClose,
  children,
  size = 'md',
  dialogRef,
}: DialogProps & { dialogRef: React.RefObject<HTMLDivElement> }) {
  return (
    <Transition appear show={open} as={Fragment}>
      {/* Above the phone chrome (tab bar, AI button, menu sheet), which floats over pages. */}
      <HeadlessDialog as="div" ref={dialogRef} className="relative z-[1200]" onClose={onClose}>
        <Transition.Child
          as={Fragment}
          enter="ease-out duration-200"
          enterFrom="opacity-0"
          enterTo="opacity-100"
          leave="ease-in duration-150"
          leaveFrom="opacity-100"
          leaveTo="opacity-0"
        >
          <div className="fixed inset-0 bg-black/40 backdrop-blur-sm" />
        </Transition.Child>

        <div className="fixed inset-0 overflow-y-auto">
          <div className="flex min-h-full items-center justify-center p-4">
            <Transition.Child
              as={Fragment}
              enter="ease-out duration-200"
              enterFrom="opacity-0 scale-95 translate-y-4"
              enterTo="opacity-100 scale-100 translate-y-0"
              leave="ease-in duration-150"
              leaveFrom="opacity-100 scale-100 translate-y-0"
              leaveTo="opacity-0 scale-95 translate-y-4"
            >
              <HeadlessDialog.Panel
                className={cn(
                  'w-full transform overflow-hidden text-start align-middle',
                  'bg-white dark:bg-theme-bg-secondary border border-slate-200 dark:border-white/10',
                  'rounded-xl shadow-2xl',
                  sizeClasses[size]
                )}
              >
                {children}
              </HeadlessDialog.Panel>
            </Transition.Child>
          </div>
        </div>
      </HeadlessDialog>
    </Transition>
  );
}

export function DialogTitle({ className, ...props }: React.HTMLAttributes<HTMLHeadingElement>) {
  return (
    <HeadlessDialog.Title
      as="h3"
      className={cn('text-lg font-medium text-slate-900 dark:text-white', className)}
      {...props}
    />
  );
}

export function DialogDescription({
  className,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>) {
  return (
    <HeadlessDialog.Description
      as="p"
      className={cn('mt-2 text-sm text-slate-500 dark:text-theme-text-muted', className)}
      {...props}
    />
  );
}

export function DialogContent({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('p-6', className)} {...props} />;
}

export function DialogActions({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'flex items-center justify-end gap-3 px-6 py-4 border-t border-slate-200 dark:border-white/10',
        className
      )}
      {...props}
    />
  );
}
