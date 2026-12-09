import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { LanguageProvider } from '@/lib/LanguageContext';
import { MCPToolsHealthCard } from '../HealthCard';
import type { MCPHealth } from '@/types/mcp';

const t = (key: string) => key;

describe('the tool server status card', () => {
  it('shows a dash for each value the server did not send, and says it is unavailable', async () => {
    await act(async () => {
      render(<LanguageProvider><MCPToolsHealthCard health={{} as MCPHealth} t={t} /></LanguageProvider>);
    });
    expect(screen.getAllByText('—')).toHaveLength(3);
    expect(screen.getByText('Unavailable')).toBeInTheDocument();
    expect(screen.getByText('Tools available')).toBeInTheDocument();
  });

  it('shows the values it has', async () => {
    const health = { status: 'healthy', toolsAvailable: 7, protocol: '2025-06-18', version: '1.4.0' } as MCPHealth;
    await act(async () => {
      render(<LanguageProvider><MCPToolsHealthCard health={health} t={t} /></LanguageProvider>);
    });
    expect(screen.getByText('7')).toBeInTheDocument();
    expect(screen.getByText('1.4.0')).toBeInTheDocument();
    expect(screen.queryByText('—')).toBeNull();
  });
});
