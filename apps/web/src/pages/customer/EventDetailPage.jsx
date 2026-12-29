import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  EmptyState,
  ErrorState,
  KeyValueGrid,
  LoadingState,
  PageHeader,
  StatusText,
} from '../../components/ui.jsx';
import { CustomerLayout } from '../../layouts/CustomerLayout.jsx';
import { CATEGORY_LABEL_MAP } from '../../services/constants.js';
import { eventsApi } from '../../services/events.api.js';
import { extractErrorMessage, formatDate, formatMoney } from '../../utils/format.js';

export function EventDetailPage() {
  const { eventId } = useParams();
  const [event, setEvent] = useState(null);
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [ev, sessList] = await Promise.all([
        eventsApi.getPublishedEvent(eventId),
        eventsApi.listPublishedEventSessions(eventId),
      ]);
      setEvent(ev);
      setSessions(Array.isArray(sessList) ? sessList : []);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  return (
    <CustomerLayout
      breadcrumbs={[
        { label: 'رویدادها', to: '/events' },
        { label: event?.title || 'جزئیات رویداد' },
      ]}
    >
      {loading ? (
        <div className="panel">
          <LoadingState rows={5} />
        </div>
      ) : error ? (
        <ErrorState message={error} onRetry={loadData} />
      ) : !event ? (
        <div className="panel">
          <EmptyState
            title="رویداد یافت نشد"
            description="ممکن است این رویداد هنوز منتشر نشده یا حذف شده باشد."
            action={
              <Link to="/events" className="btn btn-secondary">
                بازگشت به فهرست رویدادها
              </Link>
            }
          />
        </div>
      ) : (
        <div className="stack-lg">
          <PageHeader
            title={event.title}
            subtitle={CATEGORY_LABEL_MAP[event.category] || event.category}
            actions={
              <Link to="/events" className="btn btn-secondary">
                بازگشت به رویدادها
              </Link>
            }
          />

          <div className="panel">
            <div className="panel-body stack-md">
              <KeyValueGrid
                items={[
                  {
                    label: 'دسته‌بندی',
                    value: CATEGORY_LABEL_MAP[event.category] || event.category,
                  },
                  { label: 'وضعیت', value: <StatusText status={event.status} /> },
                  {
                    label: 'بازه برگزاری',
                    tabular: true,
                    value: event.startsAtDate
                      ? event.endsAtDate && event.endsAtDate !== event.startsAtDate
                        ? `${formatDate(event.startsAtDate)} تا ${formatDate(event.endsAtDate)}`
                        : formatDate(event.startsAtDate)
                      : '—',
                  },
                  {
                    label: 'تعداد سانس‌های فعال',
                    tabular: true,
                    value: sessions.length,
                  },
                ]}
              />
              {event.description && (
                <>
                  <hr className="divider" />
                  <p className="text-secondary" style={{ whiteSpace: 'pre-line' }}>
                    {event.description}
                  </p>
                </>
              )}
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <h2 className="panel-title">سانس‌های قابل رزرو</h2>
            </div>
            {sessions.length === 0 ? (
              <EmptyState
                title="سانس فعالی برای این رویداد وجود ندارد"
                description="در حال حاضر سانسی برای فروش بلیت زمان‌بندی نشده است."
              />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>تاریخ اجرا</th>
                      <th>ساعت</th>
                      <th>محل برگزاری</th>
                      <th>قیمت هر بلیت</th>
                      <th>وضعیت</th>
                      <th>عملیات</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sessions.map((session) => (
                      <tr key={session.id}>
                        <td className="tabular fw-500">{formatDate(session.slotDate)}</td>
                        <td className="tabular ltr" style={{ textAlign: 'start' }}>
                          {session.startTime} – {session.endTime}
                        </td>
                        <td>{session.venueName}</td>
                        <td className="numeric fw-600">{formatMoney(session.ticketPrice)}</td>
                        <td>
                          <StatusText status={session.status} />
                        </td>
                        <td>
                          <Link
                            to={`/sessions/${session.id}`}
                            className="btn btn-primary btn-sm"
                          >
                            انتخاب صندلی
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </CustomerLayout>
  );
}
