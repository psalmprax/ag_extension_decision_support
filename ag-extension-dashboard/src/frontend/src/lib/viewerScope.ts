/**
 * Whose records a dashboard figure covers, from the viewer's role: an officer's are the farmers
 * assigned to them, a regional manager's their region, anyone else's the whole organisation
 * (backend: analytics.ts buildScopeFilter, services/access/farmerScope.ts and staffScope.ts).
 * Empty states use it so they never say "none registered" when only the viewer's share is empty.
 */
export type ViewerScope = 'officer' | 'manager' | 'organisation';

export const viewerScopeOf = (role?: string): ViewerScope =>
  role === 'extension_officer' ? 'officer' : role === 'regional_manager' ? 'manager' : 'organisation';
