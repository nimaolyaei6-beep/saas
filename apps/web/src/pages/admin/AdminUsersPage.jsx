import { useState } from 'react';
import { Banner, Field, KeyValueGrid, PageHeader, StatusText } from '../../components/ui.jsx';
import { useToast } from '../../hooks/useToast.jsx';
import { AdminLayout } from '../../layouts/AdminLayout.jsx';
import { identityApi } from '../../services/identity.api.js';
import { extractErrorMessage, formatDateTime, isValidUuid } from '../../utils/format.js';

export function AdminUsersPage() {
  const toast = useToast();
  const [userId, setUserId] = useState('');
  const [status, setStatus] = useState('SUSPENDED');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [updatedUser, setUpdatedUser] = useState(null);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setUpdatedUser(null);
    const uid = userId.trim();
    if (!isValidUuid(uid)) {
      setError('شناسه کاربر باید یک UUID نسخه ۴ معتبر باشد.');
      return;
    }

    setSubmitting(true);
    try {
      const user = await identityApi.adminUpdateUserStatus(uid, status);
      setUpdatedUser(user);
      toast.success('وضعیت حساب کاربری با موفقیت بروزرسانی شد.');
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AdminLayout breadcrumbs={[{ label: 'وضعیت کاربران' }]}>
      <PageHeader
        title="مدیریت وضعیت کاربران"
        subtitle="فعال‌سازی یا تعلیق حساب کاربری با استفاده از شناسه UUID کاربر."
      />

      <div className="stack-md" style={{ maxWidth: 640 }}>
        <Banner tone="neutral">
          در نسخه فعلی بک‌اند، Endpoint برای فهرست یا جستجوی سراسری کاربران ارائه نشده است. بنابراین برای تغییر وضعیت باید شناسه دقیق کاربر (userId) را به‌صورت دستی وارد کنید.
        </Banner>

        <div className="panel">
          <div className="panel-body stack-md">
            {error && <Banner tone="danger">{error}</Banner>}

            <form className="form-grid" onSubmit={handleSubmit}>
              <Field label="شناسه کاربر (userId)" htmlFor="admin-user-id" required>
                <input
                  id="admin-user-id"
                  type="text"
                  dir="ltr"
                  className="input mono"
                  placeholder="xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx"
                  value={userId}
                  onChange={(e) => setUserId(e.target.value)}
                  required
                />
              </Field>
              <Field label="وضعیت جدید" htmlFor="admin-user-status" required>
                <select
                  id="admin-user-status"
                  className="select"
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                >
                  <option value="ACTIVE">فعال (ACTIVE)</option>
                  <option value="SUSPENDED">تعلیق‌شده (SUSPENDED)</option>
                </select>
              </Field>
              <div>
                <button type="submit" className="btn btn-primary" disabled={submitting}>
                  {submitting ? 'در حال ثبت...' : 'اعمال تغییر وضعیت'}
                </button>
              </div>
            </form>
          </div>
        </div>

        {updatedUser && (
          <div className="panel">
            <div className="panel-header">
              <h2 className="panel-title">نتیجه بروزرسانی</h2>
              <StatusText status={updatedUser.status} />
            </div>
            <div className="panel-body">
              <KeyValueGrid
                items={[
                  { label: 'نام', value: updatedUser.fullName },
                  { label: 'شماره موبایل', value: updatedUser.phone, mono: true },
                  { label: 'ایمیل', value: updatedUser.email || '—', mono: true },
                  { label: 'شناسه', value: updatedUser.id, mono: true },
                  { label: 'تاریخ ایجاد', value: formatDateTime(updatedUser.createdAt), tabular: true },
                ]}
              />
            </div>
          </div>
        )}
      </div>
    </AdminLayout>
  );
}
