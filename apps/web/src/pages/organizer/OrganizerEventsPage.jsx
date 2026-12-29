import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ConfirmDialog, Modal } from '../../components/Modal.jsx';
import {
  EmptyState,
  ErrorState,
  Field,
  LoadingState,
  PageHeader,
  StatusText,
} from '../../components/ui.jsx';
import { useToast } from '../../hooks/useToast.jsx';
import { OrganizerLayout } from '../../layouts/OrganizerLayout.jsx';
import { CATEGORY_LABEL_MAP, EVENT_CATEGORIES } from '../../services/constants.js';
import { eventsApi } from '../../services/events.api.js';
import { extractErrorMessage, formatDate, formatNumber } from '../../utils/format.js';

export function OrganizerEventsPage() {
  const { tenantId } = useParams();
  const toast = useToast();

  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Create/Edit modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState(null);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('CONCERT');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);

  // Confirm delete / lifecycle actions
  const [actionTarget, setActionTarget] = useState(null);
  const [actionBusy, setActionBusy] = useState(false);

  const loadEvents = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await eventsApi.listEvents(tenantId);
      setEvents(Array.isArray(res) ? res : []);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  useEffect(() => {
    loadEvents();
  }, [loadEvents]);

  const openCreate = () => {
    setEditingEvent(null);
    setTitle('');
    setCategory('CONCERT');
    setDescription('');
    setModalOpen(true);
  };

  const openEdit = (event) => {
    setEditingEvent(event);
    setTitle(event.title || '');
    setCategory(event.category || 'CONCERT');
    setDescription(event.description || '');
    setModalOpen(true);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!title.trim()) {
      toast.error('عنوان رویداد الزامی است.');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        title: title.trim(),
        category,
        description: description.trim() || (editingEvent ? null : undefined),
      };
      if (editingEvent) {
        await eventsApi.updateEvent(tenantId, editingEvent.id, payload);
        toast.success('رویداد ویرایش شد.');
      } else {
        await eventsApi.createEvent(tenantId, payload);
        toast.success('رویداد جدید به‌صورت پیش‌نویس ایجاد شد.');
      }
      setModalOpen(false);
      await loadEvents();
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
      const { type, event } = actionTarget;
      if (type === 'delete') {
        await eventsApi.deleteEvent(tenantId, event.id);
        toast.success('رویداد پیش‌نویس حذف شد.');
      } else if (type === 'publish') {
        await eventsApi.publishEvent(tenantId, event.id);
        toast.success('رویداد منتشر شد و موجودی صندلی‌ها همگام‌سازی گردید.');
      } else if (type === 'cancel') {
        await eventsApi.cancelEvent(tenantId, event.id);
        toast.success('رویداد لغو شد.');
      } else if (type === 'complete') {
        await eventsApi.completeEvent(tenantId, event.id);
        toast.success('وضعیت رویداد به برگزارشده تغییر یافت.');
      }
      setActionTarget(null);
      await loadEvents();
    } catch (err) {
      toast.error(extractErrorMessage(err));
    } finally {
      setActionBusy(false);
    }
  };

  const dialogCopy = {
    delete: {
      title: 'حذف رویداد پیش‌نویس',
      desc: 'این عمل قابل بازگشت نیست. فقط رویدادهای پیش‌نویس بدون سانس قابل حذف هستند.',
      label: 'حذف رویداد',
      danger: true,
    },
    publish: {
      title: 'انتشار رویداد',
      desc: 'با انتشار رویداد، سانس‌ها در سامانه فروش بلیت همگام‌سازی شده و در فهرست عمومی نمایش داده می‌شوند.',
      label: 'انتشار',
      danger: false,
    },
    cancel: {
      title: 'لغو رویداد',
      desc: 'با لغو رویداد، فروش تمام سانس‌ها بسته خواهد شد.',
      label: 'لغو رویداد',
      danger: true,
    },
    complete: {
      title: 'پایان رویداد',
      desc: 'وضعیت این رویداد به «برگزارشده» تغییر می‌کند و فروش بلیت متوقف می‌شود.',
      label: 'تأیید پایان',
      danger: false,
    },
  };

  const currentCopy = actionTarget ? dialogCopy[actionTarget.type] : null;

  return (
    <OrganizerLayout breadcrumbs={[{ label: 'رویدادها' }]}>
      <PageHeader
        title="رویدادها"
        subtitle="ایجاد، ویرایش (در وضعیت پیش‌نویس)، مدیریت سانس‌ها و انتشار رویدادهای سازمان."
        actions={
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            رویداد جدید
          </button>
        }
      />

      <div className="panel">
        {loading ? (
          <LoadingState rows={5} />
        ) : error ? (
          <div className="panel-body">
            <ErrorState message={error} onRetry={loadEvents} />
          </div>
        ) : events.length === 0 ? (
          <EmptyState
            title="هنوز رویدادی ایجاد نکرده‌اید"
            description="اولین رویداد سازمان را بسازید و پس از افزودن سانس‌ها آن را منتشر کنید."
            action={
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                ایجاد اولین رویداد
              </button>
            }
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>عنوان رویداد</th>
                  <th>دسته‌بندی</th>
                  <th>وضعیت</th>
                  <th>سانس‌ها</th>
                  <th>بازه تاریخ</th>
                  <th>عملیات</th>
                </tr>
              </thead>
              <tbody>
                {events.map((event) => (
                  <tr key={event.id}>
                    <td>
                      <Link
                        to={`/organizer/${tenantId}/events/${event.id}`}
                        className="fw-600 text-accent"
                      >
                        {event.title}
                      </Link>
                      {event.pendingOperation && (
                        <div className="text-xs text-warning">
                          عملیات در حال پردازش: {event.pendingOperation}
                        </div>
                      )}
                    </td>
                    <td>{CATEGORY_LABEL_MAP[event.category] || event.category}</td>
                    <td>
                      <StatusText status={event.status} />
                    </td>
                    <td className="numeric">{formatNumber(event.sessionCount)}</td>
                    <td className="tabular text-secondary">
                      {event.startsAtDate ? formatDate(event.startsAtDate) : '—'}
                    </td>
                    <td>
                      <div className="table-actions">
                        <Link
                          to={`/organizer/${tenantId}/events/${event.id}`}
                          className="btn btn-secondary btn-sm"
                        >
                          سانس‌ها
                        </Link>
                        {event.status === 'DRAFT' && (
                          <>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() => openEdit(event)}
                            >
                              ویرایش
                            </button>
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              onClick={() => setActionTarget({ type: 'publish', event })}
                            >
                              انتشار
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger-outline btn-sm"
                              onClick={() => setActionTarget({ type: 'delete', event })}
                            >
                              حذف
                            </button>
                          </>
                        )}
                        {event.status === 'PUBLISHED' && (
                          <>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => setActionTarget({ type: 'complete', event })}
                            >
                              پایان
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger-outline btn-sm"
                              onClick={() => setActionTarget({ type: 'cancel', event })}
                            >
                              لغو
                            </button>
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

      <Modal
        open={modalOpen}
        title={editingEvent ? 'ویرایش رویداد پیش‌نویس' : 'ایجاد رویداد جدید'}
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
              form="event-form"
              className="btn btn-primary"
              disabled={saving}
            >
              {saving ? 'در حال ذخیره...' : 'ذخیره'}
            </button>
          </>
        }
      >
        <form id="event-form" className="form-grid" onSubmit={handleSave}>
          <Field label="عنوان رویداد" htmlFor="ev-title" required>
            <input
              id="ev-title"
              type="text"
              className="input"
              maxLength={200}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
          </Field>
          <Field label="دسته‌بندی" htmlFor="ev-cat" required>
            <select
              id="ev-cat"
              className="select"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              {EVENT_CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="توضیحات (اختیاری)" htmlFor="ev-desc">
            <textarea
              id="ev-desc"
              className="textarea"
              maxLength={4000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(actionTarget)}
        title={currentCopy?.title || ''}
        description={currentCopy?.desc || ''}
        confirmLabel={currentCopy?.label || 'تأیید'}
        danger={Boolean(currentCopy?.danger)}
        loading={actionBusy}
        onConfirm={runAction}
        onClose={() => setActionTarget(null)}
      />
    </OrganizerLayout>
  );
}
