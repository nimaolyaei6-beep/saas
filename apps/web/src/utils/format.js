const numberFormatter = new Intl.NumberFormat('fa-IR');
const dateFormatter = new Intl.DateTimeFormat('fa-IR', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
});
const dateTimeFormatter = new Intl.DateTimeFormat('fa-IR', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

export function formatNumber(value) {
  if (value === null || value === undefined || value === '') return '—';
  try {
    if (typeof value === 'string' && /^\d+$/.test(value)) {
      return numberFormatter.format(BigInt(value));
    }
    const num = Number(value);
    if (Number.isNaN(num)) return String(value);
    return numberFormatter.format(num);
  } catch {
    return String(value);
  }
}

export function formatMoney(value, suffix = 'تومان') {
  if (value === null || value === undefined || value === '') return '—';
  try {
    const str = String(value).trim();
    if (/^\d+\.00$/.test(str)) {
      return `${numberFormatter.format(BigInt(str.slice(0, -3)))} ${suffix}`;
    }
    if (/^\d+$/.test(str)) {
      return `${numberFormatter.format(BigInt(str))} ${suffix}`;
    }
    const num = Number(str);
    if (!Number.isNaN(num)) {
      return `${numberFormatter.format(num)} ${suffix}`;
    }
    return `${str} ${suffix}`;
  } catch {
    return `${value} ${suffix}`;
  }
}

export function formatDate(value) {
  if (!value) return '—';
  try {
    const raw = String(value);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00Z`) : new Date(raw);
    if (Number.isNaN(date.getTime())) return raw;
    return dateFormatter.format(date);
  } catch {
    return String(value);
  }
}

export function formatDateTime(value) {
  if (!value) return '—';
  try {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    return dateTimeFormatter.format(date);
  } catch {
    return String(value);
  }
}

export function formatCountdown(expiresAt, nowMs) {
  if (!expiresAt) return '00:00';
  const remaining = Math.max(0, Math.floor((new Date(expiresAt).getTime() - nowMs) / 1000));
  const mins = Math.floor(remaining / 60);
  const secs = remaining % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function isValidUuid(value) {
  if (typeof value !== 'string') return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value.trim(),
  );
}

export function shortId(id) {
  if (!id) return '—';
  const str = String(id);
  if (str.length <= 12) return str;
  return `${str.slice(0, 8)}…${str.slice(-4)}`;
}

export function extractErrorMessage(err) {
  if (!err) return 'خطای غیرمنتظره‌ای رخ داد.';
  if (err.code === 'NETWORK_ERROR') {
    return 'ارتباط با سرور (API Gateway) برقرار نشد. لطفاً از اجرای بک‌اند روی پورت ۳۰۰۰ اطمینان حاصل کنید.';
  }
  if (typeof err.message === 'string' && err.message.trim().length > 0) {
    return err.message;
  }
  return 'خطای غیرمنتظره‌ای در انجام درخواست رخ داد.';
}

export function buildQueryString(params = {}) {
  const sp = new URLSearchParams();
  Object.entries(params).forEach(([key, val]) => {
    if (val !== undefined && val !== null && val !== '') {
      sp.set(key, String(val));
    }
  });
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}
