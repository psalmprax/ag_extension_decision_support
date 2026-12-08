import {
  LayoutDashboard,
  MessageSquare,
  Users,
  MapPin,
  FileText,
  Send,
  BarChart3,
  CreditCard,
  Activity,
  Settings,
  Shield,
  Leaf,
  Brain,
  Mail,
  Wrench,
  Search,
  UserCog,
  Globe,
  Layers,
  Scale,
} from 'lucide-react';
import { isFreePlanUser, type PaidService, type PlanHolder } from '@/lib/planAccess';
import { BILLING_ENABLED } from '@ag-extension/shared/api';

export interface NavItem {
  id: string;
  label: string;
  labelKey?: string;
  icon: React.ComponentType<{ className?: string }>;
  roles: string[];
  /** When true, this nav item is hidden for demo users */
  hiddenInDemo?: boolean;
  /** Hidden from this signed-in user even though their role may open it. */
  hiddenFor?: (user: PlanHolder) => boolean;
  /** When true, this feature requires a Pro or Enterprise subscription tier */
  requiresPro?: boolean;
  /** The paid service behind this item; a system-administrator grant of it unlocks the item. */
  service?: PaidService;
}

export const getNavItems = (): NavItem[] => [
  {
    id: 'dashboard',
    label: 'Dashboard',
    labelKey: 'nav_dashboard',
    icon: LayoutDashboard,
    roles: ['extension_officer', 'admin', 'regional_manager'],
  },
  {
    id: 'farmer_dashboard',
    label: 'Dashboard',
    labelKey: 'nav_dashboard',
    icon: LayoutDashboard,
    roles: ['farmer'],
  },
  {
    id: 'aiassistant',
    label: 'AI Assistant',
    labelKey: 'nav_aiassistant',
    icon: MessageSquare,
    roles: ['extension_officer', 'admin', 'farmer'],
    hiddenInDemo: true,
    requiresPro: true,
    service: 'chat',
  },
  {
    id: 'farmerchat',
    label: 'Farmer Chat',
    labelKey: 'nav_farmerchat',
    icon: Users,
    roles: ['extension_officer', 'admin'],
    requiresPro: true,
    service: 'chat',
  },
  {
    // The farmer's own chat with their officer (the in-app counterpart of SMS,
    // WhatsApp and Telegram), on the same plan as the officers' Farmer Chat.
    id: 'officerchat',
    label: 'My officer',
    labelKey: 'nav_officerchat',
    icon: MessageSquare,
    roles: ['farmer'],
    hiddenInDemo: true,
    requiresPro: true,
    service: 'chat',
  },
  {
    id: 'knowledge',
    label: 'Knowledge Base',
    labelKey: 'nav_knowledge',
    icon: Search,
    roles: ['extension_officer', 'admin', 'farmer', 'regional_manager'],
  },
  {
    id: 'portfolio',
    label: 'Farmers',
    labelKey: 'nav_farmers',
    icon: Users,
    roles: ['extension_officer', 'admin', 'regional_manager'],
  },
  {
    id: 'visits',
    label: 'Visits',
    labelKey: 'nav_visits',
    icon: MapPin,
    roles: ['extension_officer', 'admin', 'farmer', 'regional_manager'],
    requiresPro: true,
    service: 'field_visits',
  },
  {
    id: 'reports',
    label: 'Reports',
    labelKey: 'nav_reports',
    icon: FileText,
    roles: ['extension_officer', 'admin', 'regional_manager'],
    requiresPro: true,
    service: 'reports',
  },
  {
    id: 'sms',
    label: 'SMS',
    labelKey: 'nav_sms',
    icon: Send,
    roles: ['extension_officer', 'admin', 'regional_manager'],
    requiresPro: true,
  },
  {
    id: 'analytics',
    label: 'Analytics',
    labelKey: 'nav_analytics',
    icon: BarChart3,
    roles: ['extension_officer', 'admin', 'regional_manager'],
    requiresPro: true,
    service: 'analytics',
  },
  {
    id: 'billing',
    label: 'Billing',
    labelKey: 'nav_billing',
    icon: CreditCard,
    roles: ['extension_officer', 'admin', 'farmer'],
    // While billing is off there is nothing to buy: only admins (plan grants, payment keys) and
    // paying accounts (to see invoices, manage or cancel their subscription) see it.
    hiddenFor: user => !BILLING_ENABLED && user.role !== 'admin' && isFreePlanUser(user),
  },
  {
    id: 'telemetry',
    label: 'Telemetry',
    labelKey: 'nav_telemetry',
    icon: Activity,
    roles: ['admin'],
  },
  {
    id: 'agents',
    label: 'Agents',
    labelKey: 'nav_agents',
    icon: Settings,
    roles: ['admin'],
  },
  {
    id: 'system_health',
    label: 'System Health',
    labelKey: 'nav_system_health',
    icon: Shield,
    roles: ['admin'],
  },
  {
    id: 'fields',
    label: 'Fields',
    labelKey: 'nav_fields',
    icon: Leaf,
    roles: ['extension_officer', 'admin', 'farmer', 'regional_manager'],
    requiresPro: true,
    service: 'fields',
  },
  {
    id: 'disease_diagnosis',
    label: 'Disease Diagnosis',
    labelKey: 'nav_disease_diagnosis',
    icon: Leaf,
    // Farmers check their own crops; treatment advice still waits for an officer's confirmation.
    roles: ['extension_officer', 'admin', 'farmer'],
    requiresPro: true,
  },
  {
    id: 'advisory_studio',
    label: 'Advisory Studio',
    labelKey: 'nav_advisory_studio',
    icon: Layers,
    roles: ['extension_officer', 'admin'],
  },
  {
    id: 'memory',
    label: 'Memory',
    labelKey: 'nav_memory',
    icon: Brain,
    roles: ['admin'],
  },
  {
    id: 'email_workflows',
    label: 'Email Workflows',
    labelKey: 'nav_email_workflows',
    icon: Mail,
    roles: ['admin'],
    requiresPro: true,
    service: 'email_workflows',
  },
  {
    id: 'data_sources',
    label: 'Data sources',
    labelKey: 'nav_data_sources',
    icon: Scale,
    roles: ['admin'],
    hiddenInDemo: true,
  },
  {
    id: 'mcp_tools',
    label: 'MCP Tools',
    labelKey: 'nav_mcp_tools',
    icon: Wrench,
    roles: ['admin'],
  },
  {
    id: 'user_management',
    label: 'User Management',
    labelKey: 'nav_user_management',
    icon: UserCog,
    roles: ['admin'],
  },
  {
    id: 'worldmonitor',
    label: 'WorldMonitor',
    labelKey: 'nav_worldmonitor',
    icon: Globe,
    roles: ['extension_officer', 'admin', 'regional_manager'],
    requiresPro: true,
    service: 'worldmonitor',
  },
];
