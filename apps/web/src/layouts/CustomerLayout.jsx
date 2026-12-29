import { Link, Outlet } from 'react-router-dom';
import {
  BellIcon,
  BuildingIcon,
  CalendarIcon,
  LayersIcon,
  ReceiptIcon,
  ShieldIcon,
} from '../components/Icons.jsx';
import { useAuth } from '../hooks/useAuth.jsx';
import { AppShell } from './AppShell.jsx';

export function CustomerLayout({ breadcrumbs = [{ label: 'رویدادها', to: '/events' }], children }) {
  const { isAuthenticated, isPlatformAdmin, tenants } = useAuth();

  const navGroups = [
    {
      title: 'کشف و خرید',
      items: [
        { to: '/events', label: 'رویدادهای منتشرشده', icon: CalendarIcon },
        { to: '/plans', label: 'پلن‌های اشتراک', icon: LayersIcon },
      ],
    },
  ];

  if (isAuthenticated) {
    navGroups.push({
      title: 'حساب کاربری',
      items: [
        { to: '/orders', label: 'سفارش‌های من', icon: ReceiptIcon },
        { to: '/notifications', label: 'اعلان‌ها', icon: BellIcon },
      ],
    });

    const orgItems = [];
    if (tenants.length > 0) {
      orgItems.push({
        to: `/organizer/${tenants[0].id}`,
        label: `پنل برگزارکننده (${tenants[0].name})`,
        icon: BuildingIcon,
      });
    }
    orgItems.push({
      to: '/organizations/new',
      label: 'ایجاد سازمان جدید',
      icon: BuildingIcon,
    });
    navGroups.push({
      title: 'برگزارکنندگان',
      items: orgItems,
    });

    if (isPlatformAdmin) {
      navGroups.push({
        title: 'مدیریت پلتفرم',
        items: [{ to: '/admin/plans', label: 'پنل مدیر پلتفرم', icon: ShieldIcon }],
      });
    }
  }

  return (
    <AppShell
      navGroups={navGroups}
      breadcrumbs={breadcrumbs}
      topbarActions={
        !isAuthenticated ? (
          <Link to="/login" className="btn btn-primary btn-sm">
            ورود / ثبت‌نام
          </Link>
        ) : tenants.length > 0 ? (
          <Link to={`/organizer/${tenants[0].id}`} className="btn btn-secondary btn-sm">
            پنل برگزارکننده
          </Link>
        ) : (
          <Link to="/organizations/new" className="btn btn-secondary btn-sm">
            ساخت سازمان
          </Link>
        )
      }
    >
      {children || <Outlet />}
    </AppShell>
  );
}
