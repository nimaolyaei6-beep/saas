import { STATUS_META } from '../services/constants.js';
import { formatNumber } from '../utils/format.js';

export function PageHeader({ title, subtitle, actions }) {
  return (
    <div className="page-header">
      <div>
        <h1 className="page-title">{title}</h1>
        {subtitle && <p className="page-subtitle">{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}

export function StatusText({ status, labelOverride, toneOverride }) {
  const meta = STATUS_META[status] || { label: status || '—', tone: 'neutral' };
  const label = labelOverride || meta.label;
  const tone = toneOverride || meta.tone;
  return (
    <span className={`status-text status-${tone}`}>
      <span className="status-dot" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

export function BooleanStatus({ value, trueLabel = 'فعال', falseLabel = 'غیرفعال' }) {
  return (
    <StatusText
      status={value ? 'ACTIVE' : 'INACTIVE'}
      labelOverride={value ? trueLabel : falseLabel}
      toneOverride={value ? 'success' : 'neutral'}
    />
  );
}

export function Banner({ tone = 'info', title, children, action }) {
  return (
    <div className={`banner banner-${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
      <div className="stack-xs" style={{ minWidth: 0 }}>
        {title && <strong className="fw-600">{title}</strong>}
        {children && <div>{children}</div>}
      </div>
      {action && <div style={{ flexShrink: 0 }}>{action}</div>}
    </div>
  );
}

export function EmptyState({ title, description, action }) {
  return (
    <div className="empty-state">
      <div className="empty-state-title">{title}</div>
      {description && <p className="empty-state-desc">{description}</p>}
      {action && <div>{action}</div>}
    </div>
  );
}

export function LoadingState({ rows = 4, label = 'در حال دریافت اطلاعات...' }) {
  return (
    <div className="skeleton-list" aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="skeleton-row" />
      ))}
    </div>
  );
}

export function ErrorState({ message, onRetry }) {
  return (
    <Banner
      tone="danger"
      title="خطا در دریافت اطلاعات"
      action={
        onRetry && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>
            تلاش مجدد
          </button>
        )
      }
    >
      {message}
    </Banner>
  );
}

export function Pagination({ page, totalPages, total, limit, onPageChange }) {
  const safeTotalPages = Math.max(1, totalPages || 1);
  if (safeTotalPages <= 1 && (total === undefined || total <= (limit || 20))) {
    return null;
  }

  return (
    <div className="pagination">
      <span className="tabular">
        صفحه {formatNumber(page)} از {formatNumber(safeTotalPages)}
        {total !== undefined && ` · مجموع ${formatNumber(total)} مورد`}
      </span>
      <div className="pagination-controls">
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
        >
          قبلی
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={page >= safeTotalPages}
          onClick={() => onPageChange(page + 1)}
        >
          بعدی
        </button>
      </div>
    </div>
  );
}

export function Field({ label, required, hint, error, htmlFor, children }) {
  return (
    <div className="field">
      {label && (
        <label className="field-label" htmlFor={htmlFor}>
          {label}
          {required && <span className="field-required">*</span>}
        </label>
      )}
      {children}
      {hint && !error && <span className="field-hint">{hint}</span>}
      {error && <span className="field-error">{error}</span>}
    </div>
  );
}

export function KeyValueGrid({ items }) {
  return (
    <dl className="kv-grid">
      {items.map((item) => (
        <div key={item.label} className="kv-item">
          <dt className="kv-label">{item.label}</dt>
          <dd className={`kv-value ${item.mono ? 'mono' : ''} ${item.tabular ? 'tabular' : ''}`}>
            {item.value ?? '—'}
          </dd>
        </div>
      ))}
    </dl>
  );
}
