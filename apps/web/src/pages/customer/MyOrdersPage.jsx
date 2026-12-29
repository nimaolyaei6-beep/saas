import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  Pagination,
  StatusText,
} from '../../components/ui.jsx';
import { CustomerLayout } from '../../layouts/CustomerLayout.jsx';
import { ORDER_STATUS_OPTIONS } from '../../services/constants.js';
import { ticketingApi } from '../../services/ticketing.api.js';
import {
  extractErrorMessage,
  formatDateTime,
  formatMoney,
  formatNumber,
  shortId,
} from '../../utils/format.js';

export function MyOrdersPage() {
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadOrders = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await ticketingApi.listMyOrders({
        page,
        limit: 15,
        status: status || undefined,
      });
      setData(res);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [page, status]);

  useEffect(() => {
    loadOrders();
  }, [loadOrders]);

  const items = data?.items || [];

  return (
    <CustomerLayout breadcrumbs={[{ label: 'سفارش‌های من' }]}>
      <PageHeader
        title="سفارش‌های من"
        subtitle="سوابق رزرو و خرید بلیت‌های شما همراه با وضعیت پرداخت."
        actions={
          <Link to="/events" className="btn btn-primary btn-sm">
            مشاهده رویدادها
          </Link>
        }
      />

      <div className="filter-bar">
        <div className="row">
          <label htmlFor="my-orders-status" className="text-sm text-secondary">
            وضعیت:
          </label>
          <select
            id="my-orders-status"
            className="select select-sm"
            style={{ width: 190 }}
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
          >
            {ORDER_STATUS_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="panel">
        {loading ? (
          <LoadingState rows={5} />
        ) : error ? (
          <div className="panel-body">
            <ErrorState message={error} onRetry={loadOrders} />
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            title="سفارشی ثبت نشده است"
            description="هنوز هیچ سفارشی با این فیلتر در حساب کاربری شما موجود نیست."
            action={
              <Link to="/events" className="btn btn-secondary">
                کشف رویدادها
              </Link>
            }
          />
        ) : (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>شناسه سفارش</th>
                    <th>رویداد</th>
                    <th>تعداد بلیت</th>
                    <th>مبلغ کل</th>
                    <th>وضعیت</th>
                    <th>تاریخ ثبت</th>
                    <th>جزئیات</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((order) => (
                    <tr key={order.id}>
                      <td className="mono">{shortId(order.id)}</td>
                      <td className="fw-500">{order.eventTitle}</td>
                      <td className="numeric">{formatNumber(order.items?.length || 0)}</td>
                      <td className="numeric fw-600">{formatMoney(order.totalAmount)}</td>
                      <td>
                        <StatusText status={order.status} />
                      </td>
                      <td className="tabular text-secondary">{formatDateTime(order.createdAt)}</td>
                      <td>
                        <Link to={`/orders/${order.id}`} className="btn btn-secondary btn-sm">
                          {order.status === 'PENDING_PAYMENT' ? 'تکمیل پرداخت' : 'مشاهده'}
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination
              page={data.page}
              totalPages={data.totalPages}
              total={data.total}
              limit={data.limit}
              onPageChange={setPage}
            />
          </>
        )}
      </div>
    </CustomerLayout>
  );
}
