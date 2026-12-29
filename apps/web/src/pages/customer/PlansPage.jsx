import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
} from '../../components/ui.jsx';
import { useAuth } from '../../hooks/useAuth.jsx';
import { CustomerLayout } from '../../layouts/CustomerLayout.jsx';
import { identityApi } from '../../services/identity.api.js';
import { extractErrorMessage, formatMoney, formatNumber } from '../../utils/format.js';

export function PlansPage() {
  const { isAuthenticated } = useAuth();
  const [plans, setPlans] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadPlans = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await identityApi.listPublicPlans();
      setPlans(Array.isArray(res) ? res : []);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPlans();
  }, [loadPlans]);

  return (
    <CustomerLayout breadcrumbs={[{ label: 'پلن‌های اشتراک' }]}>
      <PageHeader
        title="پلن‌های اشتراک برگزارکنندگان"
        subtitle="برای ایجاد سازمان برگزارکننده و انتشار رویدادها، یکی از پلن‌های فعال زیر را انتخاب کنید."
        actions={
          <Link
            to={isAuthenticated ? '/organizations/new' : '/register'}
            className="btn btn-primary btn-sm"
          >
            {isAuthenticated ? 'ایجاد سازمان جدید' : 'ثبت‌نام و شروع'}
          </Link>
        }
      />

      {loading ? (
        <div className="panel">
          <LoadingState rows={3} />
        </div>
      ) : error ? (
        <ErrorState message={error} onRetry={loadPlans} />
      ) : plans.length === 0 ? (
        <div className="panel">
          <EmptyState
            title="پلن فعالی تعریف نشده است"
            description="در حال حاضر هیچ پلن اشتراک فعالی در سامانه موجود نیست."
          />
        </div>
      ) : (
        <div className="grid-3">
          {plans.map((plan) => (
            <div key={plan.id} className="plan-card">
              <div>
                <h2 className="panel-title">{plan.name}</h2>
              </div>
              <div className="plan-price">{formatMoney(plan.price)}</div>
              <div className="plan-limits">
                <div className="plan-limit-row">
                  <span>حداکثر رویداد فعال هم‌زمان</span>
                  <strong className="tabular">{formatNumber(plan.maxActiveEvents)}</strong>
                </div>
                <div className="plan-limit-row">
                  <span>حداکثر کمپین در ماه</span>
                  <strong className="tabular">{formatNumber(plan.maxCampaignsPerMonth)}</strong>
                </div>
              </div>
              <Link
                to={isAuthenticated ? `/organizations/new?planId=${plan.id}` : '/register'}
                className="btn btn-primary btn-block"
              >
                {isAuthenticated ? 'ایجاد سازمان با این پلن' : 'شروع کنید'}
              </Link>
            </div>
          ))}
        </div>
      )}
    </CustomerLayout>
  );
}
