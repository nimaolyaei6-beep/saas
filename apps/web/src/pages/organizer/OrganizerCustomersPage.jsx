import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Modal } from '../../components/Modal.jsx';
import {
  Banner,
  EmptyState,
  ErrorState,
  KeyValueGrid,
  LoadingState,
  PageHeader,
  Pagination,
} from '../../components/ui.jsx';
import { OrganizerLayout } from '../../layouts/OrganizerLayout.jsx';
import { audienceApi } from '../../services/audience.api.js';
import { CATEGORY_LABEL_MAP } from '../../services/constants.js';
import {
  extractErrorMessage,
  formatDateTime,
  formatMoney,
  formatNumber,
} from '../../utils/format.js';

export function OrganizerCustomersPage() {
  const { tenantId } = useParams();
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [detailModal, setDetailModal] = useState({
    open: false,
    userId: null,
    page: 1,
    loading: false,
    profile: null,
    purchases: null,
    error: '',
  });

  const loadCustomers = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await audienceApi.listCustomers(tenantId, { page, limit: 20 });
      setData(res);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [tenantId, page]);

  useEffect(() => {
    loadCustomers();
  }, [loadCustomers]);

  const openCustomerDetail = async (userId, purchasePage = 1) => {
    setDetailModal({
      open: true,
      userId,
      page: purchasePage,
      loading: true,
      profile: null,
      purchases: null,
      error: '',
    });
    try {
      const [profile, purchases] = await Promise.all([
        audienceApi.getCustomer(tenantId, userId),
        audienceApi.listCustomerPurchases(tenantId, userId, { page: purchasePage, limit: 15 }),
      ]);
      setDetailModal({
        open: true,
        userId,
        page: purchasePage,
        loading: false,
        profile,
        purchases,
        error: '',
      });
    } catch (err) {
      setDetailModal({
        open: true,
        userId,
        page: purchasePage,
        loading: false,
        profile: null,
        purchases: null,
        error: extractErrorMessage(err),
      });
    }
  };

  const items = data?.items || [];
  const meta = data?.meta;

  return (
    <OrganizerLayout breadcrumbs={[{ label: 'مشتریان (CRM)' }]}>
      <PageHeader
        title="مشتریان سازمان (CRM)"
        subtitle="فهرست پروفایل مشتریان دارای خرید موفق و سوابق خرید آن‌ها در این سازمان."
      />

      <div className="stack-md">
        <Banner tone="neutral">
          پروفایل‌های CRM بر اساس خریدهای موفق شکل می‌گیرند. در نسخه فعلی بک‌اند، امکان جستجو یا ویرایش پروفایل و نمایش نام/شماره تماس مشتری وجود ندارد و مشتریان با شناسه کاربری (userId) نمایش داده می‌شوند.
        </Banner>

        <div className="panel">
          {loading ? (
            <LoadingState rows={5} />
          ) : error ? (
            <div className="panel-body">
              <ErrorState message={error} onRetry={loadCustomers} />
            </div>
          ) : items.length === 0 ? (
            <EmptyState
              title="هنوز مشتری‌ای ثبت نشده است"
              description="پس از تکمیل اولین پرداخت موفق توسط خریداران، پروفایل آن‌ها به‌صورت خودکار در این بخش ایجاد می‌شود."
            />
          ) : (
            <>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>شناسه کاربر (userId)</th>
                      <th>تعداد خرید</th>
                      <th>مجموع هزینه</th>
                      <th>اولین خرید</th>
                      <th>آخرین خرید</th>
                      <th>عملیات</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((c) => (
                      <tr key={c.id}>
                        <td className="mono">{c.userId}</td>
                        <td className="numeric fw-600">{formatNumber(c.purchaseCount)}</td>
                        <td className="numeric fw-600">{formatMoney(c.totalSpent)}</td>
                        <td className="tabular text-secondary">{formatDateTime(c.firstPurchaseAt)}</td>
                        <td className="tabular text-secondary">{formatDateTime(c.lastPurchaseAt)}</td>
                        <td>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => openCustomerDetail(c.userId, 1)}
                          >
                            سوابق خرید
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
      </div>

      <Modal
        open={detailModal.open}
        title="پروفایل و سوابق خرید مشتری"
        size="lg"
        onClose={() =>
          setDetailModal({
            open: false,
            userId: null,
            page: 1,
            loading: false,
            profile: null,
            purchases: null,
            error: '',
          })
        }
      >
        {detailModal.loading ? (
          <LoadingState rows={4} />
        ) : detailModal.error ? (
          <ErrorState message={detailModal.error} />
        ) : detailModal.profile ? (
          <div className="stack-md">
            <KeyValueGrid
              items={[
                { label: 'شناسه کاربر', value: detailModal.profile.userId, mono: true },
                {
                  label: 'تعداد خرید موفق',
                  value: formatNumber(detailModal.profile.purchaseCount),
                  tabular: true,
                },
                {
                  label: 'مجموع خرید',
                  value: formatMoney(detailModal.profile.totalSpent),
                  tabular: true,
                },
                {
                  label: 'آخرین خرید',
                  value: formatDateTime(detailModal.profile.lastPurchaseAt),
                  tabular: true,
                },
              ]}
            />

            <hr className="divider" style={{ margin: '4px 0' }} />

            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>رویداد</th>
                    <th>دسته‌بندی</th>
                    <th>مبلغ</th>
                    <th>تاریخ خرید</th>
                  </tr>
                </thead>
                <tbody>
                  {(detailModal.purchases?.items || []).map((p) => (
                    <tr key={p.id}>
                      <td className="fw-500">{p.eventTitle}</td>
                      <td>{CATEGORY_LABEL_MAP[p.eventCategory] || p.eventCategory}</td>
                      <td className="numeric fw-600">{formatMoney(p.amount)}</td>
                      <td className="tabular text-secondary">{formatDateTime(p.purchasedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {detailModal.purchases?.meta && (
                <Pagination
                  page={detailModal.purchases.meta.page}
                  totalPages={detailModal.purchases.meta.totalPages}
                  total={detailModal.purchases.meta.total}
                  limit={detailModal.purchases.meta.limit}
                  onPageChange={(nextPage) => openCustomerDetail(detailModal.userId, nextPage)}
                />
              )}
            </div>
          </div>
        ) : null}
      </Modal>
    </OrganizerLayout>
  );
}
