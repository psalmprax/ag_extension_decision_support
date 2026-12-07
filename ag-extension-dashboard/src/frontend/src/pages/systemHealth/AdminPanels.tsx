import React from 'react';
import { AuditIntegrityPanel } from './AuditIntegrityPanel';
import { UploadScanPanel } from './UploadScanPanel';

/** System health checks only an administrator sees: uploads awaiting a virus scan, and the audit log. */
export const AdminPanels: React.FC = () => (
  <>
    <UploadScanPanel />
    <AuditIntegrityPanel />
  </>
);
