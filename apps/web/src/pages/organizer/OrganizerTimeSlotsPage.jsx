import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import {
  BooleanStatus,
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
} from '../../components/ui.jsx';
import { OrganizerLayout } from '../../layouts/OrganizerLayout.jsx';
import { eventsApi } from '../../services/events.api.js';
import { extractErrorMessage } from '../../utils/format.js';

export function OrganizerTimeSlotsPage() {
  const { tenantId } = useParams();
  const [slots, setSlots] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadSlots = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await eventsApi.listTenantTimeSlots(tenantId);
      setSlots(Array.isArray(res) ? res : []);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  useEffect(() => {
    loadSlots();
  }, [loadSlots]);

  return (
    <OrganizerLayout breadcrumbs={[{ label: 'بازه‌های زمانی' }]}>
      <PageHeader
        title="بازه‌های زمانی فعال"
        subtitle="فهرست فقط‌خواندنی بازه‌های زمانی تعریف‌شده توسط مدیر پلتفرم برای انتخاب در سانس‌ها."
      />

      <div className="panel">
        {loading ? (
          <LoadingState rows={4} />
        ) : error ? (
          <div className="panel-body">
            <ErrorState message={error} onRetry={loadSlots} />
          </div>
        ) : slots.length === 0 ? (
          <EmptyState
            title="بازه زمانی فعالی ثبت نشده است"
            description="تعریف بازه‌های زمانی بر عهده مدیر پلتفرم است."
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>شروع</th>
                  <th>پایان</th>
                  <th>وضعیت</th>
                  <th>شناسه</th>
                </tr>
              </thead>
              <tbody>
                {slots.map((slot) => (
                  <tr key={slot.id}>
                    <td className="tabular ltr" style={{ textAlign: 'start' }}>
                      {slot.startsAt}
                    </td>
                    <td className="tabular ltr" style={{ textAlign: 'start' }}>
                      {slot.endsAt}
                    </td>
                    <td>
                      <BooleanStatus value={slot.isActive} />
                    </td>
                    <td className="mono text-muted">{slot.id}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </OrganizerLayout>
  );
}
