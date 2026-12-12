/**
 * Whose records a dashboard figure covers, from the viewer's role: an officer's are the farmers
 * assigned to them, a regional manager's their region, anyone else's the whole organisation
 * (backend: analytics.ts buildScopeFilter, services/access/farmerScope.ts and staffScope.ts).
 * Empty states use it so they never say "none registered" when only the viewer's share is empty.
 */
export type ViewerScope = 'officer' | 'manager' | 'organisation';

// The legacy 'agent' role is an extension officer: the backend scopes it as one (authorize.ts effectiveRole).
const OFFICER_ROLES = new Set(['extension_officer', 'agent']);

export const viewerScopeOf = (role?: string): ViewerScope =>
  role !== undefined && OFFICER_ROLES.has(role) ? 'officer' : role === 'regional_manager' ? 'manager' : 'organisation';
