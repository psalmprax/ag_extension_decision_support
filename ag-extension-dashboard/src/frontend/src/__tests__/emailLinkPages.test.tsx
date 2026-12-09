import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { LanguageProvider } from '@/lib/LanguageContext';
import { ForgotPassword } from '@/pages/ForgotPassword';
import ResetPassword from '@/pages/ResetPassword';
import VerifyEmail from '@/pages/VerifyEmail';

vi.mock('@/api/authService', () => ({
  requestPasswordReset: vi.fn(),
  resetPassword: vi.fn(),
  verifyEmail: vi.fn().mockResolvedValue({ success: true, message: 'Your email is verified.' }),
}));

/**
 * People reach these pages from an email link, so they need what sign-in has: a way back and the
 * language switch. They had neither; a Swahili reader could not switch language on them.
 */
describe.each([
  ['the forgot-password page', '/forgot-password', ForgotPassword],
  ['the new-password page', '/reset-password?token=t', ResetPassword],
  ['the email-check page', '/verify-email?token=t', VerifyEmail],
])('%s', (_name, path, Page) => {
  it('offers the way back and the language switch, in the sign-in frame', async () => {
    await act(async () => {
      render(
        <MemoryRouter initialEntries={[path]}>
          <LanguageProvider>
            <Page />
          </LanguageProvider>
        </MemoryRouter>
      );
    });
    expect(screen.getByRole('link', { name: 'Back to landing page' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('button', { name: /Select language|Choose language/i })).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveClass('dark');
  });
});
