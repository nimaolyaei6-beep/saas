import { useCallback, useEffect, useState } from 'react';
import { ConfirmDialog, Modal } from '../../components/Modal.jsx';
import {
  BooleanStatus,
  EmptyState,
  ErrorState,
  Field,
  LoadingState,
  PageHeader,
} from '../../components/ui.jsx';
import { useToast } from '../../hooks/useToast.jsx';
import { AdminLayout } from '../../layouts/AdminLayout.jsx';
import { eventsApi } from '../../services/events.api.js';
import { extractErrorMessage } from '../../utils/format.js';

export function AdminTimeSlotsPage() {
  const toast = useToast();
  const [slots, setSlots] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({ startsAt: '14:00', endsAt: '16:00', isActive: true });
  const [saving, setSaving] = useState(false);

  const [actionTarget, setActionTarget] = useState(null);
  const [busy, setBusy] = useState(false);

  const loadSlots = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await eventsApi.adminListTimeSlots();
      setSlots(Array.isArray(res) ? res : []);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSlots();
  }, [loadSlots]);

  const openCreate = () => {
    setEditing(null);
    setForm({ startsAt: '14:00', endsAt: '16:00', isActive: true });
    setModalOpen(true);
  };

  const openEdit = (slot) => {
    setEditing(slot);
    setForm({ startsAt: slot.startsAt, endsAt: slot.endsAt, isActive: Boolean(slot.isActive) });
    setModalOpen(true);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        startsAt: form.startsAt,
        endsAt: form.endsAt,
        isActive: form.isActive,
      };
      if (editing) {
        await eventsApi.adminUpdateTimeSlot(editing.id, payload);
        toast.success('بازه زمانی بروزرسانی شد.');
      } else {
        await eventsApi.adminCreateTimeSlot(payload);
        toast.success('بازه زمانی جدید ایجاد شد.');
      }
      setModalOpen(false);
      await loadSlots();
    } catch (err) {
      toast.error(extractErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const runAction = async () => {
    if (!actionTarget) return;
    setBusy(true);
    try {
      if (actionTarget.type === 'deactivate') {
        await eventsApi.adminDeactivateTimeSlot(actionTarget.slot.id);
        toast.success('بازه زمانی غیرفعال شد.');
      } else {
        await eventsApi.adminDeleteTimeSlot(actionTarget.slot.id);
        toast.success('بازه زمانی حذف شد.');
      }
      setActionTarget(null);
      await loadSlots();
    } catch (err) {
      toast.error(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AdminLayout breadcrumbs={[{ label: 'بازه‌های زمانی' }]}>
      <PageHeader
        title="مدیریت بازه‌های زمانی"
        subtitle="تعریف، ویرایش، غیرفعال‌سازی و حذف بازه‌های زمانی بدون هم‌پوشانی برای سانس‌های کل پلتفرم."
        actions={
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            بازه جدید
          </button>
        }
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
            title="بازه زمانی ثبت نشده است"
            action={
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                ایجاد اولین بازه
              </button>
            }
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>شروع</th>
                  <th>پایان</th>
                  <th>وضعیت</th>
                  <th>عملیات</th>
                </tr>
              </thead>
              <tbody>
                {slots.map((slot) => (
                  <tr key={slot.id}>
                    <td className="tabular ltr fw-600" style={{ textAlign: 'start' }}>
                      {slot.startsAt}
                    </td>
                    <td className="tabular ltr fw-600" style={{ textAlign: 'start' }}>
                      {slot.endsAt}
                    </td>
                    <td>
                      <BooleanStatus value={slot.isActive} />
                    </td>
                    <td>
                      <div className="table-actions">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => openEdit(slot)}
                        >
                          ویرایش
                        </button>
                        {slot.isActive && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => setActionTarget({ type: 'deactivate', slot })}
                          >
                            غیرفعال‌سازی
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-danger-outline btn-sm"
                          onClick={() => setActionTarget({ type: 'delete', slot })}
                        >
                          حذف
                        </button>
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
        title={editing ? 'ویرایش بازه زمانی' : 'ایجاد بازه زمانی جدید'}
        onClose={saving ? undefined : () => setModalOpen(false)}
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setModalOpen(false)}>
              انصراف
            </button>
            <button type="submit" form="admin-slot-form" className="btn btn-primary" disabled={saving}>
              {saving ? 'در حال ذخیره...' : 'ذخیره'}
            </button>
          </>
        }
      >
        <form id="admin-slot-form" className="form-grid" onSubmit={handleSave}>
          <div className="form-row-2">
            <Field label="ساعت شروع (HH:mm)" htmlFor="ts-start" required>
              <input
                id="ts-start"
                type="time"
                dir="ltr"
                className="input tabular"
                value={form.startsAt}
                onChange={(e) => setForm({ ...form, startsAt: e.target.value })}
                required
              />
            </Field>
            <Field label="ساعت پایان (HH:mm)" htmlFor="ts-end" required>
              <input
                id="ts-end"
                type="time"
                dir="ltr"
                className="input tabular"
                value={form.endsAt}
                onChange={(e) => setForm({ ...form, endsAt: e.target.value })}
                required
              />
            </Field>
          </div>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={form.isActive}
              onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
            />
            <span>بازه فعال باشد</span>
          </label>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(actionTarget)}
        title={actionTarget?.type === 'deactivate' ? 'غیرفعال‌سازی بازه زمانی' : 'حذف بازه زمانی'}
        description={
          actionTarget?.type === 'deactivate'
            ? 'این بازه دیگر برای سانس‌های جدید قابل انتخاب نخواهد بود.'
            : 'فقط بازه‌های زمانی بدون سانس مرتبط قابل حذف هستند.'
        }
        confirmLabel={actionTarget?.type === 'deactivate' ? 'غیرفعال‌سازی' : 'حذف'}
        danger={actionTarget?.type === 'delete'}
        loading={busy}
        onConfirm={runAction}
        onClose={() => setActionTarget(null)}
      />
    </AdminLayout>
  );
}
