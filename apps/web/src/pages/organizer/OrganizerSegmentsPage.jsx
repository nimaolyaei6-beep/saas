import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ConfirmDialog, Modal } from '../../components/Modal.jsx';
import {
  EmptyState,
  ErrorState,
  Field,
  LoadingState,
  PageHeader,
  Pagination,
} from '../../components/ui.jsx';
import { useToast } from '../../hooks/useToast.jsx';
import { OrganizerLayout } from '../../layouts/OrganizerLayout.jsx';
import { audienceApi } from '../../services/audience.api.js';
import { CATEGORY_LABEL_MAP, EVENT_CATEGORIES } from '../../services/constants.js';
import { extractErrorMessage, formatMoney, formatNumber } from '../../utils/format.js';

function summarizeRules(rules) {
  if (!rules || typeof rules !== 'object') return 'همه مشتریان سازمان';
  const parts = [];
  if (Array.isArray(rules.eventCategories) && rules.eventCategories.length > 0) {
    parts.push(
      `دسته‌ها: ${rules.eventCategories.map((c) => CATEGORY_LABEL_MAP[c] || c).join('، ')}`,
    );
  }
  if (rules.minPurchaseCount !== undefined && rules.minPurchaseCount !== null) {
    parts.push(`حداقل ${formatNumber(rules.minPurchaseCount)} خرید`);
  }
  if (rules.minTotalSpent !== undefined && rules.minTotalSpent !== null && rules.minTotalSpent !== '') {
    parts.push(`حداقل خرید ${formatMoney(rules.minTotalSpent)}`);
  }
  return parts.length > 0 ? parts.join(' · ') : 'همه مشتریان سازمان';
}

export function OrganizerSegmentsPage() {
  const { tenantId } = useParams();
  const toast = useToast();

  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [selectedCategories, setSelectedCategories] = useState([]);
  const [minPurchaseCount, setMinPurchaseCount] = useState('');
  const [minTotalSpent, setMinTotalSpent] = useState('');
  const [saving, setSaving] = useState(false);

  // Delete confirm
  const [deletingSegment, setDeletingSegment] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const loadSegments = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await audienceApi.listSegments(tenantId, { page, limit: 20 });
      setData(res);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [tenantId, page]);

  useEffect(() => {
    loadSegments();
  }, [loadSegments]);

  const openCreate = () => {
    setEditing(null);
    setName('');
    setDescription('');
    setSelectedCategories([]);
    setMinPurchaseCount('');
    setMinTotalSpent('');
    setModalOpen(true);
  };

  const openEdit = (seg) => {
    setEditing(seg);
    setName(seg.name || '');
    setDescription(seg.description || '');
    setSelectedCategories(Array.isArray(seg.rules?.eventCategories) ? seg.rules.eventCategories : []);
    setMinPurchaseCount(
      seg.rules?.minPurchaseCount !== undefined ? String(seg.rules.minPurchaseCount) : '',
    );
    setMinTotalSpent(
      seg.rules?.minTotalSpent !== undefined ? String(seg.rules.minTotalSpent) : '',
    );
    setModalOpen(true);
  };

  const toggleCategory = (cat) => {
    setSelectedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat],
    );
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!name.trim()) {
      toast.error('نام بخش (Segment) الزامی است.');
      return;
    }

    const rules = {};
    if (selectedCategories.length > 0) {
      rules.eventCategories = selectedCategories;
    }
    if (minPurchaseCount.trim() !== '') {
      const parsedCount = Number(minPurchaseCount);
      if (!Number.isInteger(parsedCount) || parsedCount < 0) {
        toast.error('حداقل تعداد خرید باید عدد صحیح غیرمنفی باشد.');
        return;
      }
      rules.minPurchaseCount = parsedCount;
    }
    if (minTotalSpent.trim() !== '') {
      if (!/^\d+$/.test(minTotalSpent.trim())) {
        toast.error('حداقل مجموع خرید باید عدد صحیح غیرمنفی باشد.');
        return;
      }
      rules.minTotalSpent = minTotalSpent.trim();
    }

    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        description: description.trim() || null,
        rules,
      };
      if (editing) {
        await audienceApi.updateSegment(tenantId, editing.id, payload);
        toast.success('بخش مخاطبان بروزرسانی شد.');
      } else {
        await audienceApi.createSegment(tenantId, payload);
        toast.success('بخش مخاطبان جدید ایجاد شد.');
      }
      setModalOpen(false);
      await loadSegments();
    } catch (err) {
      toast.error(extractErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deletingSegment) return;
    setDeleting(true);
    try {
      await audienceApi.deleteSegment(tenantId, deletingSegment.id);
      toast.success('بخش مخاطبان حذف شد.');
      setDeletingSegment(null);
      await loadSegments();
    } catch (err) {
      toast.error(extractErrorMessage(err));
    } finally {
      setDeleting(false);
    }
  };

  const items = data?.items || [];
  const meta = data?.meta;

  return (
    <OrganizerLayout breadcrumbs={[{ label: 'بخش‌بندی مخاطبان' }]}>
      <PageHeader
        title="بخش‌بندی مخاطبان (Segments)"
        subtitle="تعریف قوانین هدف‌گذاری بر اساس دسته‌بندی رویداد، تعداد خرید و مجموع مبلغ هزینه."
        actions={
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            بخش جدید
          </button>
        }
      />

      <div className="panel">
        {loading ? (
          <LoadingState rows={4} />
        ) : error ? (
          <div className="panel-body">
            <ErrorState message={error} onRetry={loadSegments} />
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            title="هنوز بخشی تعریف نشده است"
            description="برای ارسال کمپین‌های بازاریابی ابتدا حداقل یک بخش مخاطبان ایجاد کنید."
            action={
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                ساخت اولین بخش
              </button>
            }
          />
        ) : (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>نام بخش</th>
                    <th>توضیحات</th>
                    <th>قوانین فیلتر</th>
                    <th>عملیات</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((seg) => (
                    <tr key={seg.id}>
                      <td className="fw-600">{seg.name}</td>
                      <td className="text-secondary">{seg.description || '—'}</td>
                      <td className="text-sm">{summarizeRules(seg.rules)}</td>
                      <td>
                        <div className="table-actions">
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => openEdit(seg)}
                          >
                            ویرایش
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger-outline btn-sm"
                            onClick={() => setDeletingSegment(seg)}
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
        title={editing ? 'ویرایش بخش مخاطبان' : 'ایجاد بخش مخاطبان'}
        onClose={saving ? undefined : () => setModalOpen(false)}
        footer={
          <>
            <button type="button" className="btn btn-secondary" onClick={() => setModalOpen(false)}>
              انصراف
            </button>
            <button type="submit" form="segment-form" className="btn btn-primary" disabled={saving}>
              {saving ? 'در حال ذخیره...' : 'ذخیره'}
            </button>
          </>
        }
      >
        <form id="segment-form" className="form-grid" onSubmit={handleSave}>
          <Field label="نام بخش" htmlFor="seg-name" required>
            <input
              id="seg-name"
              type="text"
              className="input"
              maxLength={150}
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </Field>
          <Field label="توضیحات (اختیاری)" htmlFor="seg-desc">
            <input
              id="seg-desc"
              type="text"
              className="input"
              maxLength={1000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>
          <Field
            label="دسته‌بندی رویدادهای خریداری‌شده (اختیاری)"
            hint="اگر هیچ دسته‌ای انتخاب نشود، همه دسته‌ها شامل می‌شوند."
          >
            <div className="row-wrap" style={{ gap: '12px' }}>
              {EVENT_CATEGORIES.map((cat) => (
                <label key={cat.value} className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={selectedCategories.includes(cat.value)}
                    onChange={() => toggleCategory(cat.value)}
                  />
                  <span>{cat.label}</span>
                </label>
              ))}
            </div>
          </Field>
          <div className="form-row-2">
            <Field label="حداقل تعداد خرید (اختیاری)" htmlFor="seg-count">
              <input
                id="seg-count"
                type="number"
                min={0}
                dir="ltr"
                className="input tabular"
                value={minPurchaseCount}
                onChange={(e) => setMinPurchaseCount(e.target.value)}
              />
            </Field>
            <Field label="حداقل مجموع هزینه (اختیاری)" htmlFor="seg-spent">
              <input
                id="seg-spent"
                type="text"
                inputMode="numeric"
                dir="ltr"
                className="input tabular"
                value={minTotalSpent}
                onChange={(e) => setMinTotalSpent(e.target.value.replace(/[^\d]/g, ''))}
              />
            </Field>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deletingSegment)}
        title="حذف بخش مخاطبان"
        description="بخش‌هایی که در کمپین‌های ثبت‌شده استفاده شده‌اند قابل حذف نیستند."
        confirmLabel="حذف"
        danger
        loading={deleting}
        onConfirm={handleDelete}
        onClose={() => setDeletingSegment(null)}
      />
    </OrganizerLayout>
  );
}
