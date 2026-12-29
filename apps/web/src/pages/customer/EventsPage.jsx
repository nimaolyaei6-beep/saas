import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  Pagination,
} from '../../components/ui.jsx';
import { CustomerLayout } from '../../layouts/CustomerLayout.jsx';
import { CATEGORY_LABEL_MAP, EVENT_CATEGORIES } from '../../services/constants.js';
import { eventsApi } from '../../services/events.api.js';
import { extractErrorMessage, formatDate, formatNumber } from '../../utils/format.js';

export function EventsPage() {
  const [category, setCategory] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadEvents = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await eventsApi.listPublishedEvents({
        page,
        limit: 12,
        category: category || undefined,
      });
      setData(res);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [page, category]);

  useEffect(() => {
    loadEvents();
  }, [loadEvents]);

  const handleCategoryChange = (nextCategory) => {
    setCategory(nextCategory);
    setPage(1);
  };

  const items = data?.items || [];

  return (
    <CustomerLayout breadcrumbs={[{ label: 'رویدادهای منتشرشده' }]}>
      <PageHeader
        title="رویدادهای منتشرشده"
        subtitle="جدیدترین کنسرت‌ها، تئاترها، همایش‌ها و جشنواره‌های آماده فروش بلیت."
      />

      <div className="filter-bar">
        <div className="tab-strip" role="tablist" aria-label="فیلتر دسته‌بندی رویداد">
          <button
            type="button"
            role="tab"
            aria-selected={category === ''}
            className={`tab-btn ${category === '' ? 'active' : ''}`}
            onClick={() => handleCategoryChange('')}
          >
            همه دسته‌ها
          </button>
          {EVENT_CATEGORIES.map((cat) => (
            <button
              key={cat.value}
              type="button"
              role="tab"
              aria-selected={category === cat.value}
              className={`tab-btn ${category === cat.value ? 'active' : ''}`}
              onClick={() => handleCategoryChange(cat.value)}
            >
              {cat.label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="panel">
          <LoadingState rows={5} />
        </div>
      ) : error ? (
        <ErrorState message={error} onRetry={loadEvents} />
      ) : items.length === 0 ? (
        <div className="panel">
          <EmptyState
            title="رویدادی برای نمایش وجود ندارد"
            description={
              category
                ? 'در این دسته‌بندی هنوز رویداد منتشرشده‌ای ثبت نشده است.'
                : 'در حال حاضر هیچ رویداد منتشرشده‌ای در سامانه موجود نیست.'
            }
            action={
              category && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => handleCategoryChange('')}
                >
                  مشاهده همه دسته‌ها
                </button>
              )
            }
          />
        </div>
      ) : (
        <div className="stack-md">
          <div className="event-grid">
            {items.map((event) => (
              <Link key={event.id} to={`/events/${event.id}`} className="event-card">
                <div className="event-card-meta">
                  <span>{CATEGORY_LABEL_MAP[event.category] || event.category}</span>
                  <span>·</span>
                  <span className="tabular">{formatNumber(event.sessionCount)} سانس فعال</span>
                </div>
                <h2 className="event-card-title">{event.title}</h2>
                <p className="event-card-desc">
                  {event.description || 'برای مشاهده جزئیات، سانس‌ها و خرید بلیت وارد شوید.'}
                </p>
                <div className="event-card-footer">
                  <span className="tabular">
                    {event.startsAtDate
                      ? event.endsAtDate && event.endsAtDate !== event.startsAtDate
                        ? `${formatDate(event.startsAtDate)} تا ${formatDate(event.endsAtDate)}`
                        : formatDate(event.startsAtDate)
                      : 'تاریخ نامشخص'}
                  </span>
                  <span className="text-accent fw-600">مشاهده و رزرو</span>
                </div>
              </Link>
            ))}
          </div>

          <div className="panel">
            <Pagination
              page={data.page}
              totalPages={data.totalPages}
              total={data.total}
              limit={data.limit}
              onPageChange={setPage}
            />
          </div>
        </div>
      )}
    </CustomerLayout>
  );
}
