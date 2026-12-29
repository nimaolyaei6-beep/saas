import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Modal } from '../../components/Modal.jsx';
import {
  Banner,
  EmptyState,
  ErrorState,
  Field,
  LoadingState,
  PageHeader,
  Pagination,
  StatusText,
} from '../../components/ui.jsx';
import { useToast } from '../../hooks/useToast.jsx';
import { OrganizerLayout } from '../../layouts/OrganizerLayout.jsx';
import { audienceApi } from '../../services/audience.api.js';
import { CAMPAIGN_CHANNELS, CHANNEL_LABEL_MAP } from '../../services/constants.js';
import { extractErrorMessage, formatDateTime, formatNumber } from '../../utils/format.js';

export function OrganizerCampaignsPage() {
  const { tenantId } = useParams();
  const toast = useToast();

  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [segments, setSegments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Create modal
  const [modalOpen, setModalOpen] = useState(false);
  const [segmentId, setSegmentId] = useState('');
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [channel, setChannel] = useState('IN_APP');
  const [saving, setSaving] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [campRes, segRes] = await Promise.all([
        audienceApi.listCampaigns(tenantId, { page, limit: 20 }),
        audienceApi.listSegments(tenantId, { page: 1, limit: 100 }),
      ]);
      setData(campRes);
      const segList = segRes?.items || [];
      setSegments(segList);
      setSegmentId((prev) => prev || segList[0]?.id || '');
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [tenantId, page]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!segmentId || !title.trim() || !message.trim()) {
      toast.error('انتخاب بخش، عنوان و متن پیام الزامی است.');
      return;
    }
    setSaving(true);
    try {
      await audienceApi.createCampaign(tenantId, {
        segmentId,
        title: title.trim(),
        message: message.trim(),
        channel,
      });
      toast.success('کمپین ثبت شد و در صف ارسال غیرهم‌زمان قرار گرفت.');
      setModalOpen(false);
      setTitle('');
      setMessage('');
      await loadData();
    } catch (err) {
      toast.error(extractErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const items = data?.items || [];
  const meta = data?.meta;

  return (
    <OrganizerLayout breadcrumbs={[{ label: 'کمپین‌ها' }]}>
      <PageHeader
        title="کمپین‌های بازاریابی"
        subtitle="ارسال پیام هدفمند به بخش‌های مخاطبان و پیگیری وضعیت تحویل (کمپین‌ها پس از شروع قابل ویرایش یا حذف نیستند)."
        actions={
          <button type="button" className="btn btn-primary" onClick={() => setModalOpen(true)}>
            کمپین جدید
          </button>
        }
      />

      <div className="panel">
        {loading ? (
          <LoadingState rows={4} />
        ) : error ? (
          <div className="panel-body">
            <ErrorState message={error} onRetry={loadData} />
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            title="کمپینی ثبت نشده است"
            description="پس از تعریف بخش مخاطبان، می‌توانید کمپین درون‌برنامه‌ای یا پیامک شبیه‌سازی‌شده ارسال کنید."
            action={
              <button type="button" className="btn btn-primary" onClick={() => setModalOpen(true)}>
                ارسال اولین کمپین
              </button>
            }
          />
        ) : (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>عنوان کمپین</th>
                    <th>کانال</th>
                    <th>تعداد گیرنده</th>
                    <th>وضعیت</th>
                    <th>تاریخ شروع</th>
                    <th>جزئیات</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((c) => (
                    <tr key={c.id}>
                      <td className="fw-600">{c.title}</td>
                      <td>{CHANNEL_LABEL_MAP[c.channel] || c.channel}</td>
                      <td className="numeric">{formatNumber(c.recipientCount)}</td>
                      <td>
                        <StatusText status={c.status} />
                      </td>
                      <td className="tabular text-secondary">{formatDateTime(c.startedAt)}</td>
                      <td>
                        <Link
                          to={`/organizer/${tenantId}/campaigns/${c.id}`}
                          className="btn btn-secondary btn-sm"
                        >
                          گیرندگان و وضعیت
                        </Link>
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

      <Modal
        open={modalOpen}
        title="ارسال کمپین جدید"
        onClose={saving ? undefined : () => setModalOpen(false)}
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setModalOpen(false)}>
              انصراف
            </button>
            <button
              type="submit"
              form="campaign-form"
              className="btn btn-primary"
              disabled={saving || segments.length === 0}
            >
              {saving ? 'در حال ثبت...' : 'شروع ارسال'}
            </button>
          </>
        }
      >
        <form id="campaign-form" className="form-grid" onSubmit={handleCreate}>
          {segments.length === 0 && (
            <Banner tone="warning">
              ابتدا از منوی «بخش‌بندی مخاطبان» حداقل یک بخش ایجاد کنید.
            </Banner>
          )}
          <Field label="بخش مخاطبان هدف" htmlFor="camp-seg" required>
            <select
              id="camp-seg"
              className="select"
              value={segmentId}
              onChange={(e) => setSegmentId(e.target.value)}
              required
            >
              <option value="">انتخاب بخش</option>
              {segments.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="کانال ارسال" htmlFor="camp-channel" required>
            <select
              id="camp-channel"
              className="select"
              value={channel}
              onChange={(e) => setChannel(e.target.value)}
            >
              {CAMPAIGN_CHANNELS.map((ch) => (
                <option key={ch.value} value={ch.value}>
                  {ch.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="عنوان کمپین" htmlFor="camp-title" required>
            <input
              id="camp-title"
              type="text"
              className="input"
              maxLength={255}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
          </Field>
          <Field label="متن پیام" htmlFor="camp-msg" required>
            <textarea
              id="camp-msg"
              className="textarea"
              maxLength={4000}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              required
            />
          </Field>
          <p className="text-xs text-muted">
            اگر هیچ مشتری‌ای با قوانین بخش انتخاب‌شده مطابقت نداشته باشد، کمپین شروع نمی‌شود و سهمیه ماهانه شما مصرف نخواهد شد.
          </p>
        </form>
      </Modal>
    </OrganizerLayout>
  );
}
