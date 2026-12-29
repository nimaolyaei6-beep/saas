import { useCallback, useEffect, useState } from 'react';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  Pagination,
} from '../../components/ui.jsx';
import { useToast } from '../../hooks/useToast.jsx';
import { CustomerLayout } from '../../layouts/CustomerLayout.jsx';
import { notificationApi } from '../../services/notification.api.js';
import { extractErrorMessage, formatDateTime } from '../../utils/format.js';

export function NotificationsPage() {
  const toast = useToast();
  const [tab, setTab] = useState('all');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [markingId, setMarkingId] = useState(null);

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const fn =
        tab === 'unread'
          ? notificationApi.listUnreadNotifications
          : notificationApi.listNotifications;
      const res = await fn({ page, limit: 20 });
      setData(res);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [tab, page]);

  useEffect(() => {
    loadNotifications();
  }, [loadNotifications]);

  const handleMarkRead = async (notificationId) => {
    setMarkingId(notificationId);
    try {
      const updated = await notificationApi.markAsRead(notificationId);
      setData((prev) => {
        if (!prev) return prev;
        if (tab === 'unread') {
          return {
            ...prev,
            items: prev.items.filter((item) => item.id !== notificationId),
          };
        }
        return {
          ...prev,
          items: prev.items.map((item) =>
            item.id === notificationId ? { ...item, readAt: updated.readAt } : item,
          ),
        };
      });
      toast.success('اعلان به‌عنوان خوانده‌شده علامت‌گذاری شد.');
    } catch (err) {
      toast.error(extractErrorMessage(err));
    } finally {
      setMarkingId(null);
    }
  };

  const items = data?.items || [];
  const meta = data?.pagination;

  return (
    <CustomerLayout breadcrumbs={[{ label: 'اعلان‌های من' }]}>
      <PageHeader
        title="اعلان‌های من"
        subtitle="اعلان‌های درون‌برنامه‌ای دریافت‌شده شامل تأیید خریدها و کمپین‌ها."
        actions={
          <button type="button" className="btn btn-secondary btn-sm" onClick={loadNotifications}>
            بروزرسانی
          </button>
        }
      />

      <div className="filter-bar">
        <div className="tab-strip" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'all'}
            className={`tab-btn ${tab === 'all' ? 'active' : ''}`}
            onClick={() => {
              setTab('all');
              setPage(1);
            }}
          >
            همه اعلان‌ها
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'unread'}
            className={`tab-btn ${tab === 'unread' ? 'active' : ''}`}
            onClick={() => {
              setTab('unread');
              setPage(1);
            }}
          >
            خوانده‌نشده‌ها
          </button>
        </div>
      </div>

      <div className="panel">
        {loading ? (
          <LoadingState rows={4} />
        ) : error ? (
          <div className="panel-body">
            <ErrorState message={error} onRetry={loadNotifications} />
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            title={tab === 'unread' ? 'اعلان خوانده‌نشده‌ای ندارید' : 'اعلانی ثبت نشده است'}
            description="اعلان‌های خرید موفق و پیام‌های درون‌برنامه‌ای سازمان‌ها در این بخش نمایش داده می‌شوند."
          />
        ) : (
          <>
            <div>
              {items.map((n) => {
                const isUnread = !n.readAt && n.status === 'SUCCESS';
                return (
                  <div
                    key={n.id}
                    className={`notification-item ${isUnread ? 'unread' : ''}`}
                  >
                    <div className="row" style={{ alignItems: 'flex-start', minWidth: 0 }}>
                      {isUnread && <span className="unread-dot" aria-label="خوانده‌نشده" />}
                      <div className="stack-xs" style={{ minWidth: 0 }}>
                        <strong className="fw-600">{n.title}</strong>
                        <p className="text-sm text-secondary" style={{ whiteSpace: 'pre-line' }}>
                          {n.message}
                        </p>
                        <span className="text-xs text-muted tabular">
                          {formatDateTime(n.createdAt)}
                          {n.readAt && ` · خوانده‌شده در ${formatDateTime(n.readAt)}`}
                        </span>
                      </div>
                    </div>
                    {isUnread && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={markingId === n.id}
                        onClick={() => handleMarkRead(n.id)}
                      >
                        {markingId === n.id ? 'در حال ثبت...' : 'خوانده شد'}
                      </button>
                    )}
                  </div>
                );
              })}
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
    </CustomerLayout>
  );
}
