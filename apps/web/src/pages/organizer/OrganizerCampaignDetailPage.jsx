import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Modal } from '../../components/Modal.jsx';
import {
  EmptyState,
  ErrorState,
  KeyValueGrid,
  LoadingState,
  PageHeader,
  Pagination,
  StatusText,
} from '../../components/ui.jsx';
import { OrganizerLayout } from '../../layouts/OrganizerLayout.jsx';
import { audienceApi } from '../../services/audience.api.js';
import { CHANNEL_LABEL_MAP } from '../../services/constants.js';
import { notificationApi } from '../../services/notification.api.js';
import { extractErrorMessage, formatDateTime, formatNumber } from '../../utils/format.js';

export function OrganizerCampaignDetailPage() {
  const { tenantId, campaignId } = useParams();
  const [campaign, setCampaign] = useState(null);
  const [recipientsData, setRecipientsData] = useState(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Delivery attempts modal (Notification Service)
  const [attemptsModal, setAttemptsModal] = useState({
    open: false,
    loading: false,
    data: null,
    error: '',
  });

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [camp, rec] = await Promise.all([
        audienceApi.getCampaign(tenantId, campaignId),
        audienceApi.listCampaignRecipients(tenantId, campaignId, { page, limit: 20 }),
      ]);
      setCampaign(camp);
      setRecipientsData(rec);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [tenantId, campaignId, page]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const openDeliveryAttempts = async (recipientUserId) => {
    setAttemptsModal({ open: true, loading: true, data: null, error: '' });
    try {
      const res = await notificationApi.getDeliveryAttempts(
        tenantId,
        campaignId,
        recipientUserId,
      );
      setAttemptsModal({ open: true, loading: false, data: res, error: '' });
    } catch (err) {
      setAttemptsModal({
        open: true,
        loading: false,
        data: null,
        error: extractErrorMessage(err),
      });
    }
  };

  const recipients = recipientsData?.items || [];
  const meta = recipientsData?.meta;

  return (
    <OrganizerLayout
      breadcrumbs={[
        { label: 'کمپین‌ها', to: `/organizer/${tenantId}/campaigns` },
        { label: campaign?.title || 'جزئیات کمپین' },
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
            title={campaign?.title}
            subtitle={CHANNEL_LABEL_MAP[campaign?.channel] || campaign?.channel}
            actions={
              <Link to={`/organizer/${tenantId}/campaigns`} className="btn btn-secondary">
                بازگشت به کمپین‌ها
              </Link>
            }
          />

          <div className="panel">
            <div className="panel-body stack-md">
              <KeyValueGrid
                items={[
                  { label: 'وضعیت کمپین', value: <StatusText status={campaign?.status} /> },
                  {
                    label: 'کانال',
                    value: CHANNEL_LABEL_MAP[campaign?.channel] || campaign?.channel,
                  },
                  {
                    label: 'زمان شروع',
                    value: formatDateTime(campaign?.startedAt),
                    tabular: true,
                  },
                  {
                    label: 'زمان تکمیل',
                    value: campaign?.completedAt ? formatDateTime(campaign.completedAt) : '—',
                    tabular: true,
                  },
                ]}
              />
              <hr className="divider" style={{ margin: '4px 0' }} />
              <div className="stack-xs">
                <span className="text-xs text-muted">متن پیام ارسال‌شده</span>
                <p className="text-sm text-secondary" style={{ whiteSpace: 'pre-line' }}>
                  {campaign?.message}
                </p>
              </div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <h2 className="panel-title">گیرندگان و وضعیت تحویل</h2>
            </div>
            {recipients.length === 0 ? (
              <EmptyState title="گیرنده‌ای ثبت نشده است" />
            ) : (
              <>
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>شناسه گیرنده (userId)</th>
                        <th>وضعیت تحویل</th>
                        <th>تلاش‌های انتشار</th>
                        <th>زمان دریافت نتیجه</th>
                        <th>تاریخچه اعلان</th>
                      </tr>
                    </thead>
                    <tbody>
                      {recipients.map((r) => (
                        <tr key={r.userId}>
                          <td className="mono">{r.userId}</td>
                          <td>
                            <StatusText status={r.status} />
                          </td>
                          <td className="numeric">{formatNumber(r.requestPublishAttempts)}</td>
                          <td className="tabular text-secondary">
                            {r.resultReceivedAt ? formatDateTime(r.resultReceivedAt) : '—'}
                          </td>
                          <td>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => openDeliveryAttempts(r.userId)}
                            >
                              تلاش‌های تحویل
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {meta && (
                  <Pagination
                    page={meta.page}
                    totalPages={meta.totalPages}
                    total={meta.total}
                    limit={meta.limit}
                    onPageChange={setPage}
                  />
                )}
              </>
            )}
          </div>
        </div>
      )}

      <Modal
        open={attemptsModal.open}
        title="تاریخچه تلاش‌های تحویل اعلان"
        size="lg"
        onClose={() => setAttemptsModal({ open: false, loading: false, data: null, error: '' })}
      >
        {attemptsModal.loading ? (
          <LoadingState rows={3} />
        ) : attemptsModal.error ? (
          <ErrorState message={attemptsModal.error} />
        ) : attemptsModal.data ? (
          <div className="stack-md">
            <KeyValueGrid
              items={[
                { label: 'شناسه اعلان', value: attemptsModal.data.notificationId, mono: true },
                { label: 'وضعیت نهایی', value: <StatusText status={attemptsModal.data.status} /> },
                {
                  label: 'کانال',
                  value: CHANNEL_LABEL_MAP[attemptsModal.data.channel] || attemptsModal.data.channel,
                },
                {
                  label: 'زمان ایجاد',
                  value: formatDateTime(attemptsModal.data.createdAt),
                  tabular: true,
                },
              ]}
            />
            {(attemptsModal.data.attempts || []).length === 0 ? (
              <EmptyState title="تلاشی ثبت نشده است" />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>وضعیت</th>
                      <th>زمان تلاش</th>
                      <th>نتیجه</th>
                    </tr>
                  </thead>
                  <tbody>
                    {attemptsModal.data.attempts.map((a) => (
                      <tr key={a.id}>
                        <td>
                          <StatusText status={a.status} />
                        </td>
                        <td className="tabular">{formatDateTime(a.attemptedAt)}</td>
                        <td className="text-secondary">{a.resultMessage}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : null}
      </Modal>
    </OrganizerLayout>
  );
}
