import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { SeatGrid } from '../../components/SeatGrid.jsx';
import {
  Banner,
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
} from '../../components/ui.jsx';
import { useAuth } from '../../hooks/useAuth.jsx';
import { useToast } from '../../hooks/useToast.jsx';
import { CustomerLayout } from '../../layouts/CustomerLayout.jsx';
import { audienceApi } from '../../services/audience.api.js';
import { CATEGORY_LABEL_MAP } from '../../services/constants.js';
import { ticketingApi } from '../../services/ticketing.api.js';
import {
  extractErrorMessage,
  formatDate,
  formatMoney,
  formatNumber,
} from '../../utils/format.js';

export function SessionSeatPage() {
  const { sessionId } = useParams();
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();
  const toast = useToast();

  const [sessionData, setSessionData] = useState(null);
  const [selectedSeatIds, setSelectedSeatIds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [waitlistBusy, setWaitlistBusy] = useState(false);
  const [waitlistState, setWaitlistState] = useState(null);

  const loadSeats = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await ticketingApi.getPublicSessionSeats(sessionId);
      setSessionData(res);
      setSelectedSeatIds((prev) => {
        const availableSet = new Set(
          (res.seats || []).filter((s) => s.status === 'AVAILABLE').map((s) => s.seatId),
        );
        return prev.filter((id) => availableSet.has(id));
      });
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [sessionId]);

  useEffect(() => {
    loadSeats();
  }, [loadSeats]);

  const counts = useMemo(() => {
    const seats = sessionData?.seats || [];
    let available = 0;
    let reserved = 0;
    let sold = 0;
    for (const s of seats) {
      if (s.status === 'AVAILABLE') available += 1;
      else if (s.status === 'RESERVED') reserved += 1;
      else if (s.status === 'SOLD') sold += 1;
    }
    return { total: seats.length, available, reserved, sold };
  }, [sessionData]);

  const isTrulySoldOut = counts.total > 0 && counts.available === 0 && counts.reserved === 0;

  const selectedSeats = useMemo(() => {
    const set = new Set(selectedSeatIds);
    return (sessionData?.seats || []).filter((s) => set.has(s.seatId));
  }, [sessionData, selectedSeatIds]);

  const totalAmount = useMemo(() => {
    if (!sessionData?.ticketPrice) return '0';
    try {
      return (BigInt(sessionData.ticketPrice) * BigInt(selectedSeatIds.length)).toString();
    } catch {
      return '0';
    }
  }, [sessionData, selectedSeatIds]);

  const handleToggleSeat = (seat) => {
    if (seat.status !== 'AVAILABLE') return;
    setSelectedSeatIds((prev) =>
      prev.includes(seat.seatId)
        ? prev.filter((id) => id !== seat.seatId)
        : prev.length >= 100
          ? prev
          : [...prev, seat.seatId],
    );
  };

  const handleCreateOrder = async () => {
    if (!isAuthenticated) {
      navigate('/login', { state: { from: `/sessions/${sessionId}` } });
      return;
    }
    if (selectedSeatIds.length === 0) return;

    setSubmitting(true);
    try {
      const order = await ticketingApi.createOrder({
        sessionId,
        seatIds: selectedSeatIds,
      });
      toast.success('سفارش ثبت شد و صندلی‌ها به مدت ۱۰ دقیقه برای شما رزرو شدند.');
      navigate(`/orders/${order.id}`);
    } catch (err) {
      toast.error(extractErrorMessage(err));
      loadSeats();
    } finally {
      setSubmitting(false);
    }
  };

  const handleJoinWaitlist = async () => {
    if (!isAuthenticated) {
      navigate('/login', { state: { from: `/sessions/${sessionId}` } });
      return;
    }
    setWaitlistBusy(true);
    try {
      const entry = await audienceApi.joinWaitlist(sessionId);
      setWaitlistState(entry.status);
      toast.success('درخواست شما در لیست انتظار این سانس ثبت شد.');
    } catch (err) {
      toast.error(extractErrorMessage(err));
    } finally {
      setWaitlistBusy(false);
    }
  };

  const handleLeaveWaitlist = async () => {
    setWaitlistBusy(true);
    try {
      const entry = await audienceApi.leaveWaitlist(sessionId);
      setWaitlistState(entry.status);
      toast.info('درخواست لیست انتظار شما لغو شد.');
    } catch (err) {
      toast.error(extractErrorMessage(err));
    } finally {
      setWaitlistBusy(false);
    }
  };

  return (
    <CustomerLayout
      breadcrumbs={[
        { label: 'رویدادها', to: '/events' },
        ...(sessionData?.eventId
          ? [{ label: sessionData.eventTitle, to: `/events/${sessionData.eventId}` }]
          : []),
        { label: 'انتخاب صندلی' },
      ]}
    >
      {loading ? (
        <div className="panel">
          <LoadingState rows={6} />
        </div>
      ) : error ? (
        <ErrorState message={error} onRetry={loadSeats} />
      ) : !sessionData ? (
        <div className="panel">
          <EmptyState title="سانس یافت نشد" />
        </div>
      ) : (
        <div className="stack-lg">
          <PageHeader
            title={sessionData.eventTitle}
            subtitle={`${CATEGORY_LABEL_MAP[sessionData.eventCategory] || sessionData.eventCategory} · ${sessionData.venueName} · ${formatDate(sessionData.slotDate)} · ساعت ${sessionData.startTime} تا ${sessionData.endTime}`}
            actions={
              <button type="button" className="btn btn-secondary" onClick={loadSeats}>
                بروزرسانی وضعیت صندلی‌ها
              </button>
            }
          />

          {!sessionData.salesOpen && (
            <Banner tone="warning" title="فروش بلیت این سانس فعال نیست">
              امکان ایجاد سفارش جدید برای این سانس در حال حاضر وجود ندارد.
            </Banner>
          )}

          <div className="split-layout">
            <div className="panel">
              <div className="panel-header">
                <h2 className="panel-title">نقشه صندلی‌ها</h2>
                <span className="text-xs text-muted tabular">
                  آزاد: {formatNumber(counts.available)} · رزرو: {formatNumber(counts.reserved)} · فروخته‌شده: {formatNumber(counts.sold)}
                </span>
              </div>
              <div className="panel-body">
                {counts.total === 0 ? (
                  <EmptyState
                    title="صندلی برای این سانس ثبت نشده است"
                    description="چیدمان صندلی‌های این سالن هنوز همگام‌سازی نشده است."
                  />
                ) : (
                  <SeatGrid
                    seats={sessionData.seats}
                    selectedSeatIds={selectedSeatIds}
                    onToggleSeat={handleToggleSeat}
                    disabled={!sessionData.salesOpen || submitting}
                  />
                )}
              </div>
            </div>

            <div className="stack-md">
              <div className="panel">
                <div className="panel-header">
                  <h2 className="panel-title">خلاصه سفارش</h2>
                </div>
                <div className="panel-body stack-md">
                  <div className="row-between text-sm">
                    <span className="text-secondary">قیمت هر بلیت</span>
                    <span className="fw-600 tabular">{formatMoney(sessionData.ticketPrice)}</span>
                  </div>
                  <div className="row-between text-sm">
                    <span className="text-secondary">تعداد صندلی انتخاب‌شده</span>
                    <span className="fw-600 tabular">{formatNumber(selectedSeatIds.length)}</span>
                  </div>

                  {selectedSeats.length > 0 && (
                    <div className="stack-xs">
                      <span className="text-xs text-muted">صندلی‌های انتخابی:</span>
                      <div className="text-sm fw-500">
                        {selectedSeats
                          .map((s) => `ردیف ${s.rowLabel} صندلی ${formatNumber(s.seatNumber)}`)
                          .join('، ')}
                      </div>
                    </div>
                  )}

                  <hr className="divider" style={{ margin: '4px 0' }} />

                  <div className="row-between">
                    <span className="fw-600">مبلغ قابل پرداخت</span>
                    <span className="fw-700 text-accent tabular">
                      {formatMoney(totalAmount)}
                    </span>
                  </div>

                  <p className="text-xs text-muted">
                    پس از ثبت سفارش، صندلی‌ها به مدت ۱۰ دقیقه برای تکمیل پرداخت شبیه‌سازی‌شده رزرو می‌شوند.
                  </p>

                  <button
                    type="button"
                    className="btn btn-primary btn-lg btn-block"
                    disabled={!sessionData.salesOpen || selectedSeatIds.length === 0 || submitting}
                    onClick={handleCreateOrder}
                  >
                    {submitting
                      ? 'در حال ثبت رزرو...'
                      : isAuthenticated
                        ? 'ثبت سفارش و رزرو صندلی'
                        : 'ورود و ادامه خرید'}
                  </button>
                </div>
              </div>

              {(isTrulySoldOut || waitlistState !== null) && (
                <div className="panel">
                  <div className="panel-header">
                    <h2 className="panel-title">لیست انتظار سانس</h2>
                  </div>
                  <div className="panel-body stack-sm">
                    <p className="text-sm text-secondary">
                      تمام صندلی‌های این سانس فروخته شده‌اند. می‌توانید برای اطلاع از ظرفیت احتمالی در لیست انتظار ثبت‌نام کنید.
                      (ثبت‌نام در لیست انتظار تضمینی برای تخصیص بلیت نیست.)
                    </p>
                    {waitlistState === 'ACTIVE' ? (
                      <div className="stack-sm">
                        <Banner tone="success">درخواست شما در لیست انتظار فعال است.</Banner>
                        <button
                          type="button"
                          className="btn btn-danger-outline btn-block"
                          disabled={waitlistBusy}
                          onClick={handleLeaveWaitlist}
                        >
                          {waitlistBusy ? 'در حال لغو...' : 'انصراف از لیست انتظار'}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-secondary btn-block"
                        disabled={waitlistBusy}
                        onClick={handleJoinWaitlist}
                      >
                        {waitlistBusy ? 'در حال ثبت...' : 'عضویت در لیست انتظار'}
                      </button>
                    )}
                    {isAuthenticated && waitlistState === null && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={waitlistBusy}
                        onClick={handleLeaveWaitlist}
                      >
                        لغو عضویت قبلی (در صورت وجود)
                      </button>
                    )}
                  </div>
                </div>
              )}

              {!isTrulySoldOut && sessionData.salesOpen && isAuthenticated && (
                <div className="text-xs text-muted">
                  توجه: امکان عضویت در لیست انتظار فقط زمانی فعال است که تمامی صندلی‌ها فروخته شده باشند.
                </div>
              )}

              {sessionData.eventId && (
                <Link to={`/events/${sessionData.eventId}`} className="btn btn-ghost btn-sm">
                  بازگشت به سانس‌های رویداد
                </Link>
              )}
            </div>
          </div>
        </div>
      )}
    </CustomerLayout>
  );
}
