import { useCallback, useEffect, useState } from 'react';
import { ConfirmDialog, Modal } from '../../components/Modal.jsx';
import { SeatLayoutEditorModal } from '../../components/SeatLayoutEditorModal.jsx';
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
import { extractErrorMessage, formatNumber } from '../../utils/format.js';

export function AdminVenuesPage() {
  const toast = useToast();
  const [venues, setVenues] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({ name: '', city: '', address: '', description: '', isActive: true });
  const [saving, setSaving] = useState(false);

  const [seatVenue, setSeatVenue] = useState(null);
  const [actionTarget, setActionTarget] = useState(null);
  const [busy, setBusy] = useState(false);

  const loadVenues = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await eventsApi.adminListCatalogVenues();
      setVenues(Array.isArray(res) ? res : []);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadVenues();
  }, [loadVenues]);

  const openCreate = () => {
    setEditing(null);
    setForm({ name: '', city: '', address: '', description: '', isActive: true });
    setModalOpen(true);
  };

  const openEdit = (v) => {
    setEditing(v);
    setForm({
      name: v.name || '',
      city: v.city || '',
      address: v.address || '',
      description: v.description || '',
      isActive: Boolean(v.isActive),
    });
    setModalOpen(true);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        name: form.name.trim(),
        city: form.city.trim(),
        address: form.address.trim(),
        description: form.description.trim() || (editing ? null : undefined),
        ...(editing ? { isActive: form.isActive } : {}),
      };
      if (editing) {
        await eventsApi.adminUpdateCatalogVenue(editing.id, payload);
        toast.success('سالن کاتالوگ بروزرسانی شد.');
      } else {
        await eventsApi.adminCreateCatalogVenue(payload);
        toast.success('سالن جدید به کاتالوگ اضافه شد.');
      }
      setModalOpen(false);
      await loadVenues();
    } catch (err) {
      toast.error(extractErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveSeats = async (seats) => {
    await eventsApi.adminReplaceCatalogVenueSeats(seatVenue.id, seats);
    toast.success('چیدمان صندلی‌های سالن کاتالوگ ذخیره شد.');
    await loadVenues();
  };

  const runAction = async () => {
    if (!actionTarget) return;
    setBusy(true);
    try {
      if (actionTarget.type === 'archive') {
        await eventsApi.adminArchiveCatalogVenue(actionTarget.venue.id);
        toast.success('سالن آرشیو شد.');
      } else {
        await eventsApi.adminDeleteCatalogVenue(actionTarget.venue.id);
        toast.success('سالن حذف شد.');
      }
      setActionTarget(null);
      await loadVenues();
    } catch (err) {
      toast.error(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AdminLayout breadcrumbs={[{ label: 'کاتالوگ سالن‌ها' }]}>
      <PageHeader
        title="مدیریت کاتالوگ سالن‌ها"
        subtitle="تعریف، چیدمان صندلی، آرشیو و حذف سالن‌های عمومی قابل استفاده توسط همه برگزارکنندگان."
        actions={
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            سالن جدید
          </button>
        }
      />

      <div className="panel">
        {loading ? (
          <LoadingState rows={4} />
        ) : error ? (
          <div className="panel-body">
            <ErrorState message={error} onRetry={loadVenues} />
          </div>
        ) : venues.length === 0 ? (
          <EmptyState
            title="سالنی در کاتالوگ ثبت نشده است"
            action={
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                ثبت اولین سالن
              </button>
            }
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>نام سالن</th>
                  <th>شهر</th>
                  <th>آدرس</th>
                  <th>ظرفیت</th>
                  <th>وضعیت</th>
                  <th>عملیات</th>
                </tr>
              </thead>
              <tbody>
                {venues.map((v) => (
                  <tr key={v.id}>
                    <td className="fw-600">{v.name}</td>
                    <td>{v.city}</td>
                    <td className="text-secondary">{v.address}</td>
                    <td className="numeric">{formatNumber(v.capacity)}</td>
                    <td>
                      <BooleanStatus value={v.isActive} trueLabel="فعال" falseLabel="آرشیوشده" />
                    </td>
                    <td>
                      <div className="table-actions">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => setSeatVenue(v)}
                        >
                          صندلی‌ها
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => openEdit(v)}
                        >
                          ویرایش
                        </button>
                        {v.isActive && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => setActionTarget({ type: 'archive', venue: v })}
                          >
                            آرشیو
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-danger-outline btn-sm"
                          onClick={() => setActionTarget({ type: 'delete', venue: v })}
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
        title={editing ? 'ویرایش سالن کاتالوگ' : 'ایجاد سالن کاتالوگ'}
        onClose={saving ? undefined : () => setModalOpen(false)}
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setModalOpen(false)}>
              انصراف
            </button>
            <button type="submit" form="admin-venue-form" className="btn btn-primary" disabled={saving}>
              {saving ? 'در حال ذخیره...' : 'ذخیره'}
            </button>
          </>
        }
      >
        <form id="admin-venue-form" className="form-grid" onSubmit={handleSave}>
          <Field label="نام سالن" htmlFor="av-name" required>
            <input
              id="av-name"
              type="text"
              className="input"
              maxLength={150}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              required
            />
          </Field>
          <Field label="شهر" htmlFor="av-city" required>
            <input
              id="av-city"
              type="text"
              className="input"
              maxLength={100}
              value={form.city}
              onChange={(e) => setForm({ ...form, city: e.target.value })}
              required
            />
          </Field>
          <Field label="آدرس" htmlFor="av-addr" required>
            <input
              id="av-addr"
              type="text"
              className="input"
              maxLength={500}
              value={form.address}
              onChange={(e) => setForm({ ...form, address: e.target.value })}
              required
            />
          </Field>
          <Field label="توضیحات (اختیاری)" htmlFor="av-desc">
            <textarea
              id="av-desc"
              className="textarea"
              maxLength={2000}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </Field>
          {editing && (
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={form.isActive}
                onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
              />
              <span>سالن فعال باشد</span>
            </label>
          )}
        </form>
      </Modal>

      <SeatLayoutEditorModal
        open={Boolean(seatVenue)}
        venue={seatVenue}
        onClose={() => setSeatVenue(null)}
        onSave={handleSaveSeats}
      />

      <ConfirmDialog
        open={Boolean(actionTarget)}
        title={actionTarget?.type === 'archive' ? 'آرشیو سالن کاتالوگ' : 'حذف سالن کاتالوگ'}
        description={
          actionTarget?.type === 'archive'
            ? 'پس از آرشیو، این سالن برای سانس‌های جدید قابل انتخاب نخواهد بود.'
            : 'فقط سالن‌های بدون هیچ سانس مرتبط قابل حذف هستند.'
        }
        confirmLabel={actionTarget?.type === 'archive' ? 'آرشیو' : 'حذف'}
        danger={actionTarget?.type === 'delete'}
        loading={busy}
        onConfirm={runAction}
        onClose={() => setActionTarget(null)}
      />
    </AdminLayout>
  );
}
