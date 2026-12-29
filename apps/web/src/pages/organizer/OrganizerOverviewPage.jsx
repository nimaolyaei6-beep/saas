import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ErrorState, LoadingState, PageHeader, StatusText } from '../../components/ui.jsx';
import { OrganizerLayout } from '../../layouts/OrganizerLayout.jsx';
import { audienceApi } from '../../services/audience.api.js';
import { eventsApi } from '../../services/events.api.js';
import { identityApi } from '../../services/identity.api.js';
import { ticketingApi } from '../../services/ticketing.api.js';
import {
  extractErrorMessage,
  formatDate,
  formatMoney,
  formatNumber,
} from '../../utils/format.js';

export function OrganizerOverviewPage() {
  const { tenantId } = useParams();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [summary, setSummary] = useState(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [tenant, subscription, events, venues, ordersRes, customersRes, campaignsRes] =
        await Promise.all([
          identityApi.getTenant(tenantId),
          identityApi.getSubscription(tenantId),
          eventsApi.listEvents(tenantId),
          eventsApi.listTenantVenues(tenantId),
          ticketingApi.listTenantOrders(tenantId, { page: 1, limit: 5 }),
          audienceApi.listCustomers(tenantId, { page: 1, limit: 1 }),
          audienceApi.listCampaigns(tenantId, { page: 1, limit: 1 }),
        ]);

      setSummary({
        tenant,
        subscription,
        events: Array.isArray(events) ? events : [],
        venues: Array.isArray(venues) ? venues : [],
        recentOrders: ordersRes?.items || [],
        totalOrders: ordersRes?.total ?? 0,
        totalCustomers: customersRes?.meta?.total ?? 0,
        totalCampaigns: campaignsRes?.meta?.total ?? 0,
      });
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  return (
    <OrganizerLayout breadcrumbs={[{ label: 'نمای کلی' }]}>
      <PageHeader
        title={summary?.tenant?.name || 'داشبورد برگزارکننده'}
        subtitle={
          summary?.subscription?.current?.plan?.name
            ? `پلن فعال: ${summary.subscription.current.plan.name}`
            : 'خلاصه وضعیت رویدادها، سفارش‌ها و مخاطبان سازمان.'
        }
        actions={
          <Link to={`/organizer/${tenantId}/events`} className="btn btn-primary btn-sm">
            مدیریت رویدادها
          </Link>
        }
      />

      {loading ? (
        <div className="panel">
          <LoadingState rows={5} />
        </div>
      ) : error ? (
        <ErrorState message={error} onRetry={loadOverview} />
      ) : (
        <div className="stack-lg">
          <div className="stat-strip">
            <div className="stat-cell">
              <span className="stat-label">تعداد کل رویدادها</span>
              <span className="stat-value">{formatNumber(summary.events.length)}</span>
              <span className="stat-hint tabular">
                منتشرشده: {formatNumber(summary.events.filter((e) => e.status === 'PUBLISHED').length)}
              </span>
            </div>
            <div className="stat-cell">
              <span className="stat-label">سفارش‌های ثبت‌شده</span>
              <span className="stat-value">{formatNumber(summary.totalOrders)}</span>
              <span className="stat-hint">در کل سانس‌های سازمان</span>
            </div>
            <div className="stat-cell">
              <span className="stat-label">مشتریان (CRM)</span>
              <span className="stat-value">{formatNumber(summary.totalCustomers)}</span>
              <span className="stat-hint">با سابقه خرید موفق</span>
            </div>
            <div className="stat-cell">
              <span className="stat-label">کمپین‌های بازاریابی</span>
              <span className="stat-value">{formatNumber(summary.totalCampaigns)}</span>
              <span className="stat-hint tabular">
                سالن اختصاصی: {formatNumber(summary.venues.length)}
              </span>
            </div>
          </div>

          <div className="grid-2">
            <div className="panel">
              <div className="panel-header">
                <h2 className="panel-title">وضعیت اشتراک</h2>
                <Link to={`/organizer/${tenantId}/settings`} className="btn btn-secondary btn-sm">
                  تنظیمات و اشتراک
                </Link>
              </div>
              <div className="panel-body stack-sm">
                {summary.subscription?.current ? (
                  <>
                    <div className="row-between text-sm">
                      <span className="text-secondary">پلن</span>
                      <strong>{summary.subscription.current.plan?.name || '—'}</strong>
                    </div>
                    <div className="row-between text-sm">
                      <span className="text-secondary">وضعیت</span>
                      <StatusText status={summary.subscription.current.effectiveStatus} />
                    </div>
                    <div className="row-between text-sm">
                      <span className="text-secondary">سقف رویداد فعال</span>
                      <span className="tabular fw-600">
                        {formatNumber(summary.subscription.current.plan?.maxActiveEvents)}
                      </span>
                    </div>
                    <div className="row-between text-sm">
                      <span className="text-secondary">سقف کمپین ماهانه</span>
                      <span className="tabular fw-600">
                        {formatNumber(summary.subscription.current.plan?.maxCampaignsPerMonth)}
                      </span>
                    </div>
                    <div className="row-between text-sm">
                      <span className="text-secondary">تاریخ انقضا</span>
                      <span className="tabular">{formatDate(summary.subscription.current.endsAt)}</span>
                    </div>
                  </>
                ) : (
                  <p className="text-sm text-secondary">
                    این سازمان در حال حاضر اشتراک فعالی ندارد. برای انتشار رویداد یا ارسال کمپین باید اشتراک فعال کنید.
                  </p>
                )}
              </div>
            </div>

            <div className="panel">
              <div className="panel-header">
                <h2 className="panel-title">آخرین سفارش‌ها</h2>
                <Link to={`/organizer/${tenantId}/orders`} className="btn btn-secondary btn-sm">
                  مشاهده همه
                </Link>
              </div>
              {summary.recentOrders.length === 0 ? (
                <div className="panel-body text-sm text-secondary">
                  هنوز سفارشی برای این سازمان ثبت نشده است.
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>رویداد</th>
                        <th>مبلغ</th>
                        <th>وضعیت</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summary.recentOrders.map((order) => (
                        <tr key={order.id}>
                          <td className="fw-500">{order.eventTitle}</td>
                          <td className="numeric">{formatMoney(order.totalAmount)}</td>
                          <td>
                            <StatusText status={order.status} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          <p className="text-xs text-muted">
            توجه: گزارش فروش تجمیعی در سطح کل سازمان در API فعلی وجود ندارد. برای مشاهده آمار فروش و صندلی‌ها، به جزئیات هر سانس در بخش رویدادها مراجعه کنید.
          </p>
        </div>
      )}
    </OrganizerLayout>
  );
}
