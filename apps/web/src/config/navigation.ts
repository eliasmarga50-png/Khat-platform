import type { Role } from '@khat/contracts';
import {
  Bell,
  Building2,
  CreditCard,
  FileCheck2,
  Handshake,
  LayoutDashboard,
  Package,
  ShoppingBag,
  Sprout,
  UserCircle,
  Users,
  type LucideIcon,
} from 'lucide-react';

export interface NavItem {
  label: string;
  to: string;
  icon: LucideIcon;
  roles: Role[];
}

export const NAV_ITEMS: NavItem[] = [
  {
    label: 'Dashboard',
    to: '/dashboard',
    icon: LayoutDashboard,
    roles: ['ADMIN', 'FARMER_REP', 'EXPORTER', 'BUYER'],
  },
  {
    label: 'Kebele Supplies',
    to: '/supplies',
    icon: Sprout,
    roles: ['FARMER_REP', 'EXPORTER', 'ADMIN'],
  },
  {
    label: 'Export Offers',
    to: '/offers',
    icon: ShoppingBag,
    roles: ['EXPORTER', 'BUYER', 'ADMIN'],
  },
  {
    label: 'Purchased Inventory',
    to: '/inventory',
    icon: Package,
    roles: ['EXPORTER'],
  },
  {
    label: 'Negotiations',
    to: '/negotiations',
    icon: Handshake,
    roles: ['FARMER_REP', 'EXPORTER', 'BUYER', 'ADMIN'],
  },
  {
    label: 'Orders',
    to: '/orders',
    icon: Package,
    roles: ['FARMER_REP', 'EXPORTER', 'BUYER', 'ADMIN'],
  },
  {
    label: 'Payments',
    to: '/payments',
    icon: CreditCard,
    roles: ['FARMER_REP', 'EXPORTER', 'BUYER', 'ADMIN'],
  },
  {
    label: 'Exporter Licenses',
    to: '/admin/licenses',
    icon: FileCheck2,
    roles: ['ADMIN'],
  },
  {
    label: 'Users & Roles',
    to: '/admin/users',
    icon: Users,
    roles: ['ADMIN'],
  },
  {
    label: 'Kebele Stations',
    to: '/admin/stations',
    icon: Building2,
    roles: ['ADMIN'],
  },
  {
    label: 'Notifications',
    to: '/notifications',
    icon: Bell,
    roles: ['ADMIN', 'FARMER_REP', 'EXPORTER', 'BUYER'],
  },
  {
    label: 'Profile & Security',
    to: '/profile',
    icon: UserCircle,
    roles: ['ADMIN', 'FARMER_REP', 'EXPORTER', 'BUYER'],
  },
];

export function navItemsForRole(role: Role): NavItem[] {
  return NAV_ITEMS.filter((item) => item.roles.includes(role));
}
