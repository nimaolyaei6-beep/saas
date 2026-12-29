import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Banner, ErrorState, Field, LoadingState, PageHeader } from '../../components/ui.jsx';
import { useAuth } from '../../hooks/useAuth.jsx';
import { useToast } from '../../hooks/useToast.jsx';
import { CustomerLayout } from '../../layouts/CustomerLayout.jsx';
import { identityApi } from '../../services/identity.api.js';
import { extractErrorMessage, formatMoney, formatNumber } from '../../utils/format.js';

export function CreateOrganizationPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { refreshTenants } = useAuth();
  const toast = useToast();

  const [plans, setPlans] = useState([]);
  const [loadingPlans, setLoadingPlans] = useState(true);
  const [plansError, setPlansError] = useState('');

  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [planId, setPlanId] = useState(searchParams.get('planId') || '');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadPlans = async () => {
    setLoadingPlans(true);
    setPlansError('');
    try {
      const res = await identityApi.listPublicPlans();
      const list = Array.isArray(res) ? res : [];
      setPlans(list);
      setPlanId((prev) => prev || (list[0]?.id ?? ''));
    } catch (err) {
      setPlansError(extractErrorMessage(err));
    } finally {
      setLoadingPlans(false);
    }
  };

  useEffect(() => {
    loadPlans();
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (!name.trim()) {
      setError('نام سازمان الزامی است.');
      return;
    }
    if (!planId) {
      setError('انتخاب یک پلن اشتراک فعال الزامی است.');
      return;
    }

    const payload = {
      name: name.trim(),
      planId,
    };
    if (slug.trim()) {
      payload.slug = slug.trim().toLowerCase();
    }

    setSubmitting(true);
    try {
      const tenant = await identityApi.createTenant(payload);
      await refreshTenants();
      toast.success('سازمان با موفقیت ایجاد شد.');
      navigate(`/organizer/${tenant.id}`);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <CustomerLayout breadcrumbs={[{ label: 'ایجاد سازمان جدید' }]}>
      <PageHeader
        title="ایجاد سازمان برگزارکننده"
        subtitle="با ساخت سازمان، مالکیت آن و اشتراک اولیه به نام شما ثبت می‌شود."
      />

      <div className="panel" style={{ maxWidth: 640 }}>
        {loadingPlans ? (
          <LoadingState rows={3} />
        ) : plansError ? (
          <div className="panel-body">
            <ErrorState message={plansError} onRetry={loadPlans} />
          </div>
        ) : (
          <div className="panel-body stack-md">
            {error && <Banner tone="danger">{error}</Banner>}
            {plans.length === 0 ? (
              <Banner tone="warning">
                در حال حاضر پلن فعالی برای ایجاد سازمان موجود نیست.
              </Banner>
            ) : (
              <form className="form-grid" onSubmit={handleSubmit} noValidate>
                <Field label="نام سازمان" htmlFor="org-name" required>
                  <input
                    id="org-name"
                    type="text"
                    className="input"
                    placeholder="مثال: موسسه رویداد تهران"
                    maxLength={150}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                  />
                </Field>

                <Field
                  label="شناسه یکتا (Slug - اختیاری)"
                  htmlFor="org-slug"
                  hint="فقط حروف کوچک انگلیسی، عدد و خط تیره (مثال: tehran-events). در صورت خالی بودن خودکار ساخته می‌شود."
                >
                  <input
                    id="org-slug"
                    type="text"
                    dir="ltr"
                    className="input"
                    placeholder="tehran-events"
                    maxLength={180}
                    value={slug}
                    onChange={(e) => setSlug(e.target.value)}
                  />
                </Field>

                <Field label="پلن اشتراک اولیه" htmlFor="org-plan" required>
                  <select
                    id="org-plan"
                    className="select"
                    value={planId}
                    onChange={(e) => setPlanId(e.target.value)}
                    required
                  >
                    {plans.map((plan) => (
                      <option key={plan.id} value={plan.id}>
                        {plan.name} — {formatMoney(plan.price)} (رویداد فعال: {formatNumber(plan.maxActiveEvents)}، کمپین ماهانه: {formatNumber(plan.maxCampaignsPerMonth)})
                      </option>
                    ))}
                  </select>
                </Field>

                <div className="row">
                  <button type="submit" className="btn btn-primary" disabled={submitting}>
                    {submitting ? 'در حال ایجاد...' : 'ایجاد سازمان'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => navigate('/events')}
                  >
                    انصراف
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </div>
    </CustomerLayout>
  );
}
