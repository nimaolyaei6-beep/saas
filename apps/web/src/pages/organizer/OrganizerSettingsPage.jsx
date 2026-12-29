import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ConfirmDialog } from '../../components/Modal.jsx';
import {
  Banner,
  ErrorState,
  Field,
  LoadingState,
  PageHeader,
  StatusText,
} from '../../components/ui.jsx';
import { useAuth } from '../../hooks/useAuth.jsx';
import { useToast } from '../../hooks/useToast.jsx';
import { OrganizerLayout } from '../../layouts/OrganizerLayout.jsx';
import { ROLE_LABEL_MAP } from '../../services/constants.js';
import { identityApi } from '../../services/identity.api.js';
import {
  extractErrorMessage,
  formatDate,
  formatMoney,
  formatNumber,
  isValidUuid,
} from '../../utils/format.js';

export function OrganizerSettingsPage() {
  const { tenantId } = useParams();
  const { getTenantMembership, refreshTenants } = useAuth();
  const toast = useToast();
  const membership = getTenantMembership(tenantId);
  const isOwner = membership?.role === 'OWNER';

  const [tenant, setTenant] = useState(null);
  const [members, setMembers] = useState([]);
  const [subscription, setSubscription] = useState(null);
  const [plans, setPlans] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Tenant form
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [savingTenant, setSavingTenant] = useState(false);

  // Add manager form
  const [managerUserId, setManagerUserId] = useState('');
  const [addingManager, setAddingManager] = useState(false);
  const [removingManager, setRemovingManager] = useState(null);

  // Subscription form
  const [selectedPlanId, setSelectedPlanId] = useState('');
  const [subscribing, setSubscribing] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [tenantData, memberList, subData, publicPlans] = await Promise.all([
        identityApi.getTenant(tenantId),
        identityApi.listMembers(tenantId),
        identityApi.getSubscription(tenantId),
        identityApi.listPublicPlans().catch(() => []),
      ]);
      setTenant(tenantData);
      setName(tenantData.name || '');
      setSlug(tenantData.slug || '');
      setMembers(Array.isArray(memberList) ? memberList : []);
      setSubscription(subData);
      const planList = Array.isArray(publicPlans) ? publicPlans : [];
      setPlans(planList);
      setSelectedPlanId((prev) => prev || planList[0]?.id || '');
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleUpdateTenant = async (e) => {
    e.preventDefault();
    if (!isOwner) return;
    setSavingTenant(true);
    try {
      const updated = await identityApi.updateTenant(tenantId, {
        name: name.trim(),
        slug: slug.trim().toLowerCase(),
      });
      setTenant(updated);
      await refreshTenants();
      toast.success('اطلاعات سازمان بروزرسانی شد.');
    } catch (err) {
      toast.error(extractErrorMessage(err));
    } finally {
      setSavingTenant(false);
    }
  };

  const handleAddManager = async (e) => {
    e.preventDefault();
    const uid = managerUserId.trim();
    if (!isValidUuid(uid)) {
      toast.error('شناسه کاربر (userId) باید یک UUID نسخه ۴ معتبر باشد.');
      return;
    }
    setAddingManager(true);
    try {
      await identityApi.addManager(tenantId, { userId: uid });
      setManagerUserId('');
      toast.success('مدیر جدید به سازمان اضافه شد.');
      await loadAll();
    } catch (err) {
      toast.error(extractErrorMessage(err));
    } finally {
      setAddingManager(false);
    }
  };

  const handleRemoveManager = async () => {
    if (!removingManager) return;
    try {
      await identityApi.removeManager(tenantId, removingManager.userId);
      toast.success('مدیر از سازمان حذف شد.');
      setRemovingManager(null);
      await loadAll();
    } catch (err) {
      toast.error(extractErrorMessage(err));
    }
  };

  const handleSubscribe = async (e) => {
    e.preventDefault();
    if (!selectedPlanId) return;
    setSubscribing(true);
    try {
      await identityApi.createSubscription(tenantId, { planId: selectedPlanId });
      toast.success('اشتراک جدید با موفقیت فعال شد.');
      await loadAll();
    } catch (err) {
      toast.error(extractErrorMessage(err));
    } finally {
      setSubscribing(false);
    }
  };

  const hasManager = members.some((m) => m.role === 'MANAGER');

  return (
    <OrganizerLayout breadcrumbs={[{ label: 'تنظیمات سازمان' }]}>
      <PageHeader
        title="اطلاعات سازمان، اعضا و اشتراک"
        subtitle={
          isOwner
            ? 'شما مالک این سازمان هستید و دسترسی کامل به ویرایش، مدیریت مدیر و اشتراک دارید.'
            : 'شما به‌عنوان مدیر سازمان دسترسی مشاهده اطلاعات، اعضا و اشتراک را دارید.'
        }
      />

      {loading ? (
        <div className="panel">
          <LoadingState rows={6} />
        </div>
      ) : error ? (
        <ErrorState message={error} onRetry={loadAll} />
      ) : (
        <div className="stack-lg">
          {/* Organization details */}
          <div className="panel">
            <div className="panel-header">
              <h2 className="panel-title">اطلاعات پایه سازمان</h2>
              <StatusText status={tenant?.status} />
            </div>
            <div className="panel-body">
              <form className="form-grid" onSubmit={handleUpdateTenant} style={{ maxWidth: 560 }}>
                <Field label="نام سازمان" htmlFor="set-name" required>
                  <input
                    id="set-name"
                    type="text"
                    className="input"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    disabled={!isOwner}
                    required
                  />
                </Field>
                <Field label="شناسه یکتا (Slug)" htmlFor="set-slug" required>
                  <input
                    id="set-slug"
                    type="text"
                    dir="ltr"
                    className="input"
                    value={slug}
                    onChange={(e) => setSlug(e.target.value)}
                    disabled={!isOwner}
                    required
                  />
                </Field>
                <div className="text-xs text-muted">
                  شناسه سازمان: <span className="mono">{tenant?.id}</span>
                </div>
                {isOwner && (
                  <div>
                    <button type="submit" className="btn btn-primary" disabled={savingTenant}>
                      {savingTenant ? 'در حال ذخیره...' : 'ذخیره تغییرات'}
                    </button>
                  </div>
                )}
              </form>
            </div>
          </div>

          {/* Members */}
          <div className="panel">
            <div className="panel-header">
              <h2 className="panel-title">اعضای سازمان</h2>
            </div>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>نام</th>
                    <th>موبایل</th>
                    <th>ایمیل</th>
                    <th>نقش</th>
                    <th>وضعیت</th>
                    <th>تاریخ عضویت</th>
                    {isOwner && <th>عملیات</th>}
                  </tr>
                </thead>
                <tbody>
                  {members.map((m) => (
                    <tr key={m.userId}>
                      <td className="fw-500">{m.user?.fullName || '—'}</td>
                      <td className="mono">{m.user?.phone || '—'}</td>
                      <td className="mono">{m.user?.email || '—'}</td>
                      <td>{ROLE_LABEL_MAP[m.role] || m.role}</td>
                      <td>
                        <StatusText status={m.user?.status} />
                      </td>
                      <td className="tabular">{formatDate(m.joinedAt)}</td>
                      {isOwner && (
                        <td>
                          {m.role === 'MANAGER' ? (
                            <button
                              type="button"
                              className="btn btn-danger-outline btn-sm"
                              onClick={() => setRemovingManager(m)}
                            >
                              حذف مدیر
                            </button>
                          ) : (
                            <span className="text-xs text-muted">—</span>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {isOwner && (
              <div className="panel-footer">
                {hasManager ? (
                  <p className="text-xs text-secondary">
                    هر سازمان حداکثر یک مدیر (MANAGER) فعال می‌تواند داشته باشد. برای جایگزینی، ابتدا مدیر فعلی را حذف کنید.
                  </p>
                ) : (
                  <form className="row-wrap" onSubmit={handleAddManager}>
                    <input
                      type="text"
                      dir="ltr"
                      className="input input-sm mono"
                      style={{ maxWidth: 340 }}
                      placeholder="userId (UUID v4) کاربر فعال"
                      value={managerUserId}
                      onChange={(e) => setManagerUserId(e.target.value)}
                      required
                    />
                    <button type="submit" className="btn btn-primary btn-sm" disabled={addingManager}>
                      {addingManager ? 'در حال افزودن...' : 'افزودن مدیر'}
                    </button>
                    <span className="text-xs text-muted">
                      (API جستجوی کاربر وجود ندارد؛ شناسه UUID کاربر را دستی وارد کنید.)
                    </span>
                  </form>
                )}
              </div>
            )}
          </div>

          {/* Subscription */}
          <div className="panel">
            <div className="panel-header">
              <h2 className="panel-title">اشتراک و تاریخچه</h2>
            </div>
            <div className="panel-body stack-md">
              {subscription?.current ? (
                <Banner tone="success" title={`اشتراک فعال: ${subscription.current.plan?.name || ''}`}>
                  مبلغ پرداختی: {formatMoney(subscription.current.priceAtPurchase)} · سقف رویداد فعال:{' '}
                  {formatNumber(subscription.current.plan?.maxActiveEvents)} · سقف کمپین ماهانه:{' '}
                  {formatNumber(subscription.current.plan?.maxCampaignsPerMonth)} · اعتبار از{' '}
                  {formatDate(subscription.current.startsAt)} تا {formatDate(subscription.current.endsAt)}
                </Banner>
              ) : (
                <Banner tone="warning">
                  این سازمان اشتراک فعالی ندارد.
                </Banner>
              )}

              {isOwner && plans.length > 0 && (
                <form className="row-wrap" onSubmit={handleSubscribe}>
                  <select
                    className="select select-sm"
                    style={{ maxWidth: 360 }}
                    value={selectedPlanId}
                    onChange={(e) => setSelectedPlanId(e.target.value)}
                  >
                    {plans.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} — {formatMoney(p.price)}
                      </option>
                    ))}
                  </select>
                  <button type="submit" className="btn btn-primary btn-sm" disabled={subscribing}>
                    {subscribing ? 'در حال ثبت...' : 'فعال‌سازی / تغییر اشتراک'}
                  </button>
                </form>
              )}

              {(subscription?.history || []).length > 0 && (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>پلن</th>
                        <th>مبلغ خرید</th>
                        <th>وضعیت مؤثر</th>
                        <th>شروع</th>
                        <th>پایان</th>
                      </tr>
                    </thead>
                    <tbody>
                      {subscription.history.map((sub) => (
                        <tr key={sub.id}>
                          <td className="fw-500">{sub.plan?.name || sub.planId}</td>
                          <td className="numeric">{formatMoney(sub.priceAtPurchase)}</td>
                          <td>
                            <StatusText status={sub.effectiveStatus || sub.status} />
                          </td>
                          <td className="tabular">{formatDate(sub.startsAt)}</td>
                          <td className="tabular">{formatDate(sub.endsAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(removingManager)}
        title="حذف مدیر سازمان"
        description={`آیا از حذف «${removingManager?.user?.fullName || removingManager?.userId}» از نقش مدیر سازمان مطمئن هستید؟`}
        confirmLabel="حذف مدیر"
        danger
        onConfirm={handleRemoveManager}
        onClose={() => setRemovingManager(null)}
      />
    </OrganizerLayout>
  );
}
