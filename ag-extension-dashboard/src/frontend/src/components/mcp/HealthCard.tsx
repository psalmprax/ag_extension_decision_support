import React from 'react';
import { CheckCircle, XCircle } from 'lucide-react';
import type { MCPHealth } from '@/types/mcp';
import { useLanguage } from '@/lib/LanguageContext';

/** A value the server sent, or a dash: with the tool server down the card showed labels and nothing beside them. */
const shown = (value: unknown) => (value === undefined || value === null || value === '' ? '—' : String(value));

export function MCPToolsHealthCard({
  health,
  t,
}: {
  health: MCPHealth;
  t: (key: string) => string;
}) {
  const { t: tr } = useLanguage();
  const healthy = health.status === 'healthy';
  const facts = [
    { value: health.toolsAvailable, label: tr('mcp_health_tools_available', { defaultValue: 'Tools available' }), size: 'text-2xl' },
    { value: health.protocol, label: tr('mcp_health_protocol_version', { defaultValue: 'Protocol version' }), size: 'text-lg' },
    { value: health.version, label: tr('mcp_health_server_version', { defaultValue: 'Server version' }), size: 'text-lg' },
  ];
  return (
    <div className="card p-6">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-lg font-medium text-gray-900 dark:text-white">
          {t('mcp_tools_server_status')}
        </h3>
        <div
          className={`px-3 py-1 rounded-md text-sm font-medium ${
            healthy
              ? 'bg-green-50 text-green-700 dark:bg-green-900/20 dark:text-green-300'
              : 'bg-red-50 text-red-700 dark:bg-red-900/20 dark:text-red-300'
          }`}
        >
          {healthy ? (
            <CheckCircle className="w-4 h-4 inline me-1" aria-hidden="true" />
          ) : (
            <XCircle className="w-4 h-4 inline me-1" aria-hidden="true" />
          )}
          {health.status || tr('mcp_health_unavailable', { defaultValue: 'Unavailable' })}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {facts.map(fact => (
          <div key={fact.label} className="text-center">
            <div className={`${fact.size} font-medium text-gray-900 dark:text-white`}>{shown(fact.value)}</div>
            <div className="text-sm text-gray-600 dark:text-theme-text-muted">{fact.label}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
