import { Link, Outlet } from 'react-router-dom';
import {
  BuildingIcon,
  CalendarIcon,
  ClockIcon,
  LayersIcon,
  MapPinIcon,
  UsersIcon,
} from '../components/Icons.jsx';
import { AppShell } from './AppShell.jsx';

export function AdminLayout({ breadcrumbs = [], children }) {
  const navGroups = [
    {
      title: 'مدیریت پلتفرم',
      items: [
        { to: '/admin/plans', label: 'پلن‌های اشتراک', icon: LayersIcon },
        { to: '/admin/tenants', label: 'سازمان‌ها', icon: BuildingIcon },
        { to: '/admin/users', label: 'وضعیت کاربران', icon: UsersIcon },
      ],
    },
    {
      title: 'زیرساخت رویداد',
      items: [
        { to: '/admin/venues', label: 'کاتالوگ سالن‌ها', icon: MapPinIcon },
        { to: '/admin/time-slots', label: 'بازه‌های زمانی', icon: ClockIcon },
      ],
    },
    {
      title: 'سایر بخش‌ها',
      items: [{ to: '/events', label: 'بازگشت به رویدادها', icon: CalendarIcon }],
    },
  ];

  return (
    <AppShell
      navGroups={navGroups}
      breadcrumbs={[{ label: 'مدیر پلتفرم', to: '/admin/plans' }, ...breadcrumbs]}
      topbarActions={
        <Link to="/events" className="btn btn-secondary btn-sm">
          مشاهده سایت
        </Link>
      }
    >
      {children || <Outlet />}
    </AppShell>
  );
}
