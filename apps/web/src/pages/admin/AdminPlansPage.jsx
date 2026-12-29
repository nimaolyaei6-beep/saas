import { useCallback, useEffect, useState } from 'react';
import { Modal } from '../../components/Modal.jsx';
import {
  EmptyState,
  ErrorState,
  Field,
  LoadingState,
  PageHeader,
  Pagination,
  StatusText,
} from '../../components/ui.jsx';
import { useToast } from '../../hooks/useToast.jsx';
import { AdminLayout } from '../../layouts/AdminLayout.jsx';
import { identityApi } from '../../services/identity.api.js';
import { extractErrorMessage, formatMoney, formatNumber } from '../../utils/format.js';

export function AdminPlansPage() {
  const toast = useToast();
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({
    name: '',
    price: '490000',
    maxActiveEvents: '5',
    maxCampaignsPerMonth: '10',
    status: 'ACTIVE',
  });
  const [saving, setSaving] = useState(false);

  const loadPlans = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await identityApi.adminListPlans({ page, limit: 20 });
      setData(res);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [page]);

  useEffect(() => {
    loadPlans();
  }, [loadPlans]);

  const openCreate = () => {
    setEditing(null);
    setForm({
      name: '',
      price: '490000',
      maxActiveEvents: '5',
      maxCampaignsPerMonth: '10',
      status: 'ACTIVE',
    });
    setModalOpen(true);
  };

  const openEdit = (plan) => {
    setEditing(plan);
    setForm({
      name: plan.name,
      price: String(plan.price).replace(/\.00$/, ''),
      maxActiveEvents: String(plan.maxActiveEvents),
      maxCampaignsPerMonth: String(plan.maxCampaignsPerMonth),
      status: plan.status,
    });
    setModalOpen(true);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        name: form.name.trim(),
        price: Number(form.price),
        maxActiveEvents: Number(form.maxActiveEvents),
        maxCampaignsPerMonth: Number(form.maxCampaignsPerMonth),
        status: form.status,
      };
      if (editing) {
        await identityApi.adminUpdatePlan(editing.id, payload);
        toast.success('پلن اشتراک بروزرسانی شد.');
      } else {
        await identityApi.adminCreatePlan(payload);
        toast.success('پلن جدید ایجاد شد.');
      }
      setModalOpen(false);
      await loadPlans();
    } catch (err) {
      toast.error(extractErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const items = data?.items || [];
  const meta = data?.meta;

  return (
    <AdminLayout breadcrumbs={[{ label: 'پلن‌های اشتراک' }]}>
      <PageHeader
        title="مدیریت پلن‌های اشتراک"
        subtitle="تعریف، ویرایش و غیرفعال‌سازی پلن‌های اشتراک سازمان‌ها."
        actions={
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            پلن جدید
          </button>
        }
      />

      <div className="panel">
        {loading ? (
          <LoadingState rows={4} />
        ) : error ? (
          <div className="panel-body">
            <ErrorState message={error} onRetry={loadPlans} />
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            title="پلنی ثبت نشده است"
            action={
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                ایجاد اولین پلن
              </button>
            }
          />
        ) : (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>نام پلن</th>
                    <th>قیمت</th>
                    <th>سقف رویداد فعال</th>
                    <th>سقف کمپین ماهانه</th>
                    <th>وضعیت</th>
                    <th>عملیات</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((plan) => (
                    <tr key={plan.id}>
                      <td className="fw-600">{plan.name}</td>
                      <td className="numeric">{formatMoney(plan.price)}</td>
                      <td className="numeric">{formatNumber(plan.maxActiveEvents)}</td>
                      <td className="numeric">{formatNumber(plan.maxCampaignsPerMonth)}</td>
                      <td>
                        <StatusText status={plan.status} />
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => openEdit(plan)}
                        >
                          ویرایش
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

      <Modal
        open={modalOpen}
        title={editing ? 'ویرایش پلن اشتراک' : 'ایجاد پلن اشتراک'}
        onClose={saving ? undefined : () => setModalOpen(false)}
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setModalOpen(false)}>
              انصراف
            </button>
            <button type="submit" form="admin-plan-form" className="btn btn-primary" disabled={saving}>
              {saving ? 'در حال ذخیره...' : 'ذخیره'}
            </button>
          </>
        }
      >
        <form id="admin-plan-form" className="form-grid" onSubmit={handleSave}>
          <Field label="نام پلن" htmlFor="p-name" required>
            <input
              id="p-name"
              type="text"
              className="input"
              maxLength={100}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              required
            />
          </Field>
          <Field label="قیمت (تومان)" htmlFor="p-price" required>
            <input
              id="p-price"
              type="number"
              min={0}
              step="0.01"
              dir="ltr"
              className="input tabular"
              value={form.price}
              onChange={(e) => setForm({ ...form, price: e.target.value })}
              required
            />
          </Field>
          <div className="form-row-2">
            <Field label="حداکثر رویداد فعال" htmlFor="p-events" required>
              <input
                id="p-events"
                type="number"
                min={0}
                dir="ltr"
                className="input tabular"
                value={form.maxActiveEvents}
                onChange={(e) => setForm({ ...form, maxActiveEvents: e.target.value })}
                required
              />
            </Field>
            <Field label="حداکثر کمپین در ماه" htmlFor="p-camps" required>
              <input
                id="p-camps"
                type="number"
                min={0}
                dir="ltr"
                className="input tabular"
                value={form.maxCampaignsPerMonth}
                onChange={(e) => setForm({ ...form, maxCampaignsPerMonth: e.target.value })}
                required
              />
            </Field>
          </div>
          <Field label="وضعیت" htmlFor="p-status">
            <select
              id="p-status"
              className="select"
              value={form.status}
              onChange={(e) => setForm({ ...form, status: e.target.value })}
            >
              <option value="ACTIVE">فعال</option>
              <option value="INACTIVE">غیرفعال</option>
            </select>
          </Field>
        </form>
      </Modal>
    </AdminLayout>
  );
}
