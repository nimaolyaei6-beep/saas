import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Banner,
  EmptyState,
  ErrorState,
  KeyValueGrid,
  LoadingState,
  PageHeader,
  StatusText,
} from '../../components/ui.jsx';
import { useToast } from '../../hooks/useToast.jsx';
import { CustomerLayout } from '../../layouts/CustomerLayout.jsx';
import { CATEGORY_LABEL_MAP } from '../../services/constants.js';
import { ticketingApi } from '../../services/ticketing.api.js';
import {
  extractErrorMessage,
  formatCountdown,
  formatDateTime,
  formatMoney,
  formatNumber,
} from '../../utils/format.js';

export function OrderDetailPage() {
  const { orderId } = useParams();
  const toast = useToast();

  const [order, setOrder] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [paying, setPaying] = useState(false);
  const [mockOutcome, setMockOutcome] = useState('SUCCESS');
  const [paymentMessage, setPaymentMessage] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const loadOrder = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await ticketingApi.getOrder(orderId);
      setOrder(res);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    loadOrder();
  }, [loadOrder]);

  useEffect(() => {
    if (order?.status !== 'PENDING_PAYMENT') return undefined;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [order?.status]);

  const isReservationExpired =
    order?.status === 'PENDING_PAYMENT' &&
    order?.expiresAt &&
    new Date(order.expiresAt).getTime() <= nowMs;

  const handlePay = async () => {
    setPaying(true);
    setPaymentMessage(null);
    try {
      await ticketingApi.payOrder(orderId, mockOutcome);
      toast.success('پرداخت با موفقیت انجام شد.');
      setPaymentMessage({
        tone: 'success',
        text: 'پرداخت با موفقیت ثبت شد و صندلی‌ها به نام شما نهایی شدند.',
      });
      await loadOrder();
    } catch (err) {
      const msg = extractErrorMessage(err);
      toast.error(msg);
      setPaymentMessage({ tone: 'danger', text: msg });
      await loadOrder();
    } finally {
      setPaying(false);
    }
  };

  return (
    <CustomerLayout
      breadcrumbs={[
        { label: 'سفارش‌های من', to: '/orders' },
        { label: 'جزئیات سفارش' },
      ]}
    >
      {loading ? (
        <div className="panel">
          <LoadingState rows={5} />
        </div>
      ) : error ? (
        <ErrorState message={error} onRetry={loadOrder} />
      ) : !order ? (
        <div className="panel">
          <EmptyState title="سفارش یافت نشد" />
        </div>
      ) : (
        <div className="stack-lg">
          <PageHeader
            title={order.eventTitle}
            subtitle={CATEGORY_LABEL_MAP[order.eventCategory] || order.eventCategory}
            actions={
              <Link to="/orders" className="btn btn-secondary">
                بازگشت به سفارش‌ها
              </Link>
            }
          />

          {paymentMessage && (
            <Banner tone={paymentMessage.tone}>{paymentMessage.text}</Banner>
          )}

          <div className="split-layout">
            <div className="stack-md">
              <div className="panel">
                <div className="panel-header">
                  <h2 className="panel-title">اطلاعات سفارش</h2>
                  <StatusText status={order.status} />
                </div>
                <div className="panel-body">
                  <KeyValueGrid
                    items={[
                      { label: 'شناسه سفارش', value: order.id, mono: true },
                      { label: 'وضعیت', value: <StatusText status={order.status} /> },
                      { label: 'مبلغ کل', value: formatMoney(order.totalAmount), tabular: true },
                      { label: 'تاریخ ثبت', value: formatDateTime(order.createdAt), tabular: true },
                      { label: 'انقضای رزرو', value: formatDateTime(order.expiresAt), tabular: true },
                      {
                        label: 'تعداد صندلی',
                        value: formatNumber(order.items?.length || 0),
                        tabular: true,
                      },
                    ]}
                  />
                </div>
              </div>

              <div className="panel">
                <div className="panel-header">
                  <h2 className="panel-title">صندلی‌های سفارش</h2>
                </div>
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>ردیف</th>
                        <th>شماره صندلی</th>
                        <th>مبلغ واحد</th>
                        <th>وضعیت صندلی</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(order.items || []).map((item) => (
                        <tr key={item.id}>
                          <td className="ltr" style={{ textAlign: 'start' }}>{item.rowLabel}</td>
                          <td className="numeric">{formatNumber(item.seatNumber)}</td>
                          <td className="numeric">{formatMoney(item.unitPrice)}</td>
                          <td>
                            <StatusText status={item.seatStatus} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {(order.payments || []).length > 0 && (
                <div className="panel">
                  <div className="panel-header">
                    <h2 className="panel-title">سوابق پرداخت</h2>
                  </div>
                  <div className="table-wrap">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>مبلغ</th>
                          <th>وضعیت</th>
                          <th>کد پیگیری</th>
                          <th>زمان ثبت</th>
                          <th>توضیحات</th>
                        </tr>
                      </thead>
                      <tbody>
                        {order.payments.map((p) => (
                          <tr key={p.id}>
                            <td className="numeric fw-600">{formatMoney(p.amount)}</td>
                            <td>
                              <StatusText status={p.status} />
                            </td>
                            <td className="mono">{p.transactionRef || '—'}</td>
                            <td className="tabular">{formatDateTime(p.paidAt || p.createdAt)}</td>
                            <td className="text-secondary">{p.failureReason || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>

            <div className="panel">
              <div className="panel-header">
                <h2 className="panel-title">پرداخت شبیه‌سازی‌شده</h2>
              </div>
              <div className="panel-body stack-md">
                {order.status === 'PENDING_PAYMENT' ? (
                  <>
                    <div className="row-between">
                      <span className="text-sm text-secondary">زمان باقی‌مانده رزرو</span>
                      <span className={`countdown ${isReservationExpired ? 'text-danger' : 'text-accent'}`}>
                        {formatCountdown(order.expiresAt, nowMs)}
                      </span>
                    </div>

                    {isReservationExpired && (
                      <Banner tone="warning">
                        مهلت رزرو به پایان رسیده است. ممکن است هنگام ارسال پرداخت سفارش منقضی شود.
                      </Banner>
                    )}

                    <div className="row-between text-sm">
                      <span className="text-secondary">مبلغ قابل پرداخت</span>
                      <span className="fw-700 tabular">{formatMoney(order.totalAmount)}</span>
                    </div>

                    <hr className="divider" style={{ margin: '4px 0' }} />

                    <div className="stack-xs">
                      <span className="text-xs fw-600 text-secondary">
                        نتیجه شبیه‌سازی (فقط محیط غیرتولید)
                      </span>
                      <label className="checkbox-row">
                        <input
                          type="radio"
                          name="mock-outcome"
                          value="SUCCESS"
                          checked={mockOutcome === 'SUCCESS'}
                          onChange={() => setMockOutcome('SUCCESS')}
                        />
                        <span>شبیه‌سازی پرداخت موفق</span>
                      </label>
                      <label className="checkbox-row">
                        <input
                          type="radio"
                          name="mock-outcome"
                          value="FAIL"
                          checked={mockOutcome === 'FAIL'}
                          onChange={() => setMockOutcome('FAIL')}
                        />
                        <span>شبیه‌سازی پرداخت ناموفق (آزادسازی صندلی‌ها)</span>
                      </label>
                    </div>

                    <button
                      type="button"
                      className="btn btn-primary btn-lg btn-block"
                      disabled={paying}
                      onClick={handlePay}
                    >
                      {paying ? 'در حال پردازش پرداخت...' : 'انجام پرداخت شبیه‌سازی‌شده'}
                    </button>

                    <p className="text-xs text-muted">
                      این سامانه از درگاه پرداخت واقعی استفاده نمی‌کند و پرداخت از طریق شبیه‌ساز بک‌اند انجام می‌شود.
                    </p>
                  </>
                ) : order.status === 'PAID' ? (
                  <Banner tone="success" title="پرداخت نهایی شده است">
                    خرید شما با موفقیت تکمیل شد. این سامانه از کد QR یا اسکن بلیت استفاده نمی‌کند و اطلاعات سفارش در همین صفحه قابل مشاهده است.
                  </Banner>
                ) : order.status === 'PAYMENT_FAILED' ? (
                  <div className="stack-sm">
                    <Banner tone="danger" title="پرداخت ناموفق">
                      صندلی‌های این سفارش آزاد شده‌اند. برای خرید مجدد یک سفارش جدید ثبت کنید.
                    </Banner>
                    <Link to={`/sessions/${order.sessionId}`} className="btn btn-secondary btn-block">
                      بازگشت به سانس
                    </Link>
                  </div>
                ) : (
                  <div className="stack-sm">
                    <Banner tone="warning" title="سفارش منقضی شده است">
                      مهلت پرداخت به پایان رسیده و صندلی‌ها آزاد شده‌اند.
                    </Banner>
                    <Link to={`/sessions/${order.sessionId}`} className="btn btn-secondary btn-block">
                      ایجاد سفارش جدید
                    </Link>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </CustomerLayout>
  );
}
