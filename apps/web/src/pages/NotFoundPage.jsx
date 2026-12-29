import { Link } from 'react-router-dom';
import { EmptyState } from '../components/ui.jsx';
import { CustomerLayout } from '../layouts/CustomerLayout.jsx';

export function NotFoundPage() {
  return (
    <CustomerLayout breadcrumbs={[{ label: 'صفحه یافت نشد' }]}>
      <div className="panel">
        <EmptyState
          title="صفحه مورد نظر یافت نشد (۴۰۴)"
          description="آدرسی که وارد کرده‌اید وجود ندارد یا جابه‌جا شده است."
          action={
            <Link to="/events" className="btn btn-primary">
              بازگشت به رویدادها
            </Link>
          }
        />
      </div>
    </CustomerLayout>
  );
}
