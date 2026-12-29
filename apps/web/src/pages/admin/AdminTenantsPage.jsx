import { useCallback, useEffect, useState } from 'react';
import { ConfirmDialog } from '../../components/Modal.jsx';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  Pagination,
  StatusText,
} from '../../components/ui.jsx';
import { useToast } from '../../hooks/useToast.jsx';
import { AdminLayout } from '../../layouts/AdminLayout.jsx';
import { identityApi } from '../../services/identity.api.js';
import { extractErrorMessage, formatDateTime } from '../../utils/format.js';

export function AdminTenantsPage() {
  const toast = useToast();
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [target, setTarget] = useState(null);
  const [busy, setBusy] = useState(false);

  const loadTenants = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await identityApi.adminListTenants({
        page,
        limit: 20,
        status: statusFilter || undefined,
      });
      setData(res);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [page, statusFilter]);

  useEffect(() => {
    loadTenants();
  }, [loadTenants]);

  const handleToggleStatus = async () => {
    if (!target) return;
    setBusy(true);
    const nextStatus = target.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    try {
      await identityApi.adminUpdateTenantStatus(target.id, nextStatus);
      toast.success('وضعیت سازمان بروزرسانی شد.');
      setTarget(null);
      await loadTenants();
    } catch (err) {
      toast.error(extractErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const items = data?.items || [];
  const meta = data?.meta;

  return (
    <AdminLayout breadcrumbs={[{ label: 'سازمان‌ها' }]}>
      <PageHeader
        title="مدیریت سازمان‌ها"
        subtitle="مشاهده تمام سازمان‌ها و تغییر وضعیت فعال یا تعلیق."
      />

      <div className="filter-bar">
        <div className="row">
          <label htmlFor="admin-tenant-status" className="text-sm text-secondary">
            فیلتر وضعیت:
          </label>
          <select
            id="admin-tenant-status"
            className="select select-sm"
            style={{ width: 170 }}
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
          >
            <option value="">همه</option>
            <option value="ACTIVE">فعال</option>
            <option value="SUSPENDED">تعلیق‌شده</option>
          </select>
        </div>
      </div>

      <div className="panel">
        {loading ? (
          <LoadingState rows={4} />
        ) : error ? (
          <div className="panel-body">
            <ErrorState message={error} onRetry={loadTenants} />
          </div>
        ) : items.length === 0 ? (
          <EmptyState title="سازمانی یافت نشد" />
        ) : (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>نام سازمان</th>
                    <th>Slug</th>
                    <th>شناسه</th>
                    <th>وضعیت</th>
                    <th>تاریخ ایجاد</th>
                    <th>عملیات</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((t) => (
                    <tr key={t.id}>
                      <td className="fw-600">{t.name}</td>
                      <td className="mono">{t.slug}</td>
                      <td className="mono text-secondary">{t.id}</td>
                      <td>
                        <StatusText status={t.status} />
                      </td>
                      <td className="tabular text-secondary">{formatDateTime(t.createdAt)}</td>
                      <td>
                        <button
                          type="button"
                          className={`btn btn-sm ${
                            t.status === 'ACTIVE' ? 'btn-danger-outline' : 'btn-secondary'
                          }`}
                          onClick={() => setTarget(t)}
                        >
                          {t.status === 'ACTIVE' ? 'تعلیق' : 'فعال‌سازی'}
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

      <ConfirmDialog
        open={Boolean(target)}
        title={target?.status === 'ACTIVE' ? 'تعلیق سازمان' : 'فعال‌سازی سازمان'}
        description={`آیا از تغییر وضعیت سازمان «${target?.name || ''}» مطمئن هستید؟`}
        confirmLabel={target?.status === 'ACTIVE' ? 'تعلیق سازمان' : 'فعال‌سازی'}
        danger={target?.status === 'ACTIVE'}
        loading={busy}
        onConfirm={handleToggleStatus}
        onClose={() => setTarget(null)}
      />
    </AdminLayout>
  );
}
