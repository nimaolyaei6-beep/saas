import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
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
import { OrganizerLayout } from '../../layouts/OrganizerLayout.jsx';
import { eventsApi } from '../../services/events.api.js';
import { extractErrorMessage, formatNumber } from '../../utils/format.js';

export function OrganizerVenuesPage() {
  const { tenantId } = useParams();
  const toast = useToast();

  const [tab, setTab] = useState('custom');
  const [customVenues, setCustomVenues] = useState([]);
  const [catalogVenues, setCatalogVenues] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Create/Edit modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingVenue, setEditingVenue] = useState(null);
  const [form, setForm] = useState({ name: '', city: '', address: '', description: '', isActive: true });
  const [saving, setSaving] = useState(false);

  // Seats modal
  const [seatVenue, setSeatVenue] = useState(null);

  // Delete confirm
  const [deletingVenue, setDeletingVenue] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const loadVenues = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [custom, catalog] = await Promise.all([
        eventsApi.listTenantVenues(tenantId),
        eventsApi.listVenueCatalog(),
      ]);
      setCustomVenues(Array.isArray(custom) ? custom : []);
      setCatalogVenues(Array.isArray(catalog) ? catalog : []);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  useEffect(() => {
    loadVenues();
  }, [loadVenues]);

  const openCreate = () => {
    setEditingVenue(null);
    setForm({ name: '', city: '', address: '', description: '', isActive: true });
    setModalOpen(true);
  };

  const openEdit = (venue) => {
    setEditingVenue(venue);
    setForm({
      name: venue.name || '',
      city: venue.city || '',
      address: venue.address || '',
      description: venue.description || '',
      isActive: Boolean(venue.isActive),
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
        description: form.description.trim() || (editingVenue ? null : undefined),
        ...(editingVenue ? { isActive: form.isActive } : {}),
      };
      if (editingVenue) {
        await eventsApi.updateTenantVenue(tenantId, editingVenue.id, payload);
        toast.success('سالن ویرایش شد.');
      } else {
        await eventsApi.createTenantVenue(tenantId, payload);
        toast.success('سالن اختصاصی ایجاد شد.');
      }
      setModalOpen(false);
      await loadVenues();
    } catch (err) {
      toast.error(extractErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleOpenSeats = async (venue) => {
    try {
      const fullVenue = await eventsApi.getTenantVenue(tenantId, venue.id);
      setSeatVenue(fullVenue);
    } catch (err) {
      toast.error(extractErrorMessage(err));
    }
  };

  const handleSaveSeats = async (seats) => {
    await eventsApi.replaceTenantVenueSeats(tenantId, seatVenue.id, seats);
    toast.success('چیدمان صندلی‌ها ذخیره شد.');
    await loadVenues();
  };

  const handleDelete = async () => {
    if (!deletingVenue) return;
    setDeleting(true);
    try {
      await eventsApi.deleteTenantVenue(tenantId, deletingVenue.id);
      toast.success('سالن حذف شد.');
      setDeletingVenue(null);
      await loadVenues();
    } catch (err) {
      toast.error(extractErrorMessage(err));
    } finally {
      setDeleting(false);
    }
  };

  const list = tab === 'custom' ? customVenues : catalogVenues;

  return (
    <OrganizerLayout breadcrumbs={[{ label: 'سالن‌ها' }]}>
      <PageHeader
        title="سالن‌ها و چیدمان صندلی"
        subtitle="مدیریت سالن‌های اختصاصی سازمان و مرور سالن‌های کاتالوگ پلتفرم."
        actions={
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            سالن اختصاصی جدید
          </button>
        }
      />

      <div className="filter-bar">
        <div className="tab-strip">
          <button
            type="button"
            className={`tab-btn ${tab === 'custom' ? 'active' : ''}`}
            onClick={() => setTab('custom')}
          >
            سالن‌های اختصاصی ({formatNumber(customVenues.length)})
          </button>
          <button
            type="button"
            className={`tab-btn ${tab === 'catalog' ? 'active' : ''}`}
            onClick={() => setTab('catalog')}
          >
            کاتالوگ پلتفرم ({formatNumber(catalogVenues.length)})
          </button>
        </div>
      </div>

      <div className="panel">
        {loading ? (
          <LoadingState rows={4} />
        ) : error ? (
          <div className="panel-body">
            <ErrorState message={error} onRetry={loadVenues} />
          </div>
        ) : list.length === 0 ? (
          <EmptyState
            title={tab === 'custom' ? 'سالن اختصاصی ثبت نشده است' : 'کاتالوگ سالن‌ها خالی است'}
            description={
              tab === 'custom'
                ? 'می‌توانید سالن اختصاصی خود را ایجاد کرده و چیدمان صندلی‌های آن را تنظیم کنید.'
                : 'مدیر پلتفرم هنوز سالن فعالی در کاتالوگ ثبت نکرده است.'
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
                  {tab === 'custom' && <th>عملیات</th>}
                </tr>
              </thead>
              <tbody>
                {list.map((v) => (
                  <tr key={v.id}>
                    <td className="fw-600">{v.name}</td>
                    <td>{v.city}</td>
                    <td className="text-secondary">{v.address}</td>
                    <td className="numeric">{formatNumber(v.capacity)}</td>
                    <td>
                      <BooleanStatus value={v.isActive} trueLabel="فعال" falseLabel="آرشیوشده" />
                    </td>
                    {tab === 'custom' && (
                      <td>
                        <div className="table-actions">
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => handleOpenSeats(v)}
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
                          <button
                            type="button"
                            className="btn btn-danger-outline btn-sm"
                            onClick={() => setDeletingVenue(v)}
                          >
                            حذف
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal
        open={modalOpen}
        title={editingVenue ? 'ویرایش سالن اختصاصی' : 'ایجاد سالن اختصاصی'}
        onClose={saving ? undefined : () => setModalOpen(false)}
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setModalOpen(false)}>
              انصراف
            </button>
            <button type="submit" form="venue-form" className="btn btn-primary" disabled={saving}>
              {saving ? 'در حال ذخیره...' : 'ذخیره'}
            </button>
          </>
        }
      >
        <form id="venue-form" className="form-grid" onSubmit={handleSave}>
          <Field label="نام سالن" htmlFor="v-name" required>
            <input
              id="v-name"
              type="text"
              className="input"
              maxLength={150}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              required
            />
          </Field>
          <Field label="شهر" htmlFor="v-city" required>
            <input
              id="v-city"
              type="text"
              className="input"
              maxLength={100}
              value={form.city}
              onChange={(e) => setForm({ ...form, city: e.target.value })}
              required
            />
          </Field>
          <Field label="آدرس" htmlFor="v-addr" required>
            <input
              id="v-addr"
              type="text"
              className="input"
              maxLength={500}
              value={form.address}
              onChange={(e) => setForm({ ...form, address: e.target.value })}
              required
            />
          </Field>
          <Field label="توضیحات (اختیاری)" htmlFor="v-desc">
            <textarea
              id="v-desc"
              className="textarea"
              maxLength={2000}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </Field>
          {editingVenue && (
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
        open={Boolean(deletingVenue)}
        title="حذف سالن اختصاصی"
        description="فقط سالن‌هایی که در هیچ سانسی استفاده نشده‌اند قابل حذف هستند."
        confirmLabel="حذف"
        danger
        loading={deleting}
        onConfirm={handleDelete}
        onClose={() => setDeletingVenue(null)}
      />
    </OrganizerLayout>
  );
}
