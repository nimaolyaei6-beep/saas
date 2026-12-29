import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ConfirmDialog, Modal } from '../../components/Modal.jsx';
import {
  Banner,
  EmptyState,
  ErrorState,
  Field,
  KeyValueGrid,
  LoadingState,
  PageHeader,
  Pagination,
  StatusText,
} from '../../components/ui.jsx';
import { useToast } from '../../hooks/useToast.jsx';
import { OrganizerLayout } from '../../layouts/OrganizerLayout.jsx';
import { audienceApi } from '../../services/audience.api.js';
import { CATEGORY_LABEL_MAP } from '../../services/constants.js';
import { eventsApi } from '../../services/events.api.js';
import { ticketingApi } from '../../services/ticketing.api.js';
import {
  extractErrorMessage,
  formatDate,
  formatDateTime,
  formatMoney,
  formatNumber,
} from '../../utils/format.js';

export function OrganizerEventDetailPage() {
  const { tenantId, eventId } = useParams();
  const toast = useToast();

  const [event, setEvent] = useState(null);
  const [sessions, setSessions] = useState([]);
  const [venues, setVenues] = useState([]);
  const [timeSlots, setTimeSlots] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Create/Edit session modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingSession, setEditingSession] = useState(null);
  const [venueId, setVenueId] = useState('');
  const [timeSlotId, setTimeSlotId] = useState('');
  const [sessionDate, setSessionDate] = useState('');
  const [ticketPrice, setTicketPrice] = useState('');
  const [saving, setSaving] = useState(false);

  // Confirm actions
  const [actionTarget, setActionTarget] = useState(null);
  const [actionBusy, setActionBusy] = useState(false);

  // Sales summary modal
  const [salesModal, setSalesModal] = useState({ open: false, loading: false, data: null, error: '' });

  // Waitlist modal
  const [waitlistModal, setWaitlistModal] = useState({
    open: false,
    sessionId: null,
    page: 1,
    loading: false,
    data: null,
    error: '',
  });

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [ev, sessList, tenantVenues, catalogVenues, slots] = await Promise.all([
        eventsApi.getEvent(tenantId, eventId),
        eventsApi.listSessions(tenantId, eventId),
        eventsApi.listTenantVenues(tenantId),
        eventsApi.listVenueCatalog(),
        eventsApi.listTenantTimeSlots(tenantId),
      ]);
      setEvent(ev);
      setSessions(Array.isArray(sessList) ? sessList : []);
      const combinedVenues = [
        ...(Array.isArray(tenantVenues) ? tenantVenues.filter((v) => v.isActive) : []),
        ...(Array.isArray(catalogVenues) ? catalogVenues : []),
      ];
      setVenues(combinedVenues);
      setTimeSlots(Array.isArray(slots) ? slots : []);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [tenantId, eventId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const venueNameMap = useMemo(
    () => Object.fromEntries(venues.map((v) => [v.id, `${v.name} (${v.city})`])),
    [venues],
  );

  const slotLabelMap = useMemo(
    () => Object.fromEntries(timeSlots.map((t) => [t.id, `${t.startsAt} – ${t.endsAt}`])),
    [timeSlots],
  );

  const openCreateSession = () => {
    setEditingSession(null);
    setVenueId(venues[0]?.id || '');
    setTimeSlotId(timeSlots[0]?.id || '');
    setSessionDate('');
    setTicketPrice('250000');
    setModalOpen(true);
  };

  const openEditSession = (session) => {
    setEditingSession(session);
    setVenueId(session.venueId);
    setTimeSlotId(session.timeSlotId);
    setSessionDate(session.sessionDate);
    setTicketPrice(String(session.ticketPrice));
    setModalOpen(true);
  };

  const handleSaveSession = async (e) => {
    e.preventDefault();
    if (!/^\d+$/.test(ticketPrice.trim())) {
      toast.error('قیمت بلیت باید عدد صحیح غیرمنفی باشد.');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        venueId,
        timeSlotId,
        sessionDate,
        ticketPrice: ticketPrice.trim(),
      };
      if (editingSession) {
        await eventsApi.updateSession(tenantId, editingSession.id, payload);
        toast.success('سانس بروزرسانی شد.');
      } else {
        await eventsApi.createSession(tenantId, eventId, payload);
        toast.success('سانس جدید ثبت شد.');
      }
      setModalOpen(false);
      await loadAll();
    } catch (err) {
      toast.error(extractErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const runAction = async () => {
    if (!actionTarget) return;
    setActionBusy(true);
    try {
      const { type, session } = actionTarget;
      if (type === 'delete') {
        await eventsApi.deleteSession(tenantId, session.id);
        toast.success('سانس حذف شد.');
      } else if (type === 'cancel') {
        await eventsApi.cancelSession(tenantId, session.id);
        toast.success('سانس لغو شد.');
      } else if (type === 'complete') {
        await eventsApi.completeSession(tenantId, session.id);
        toast.success('سانس به وضعیت برگزارشده تغییر یافت.');
      }
      setActionTarget(null);
      await loadAll();
    } catch (err) {
      toast.error(extractErrorMessage(err));
    } finally {
      setActionBusy(false);
    }
  };

  const openSalesSummary = async (sessionId) => {
    setSalesModal({ open: true, loading: true, data: null, error: '' });
    try {
      const data = await ticketingApi.getSessionSalesSummary(tenantId, sessionId);
      setSalesModal({ open: true, loading: false, data, error: '' });
    } catch (err) {
      setSalesModal({ open: true, loading: false, data: null, error: extractErrorMessage(err) });
    }
  };

  const loadWaitlist = async (sessionId, page = 1) => {
    setWaitlistModal({ open: true, sessionId, page, loading: true, data: null, error: '' });
    try {
      const data = await audienceApi.listSessionWaitlist(tenantId, sessionId, { page, limit: 20 });
      setWaitlistModal({ open: true, sessionId, page, loading: false, data, error: '' });
    } catch (err) {
      setWaitlistModal({
        open: true,
        sessionId,
        page,
        loading: false,
        data: null,
        error: extractErrorMessage(err),
      });
    }
  };

  return (
    <OrganizerLayout
      breadcrumbs={[
        { label: 'رویدادها', to: `/organizer/${tenantId}/events` },
        { label: event?.title || 'مدیریت سانس‌ها' },
      ]}
    >
      {loading ? (
        <div className="panel">
          <LoadingState rows={5} />
        </div>
      ) : error ? (
        <ErrorState message={error} onRetry={loadAll} />
      ) : (
        <div className="stack-lg">
          <PageHeader
            title={event?.title}
            subtitle={`${CATEGORY_LABEL_MAP[event?.category] || event?.category || ''} · مدیریت سانس‌ها، گزارش فروش و لیست انتظار`}
            actions={
              <>
                <Link to={`/organizer/${tenantId}/events`} className="btn btn-secondary">
                  بازگشت به رویدادها
                </Link>
                {(event?.status === 'DRAFT' || event?.status === 'PUBLISHED') && (
                  <button type="button" className="btn btn-primary" onClick={openCreateSession}>
                    افزودن سانس
                  </button>
                )}
              </>
            }
          />

          <div className="panel">
            <div className="panel-body">
              <KeyValueGrid
                items={[
                  { label: 'وضعیت رویداد', value: <StatusText status={event?.status} /> },
                  {
                    label: 'تعداد سانس‌ها',
                    value: formatNumber(sessions.length),
                    tabular: true,
                  },
                  {
                    label: 'عملیات معلق',
                    value: event?.pendingOperation || 'ندارد',
                  },
                ]}
              />
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <h2 className="panel-title">سانس‌های رویداد</h2>
            </div>
            {sessions.length === 0 ? (
              <EmptyState
                title="سانسی برای این رویداد تعریف نشده است"
                description="برای انتشار رویداد حداقل یک سانس با سالن و بازه زمانی معتبر لازم است."
                action={
                  <button type="button" className="btn btn-primary" onClick={openCreateSession}>
                    ثبت اولین سانس
                  </button>
                }
              />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>تاریخ</th>
                      <th>ساعت</th>
                      <th>سالن</th>
                      <th>قیمت بلیت</th>
                      <th>وضعیت</th>
                      <th>عملیات</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sessions.map((s) => (
                      <tr key={s.id}>
                        <td className="tabular fw-500">{formatDate(s.sessionDate)}</td>
                        <td className="tabular ltr" style={{ textAlign: 'start' }}>
                          {s.timeSlot
                            ? `${s.timeSlot.startsAt} – ${s.timeSlot.endsAt}`
                            : slotLabelMap[s.timeSlotId] || '—'}
                        </td>
                        <td>{venueNameMap[s.venueId] || s.venueId}</td>
                        <td className="numeric fw-600">{formatMoney(s.ticketPrice)}</td>
                        <td>
                          <StatusText status={s.status} />
                        </td>
                        <td>
                          <div className="table-actions">
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => openSalesSummary(s.id)}
                            >
                              گزارش فروش
                            </button>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => loadWaitlist(s.id, 1)}
                            >
                              لیست انتظار
                            </button>
                            {s.status === 'SCHEDULED' && (
                              <>
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-sm"
                                  onClick={() => openEditSession(s)}
                                >
                                  ویرایش
                                </button>
                                {event?.status === 'PUBLISHED' ? (
                                  <>
                                    <button
                                      type="button"
                                      className="btn btn-ghost btn-sm"
                                      onClick={() => setActionTarget({ type: 'complete', session: s })}
                                    >
                                      پایان
                                    </button>
                                    <button
                                      type="button"
                                      className="btn btn-danger-outline btn-sm"
                                      onClick={() => setActionTarget({ type: 'cancel', session: s })}
                                    >
                                      لغو
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    className="btn btn-danger-outline btn-sm"
                                    onClick={() => setActionTarget({ type: 'delete', session: s })}
                                  >
                                    حذف
                                  </button>
                                )}
                              </>
                            )}
                          </div>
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

      {/* Session Create/Edit Modal */}
      <Modal
        open={modalOpen}
        title={editingSession ? 'ویرایش سانس' : 'افزودن سانس جدید'}
        onClose={saving ? undefined : () => setModalOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setModalOpen(false)}
              disabled={saving}
            >
              انصراف
            </button>
            <button
              type="submit"
              form="session-form"
              className="btn btn-primary"
              disabled={saving}
            >
              {saving ? 'در حال ذخیره...' : 'ذخیره'}
            </button>
          </>
        }
      >
        <form id="session-form" className="form-grid" onSubmit={handleSaveSession}>
          <Field label="سالن برگزاری" htmlFor="sess-venue" required>
            <select
              id="sess-venue"
              className="select"
              value={venueId}
              onChange={(e) => setVenueId(e.target.value)}
              required
            >
              <option value="">انتخاب سالن</option>
              {venues.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} — {v.city} ({v.isCatalog ? 'کاتالوگ' : 'اختصاصی'} · ظرفیت {formatNumber(v.capacity)})
                </option>
              ))}
            </select>
          </Field>
          <Field label="بازه زمانی" htmlFor="sess-slot" required>
            <select
              id="sess-slot"
              className="select"
              value={timeSlotId}
              onChange={(e) => setTimeSlotId(e.target.value)}
              required
            >
              <option value="">انتخاب بازه زمانی</option>
              {timeSlots.map((slot) => (
                <option key={slot.id} value={slot.id}>
                  {slot.startsAt} تا {slot.endsAt}
                </option>
              ))}
            </select>
          </Field>
          <div className="form-row-2">
            <Field label="تاریخ سانس (میلادی YYYY-MM-DD)" htmlFor="sess-date" required>
              <input
                id="sess-date"
                type="date"
                dir="ltr"
                className="input"
                value={sessionDate}
                onChange={(e) => setSessionDate(e.target.value)}
                required
              />
            </Field>
            <Field label="قیمت پایه هر بلیت (عدد صحیح)" htmlFor="sess-price" required>
              <input
                id="sess-price"
                type="text"
                inputMode="numeric"
                dir="ltr"
                className="input tabular"
                value={ticketPrice}
                onChange={(e) => setTicketPrice(e.target.value.replace(/[^\d]/g, ''))}
                required
              />
            </Field>
          </div>
          {(venues.length === 0 || timeSlots.length === 0) && (
            <Banner tone="warning">
              برای ثبت سانس حداقل یک سالن فعال و یک بازه زمانی فعال لازم است.
            </Banner>
          )}
        </form>
      </Modal>

      {/* Sales Summary Modal */}
      <Modal
        open={salesModal.open}
        title="گزارش فروش سانس"
        size="lg"
        onClose={() => setSalesModal({ open: false, loading: false, data: null, error: '' })}
      >
        {salesModal.loading ? (
          <LoadingState rows={3} />
        ) : salesModal.error ? (
          <ErrorState message={salesModal.error} />
        ) : salesModal.data ? (
          <div className="stack-md">
            <div className="stat-strip">
              <div className="stat-cell">
                <span className="stat-label">درآمد ناخالص پرداخت‌شده</span>
                <span className="stat-value" style={{ fontSize: '1.15rem' }}>
                  {formatMoney(salesModal.data.grossRevenue)}
                </span>
              </div>
              <div className="stat-cell">
                <span className="stat-label">سفارش‌های پرداخت‌شده</span>
                <span className="stat-value">{formatNumber(salesModal.data.paidOrdersCount)}</span>
              </div>
              <div className="stat-cell">
                <span className="stat-label">بلیت‌های فروخته‌شده</span>
                <span className="stat-value">{formatNumber(salesModal.data.soldSeatsCount)}</span>
              </div>
            </div>

            <div className="grid-2">
              <div className="stack-xs">
                <div className="text-sm fw-600">وضعیت صندلی‌ها</div>
                <div className="row-between text-sm">
                  <span className="text-secondary">آزاد</span>
                  <span className="tabular">{formatNumber(salesModal.data.seatsByStatus?.AVAILABLE)}</span>
                </div>
                <div className="row-between text-sm">
                  <span className="text-secondary">رزروشده</span>
                  <span className="tabular">{formatNumber(salesModal.data.seatsByStatus?.RESERVED)}</span>
                </div>
                <div className="row-between text-sm">
                  <span className="text-secondary">فروخته‌شده</span>
                  <span className="tabular">{formatNumber(salesModal.data.seatsByStatus?.SOLD)}</span>
                </div>
              </div>
              <div className="stack-xs">
                <div className="text-sm fw-600">وضعیت سفارش‌ها</div>
                <div className="row-between text-sm">
                  <span className="text-secondary">پرداخت‌شده</span>
                  <span className="tabular">{formatNumber(salesModal.data.ordersByStatus?.PAID)}</span>
                </div>
                <div className="row-between text-sm">
                  <span className="text-secondary">در انتظار پرداخت</span>
                  <span className="tabular">{formatNumber(salesModal.data.ordersByStatus?.PENDING_PAYMENT)}</span>
                </div>
                <div className="row-between text-sm">
                  <span className="text-secondary">ناموفق / منقضی</span>
                  <span className="tabular">
                    {formatNumber(
                      (salesModal.data.ordersByStatus?.PAYMENT_FAILED || 0) +
                        (salesModal.data.ordersByStatus?.EXPIRED || 0),
                    )}
                  </span>
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </Modal>

      {/* Waitlist Modal */}
      <Modal
        open={waitlistModal.open}
        title="لیست انتظار فعال سانس"
        size="lg"
        onClose={() =>
          setWaitlistModal({ open: false, sessionId: null, page: 1, loading: false, data: null, error: '' })
        }
      >
        {waitlistModal.loading ? (
          <LoadingState rows={3} />
        ) : waitlistModal.error ? (
          <ErrorState message={waitlistModal.error} />
        ) : waitlistModal.data ? (
          <div className="stack-md">
            <div className="text-sm">
              تعداد افراد فعال در صف انتظار:{' '}
              <strong className="tabular">{formatNumber(waitlistModal.data.activeCount)}</strong>
            </div>
            {(waitlistModal.data.items || []).length === 0 ? (
              <EmptyState title="لیست انتظار خالی است" />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>شناسه کاربر (userId)</th>
                      <th>وضعیت</th>
                      <th>زمان ثبت</th>
                    </tr>
                  </thead>
                  <tbody>
                    {waitlistModal.data.items.map((item) => (
                      <tr key={item.userId}>
                        <td className="mono">{item.userId}</td>
                        <td>
                          <StatusText status={item.status} />
                        </td>
                        <td className="tabular">{formatDateTime(item.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {waitlistModal.data.meta && (
                  <Pagination
                    page={waitlistModal.data.meta.page}
                    totalPages={waitlistModal.data.meta.totalPages}
                    total={waitlistModal.data.meta.total}
                    limit={waitlistModal.data.meta.limit}
                    onPageChange={(nextPage) => loadWaitlist(waitlistModal.sessionId, nextPage)}
                  />
                )}
              </div>
            )}
          </div>
        ) : null}
      </Modal>

      <ConfirmDialog
        open={Boolean(actionTarget)}
        title={
          actionTarget?.type === 'delete'
            ? 'حذف سانس'
            : actionTarget?.type === 'cancel'
              ? 'لغو سانس'
              : 'پایان سانس'
        }
        description="آیا از انجام این عملیات روی سانس انتخاب‌شده مطمئن هستید؟"
        confirmLabel="تأیید"
        danger={actionTarget?.type !== 'complete'}
        loading={actionBusy}
        onConfirm={runAction}
        onClose={() => setActionTarget(null)}
      />
    </OrganizerLayout>
  );
}
