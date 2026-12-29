import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  Pagination,
  StatusText,
} from '../../components/ui.jsx';
import { OrganizerLayout } from '../../layouts/OrganizerLayout.jsx';
import { ORDER_STATUS_OPTIONS } from '../../services/constants.js';
import { ticketingApi } from '../../services/ticketing.api.js';
import {
  extractErrorMessage,
  formatDateTime,
  formatMoney,
  formatNumber,
  shortId,
} from '../../utils/format.js';

export function OrganizerOrdersPage() {
  const { tenantId } = useParams();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadOrders = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await ticketingApi.listTenantOrders(tenantId, {
        page,
        limit: 20,
        status: status || undefined,
      });
      setData(res);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [tenantId, page, status]);

  useEffect(() => {
    loadOrders();
  }, [loadOrders]);

  const items = data?.items || [];

  return (
    <OrganizerLayout breadcrumbs={[{ label: 'سفارش‌ها' }]}>
      <PageHeader
        title="سفارش‌های سازمان"
        subtitle="فهرست تمامی سفارش‌های ثبت‌شده برای سانس‌های این سازمان."
      />

      <div className="filter-bar">
        <div className="row">
          <label htmlFor="tenant-order-status" className="text-sm text-secondary">
            وضعیت سفارش:
          </label>
          <select
            id="tenant-order-status"
            className="select select-sm"
            style={{ width: 200 }}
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
            title="سفارشی یافت نشد"
            description="هنوز هیچ سفارشی با این فیلتر برای سازمان شما ثبت نشده است."
          />
        ) : (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>شناسه سفارش</th>
                    <th>رویداد</th>
                    <th>شناسه خریدار</th>
                    <th>تعداد صندلی</th>
                    <th>مبلغ کل</th>
                    <th>وضعیت</th>
                    <th>تاریخ ثبت</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((order) => (
                    <tr key={order.id}>
                      <td className="mono">{shortId(order.id)}</td>
                      <td className="fw-500">{order.eventTitle}</td>
                      <td className="mono text-secondary">{shortId(order.userId)}</td>
                      <td className="numeric">{formatNumber(order.items?.length || 0)}</td>
                      <td className="numeric fw-600">{formatMoney(order.totalAmount)}</td>
                      <td>
                        <StatusText status={order.status} />
                      </td>
                      <td className="tabular text-secondary">{formatDateTime(order.createdAt)}</td>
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
    </OrganizerLayout>
  );
}
