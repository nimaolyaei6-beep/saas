import { Link, Outlet, useNavigate, useParams } from 'react-router-dom';
import {
  CalendarIcon,
  ClockIcon,
  FilterIcon,
  HomeIcon,
  MapPinIcon,
  MegaphoneIcon,
  ReceiptIcon,
  SettingsIcon,
  ShieldIcon,
  UsersIcon,
} from '../components/Icons.jsx';
import { useAuth } from '../hooks/useAuth.jsx';
import { ROLE_LABEL_MAP } from '../services/constants.js';
import { AppShell } from './AppShell.jsx';

export function OrganizerLayout({ breadcrumbs = [], children }) {
  const { tenantId } = useParams();
  const navigate = useNavigate();
  const { tenants, isPlatformAdmin, getTenantMembership } = useAuth();
  const activeTenant = getTenantMembership(tenantId);

  const navGroups = [
    {
      title: 'مدیریت رویداد',
      items: [
        { to: `/organizer/${tenantId}`, label: 'نمای کلی', icon: HomeIcon, end: true },
        { to: `/organizer/${tenantId}/events`, label: 'رویدادها و سانس‌ها', icon: CalendarIcon },
        { to: `/organizer/${tenantId}/venues`, label: 'سالن‌ها و چیدمان', icon: MapPinIcon },
        { to: `/organizer/${tenantId}/time-slots`, label: 'بازه‌های زمانی', icon: ClockIcon },
      ],
    },
    {
      title: 'فروش و مخاطبان',
      items: [
        { to: `/organizer/${tenantId}/orders`, label: 'سفارش‌ها', icon: ReceiptIcon },
        { to: `/organizer/${tenantId}/customers`, label: 'مشتریان (CRM)', icon: UsersIcon },
        { to: `/organizer/${tenantId}/segments`, label: 'بخش‌بندی مخاطبان', icon: FilterIcon },
        { to: `/organizer/${tenantId}/campaigns`, label: 'کمپین‌های بازاریابی', icon: MegaphoneIcon },
      ],
    },
    {
      title: 'سازمان',
      items: [
        { to: `/organizer/${tenantId}/settings`, label: 'اطلاعات، اعضا و اشتراک', icon: SettingsIcon },
        { to: '/events', label: 'بازگشت به بخش کاربران', icon: CalendarIcon },
      ],
    },
  ];

  if (isPlatformAdmin) {
    navGroups.push({
      title: 'پلتفرم',
      items: [{ to: '/admin/plans', label: 'پنل مدیر پلتفرم', icon: ShieldIcon }],
    });
  }

  const switcher = (
    <div className="stack-xs">
      <label className="text-xs text-muted fw-600" htmlFor="tenant-switcher">
        سازمان فعال
      </label>
      <select
        id="tenant-switcher"
        className="select select-sm"
        value={tenantId || ''}
        onChange={(e) => navigate(`/organizer/${e.target.value}`)}
      >
        {tenants.length === 0 ? (
          <option value={tenantId || ''}>سازمان انتخاب‌شده</option>
        ) : (
          tenants.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} ({ROLE_LABEL_MAP[t.role] || t.role})
            </option>
          ))
        )}
      </select>
    </div>
  );

  const fullBreadcrumbs = [
    { label: activeTenant?.name || 'برگزارکننده', to: `/organizer/${tenantId}` },
    ...breadcrumbs,
  ];

  return (
    <AppShell
      navGroups={navGroups}
      switcherSlot={switcher}
      breadcrumbs={fullBreadcrumbs}
      topbarActions={
        <Link to="/organizations/new" className="btn btn-secondary btn-sm">
          سازمان جدید
        </Link>
      }
    >
      {children || <Outlet />}
    </AppShell>
  );
}
