export const EVENT_CATEGORIES = [
  { value: 'CONCERT', label: 'کنسرت' },
  { value: 'THEATER', label: 'تئاتر' },
  { value: 'COMEDY', label: 'کمدی' },
  { value: 'FESTIVAL', label: 'جشنواره' },
  { value: 'CONFERENCE', label: 'همایش' },
  { value: 'OTHER', label: 'سایر' },
];

export const CATEGORY_LABEL_MAP = Object.fromEntries(
  EVENT_CATEGORIES.map((c) => [c.value, c.label]),
);

export const STATUS_META = {
  // User / Tenant / Plan
  ACTIVE: { label: 'فعال', tone: 'success' },
  SUSPENDED: { label: 'تعلیق‌شده', tone: 'danger' },
  INACTIVE: { label: 'غیرفعال', tone: 'neutral' },
  EXPIRED: { label: 'منقضی‌شده', tone: 'warning' },
  CANCELLED: { label: 'لغوشده', tone: 'danger' },

  // Event
  DRAFT: { label: 'پیش‌نویس', tone: 'neutral' },
  PUBLISHED: { label: 'منتشرشده', tone: 'success' },
  COMPLETED: { label: 'برگزارشده', tone: 'info' },

  // Session
  SCHEDULED: { label: 'زمان‌بندی‌شده', tone: 'success' },

  // Seat
  AVAILABLE: { label: 'آزاد', tone: 'success' },
  RESERVED: { label: 'رزروشده', tone: 'warning' },
  SOLD: { label: 'فروخته‌شده', tone: 'neutral' },

  // Order
  PENDING_PAYMENT: { label: 'در انتظار پرداخت', tone: 'warning' },
  PAID: { label: 'پرداخت‌شده', tone: 'success' },
  PAYMENT_FAILED: { label: 'پرداخت ناموفق', tone: 'danger' },

  // Payment / Delivery / Campaign
  PENDING: { label: 'در انتظار', tone: 'warning' },
  SUCCESS: { label: 'موفق', tone: 'success' },
  FAILED: { label: 'ناموفق', tone: 'danger' },
  PROCESSING: { label: 'در حال پردازش', tone: 'info' },
  COMPLETED_WITH_ERRORS: { label: 'تکمیل با خطا', tone: 'warning' },
};

export const ROLE_LABEL_MAP = {
  PLATFORM_ADMIN: 'مدیر پلتفرم',
  USER: 'کاربر',
  OWNER: 'مالک سازمان',
  MANAGER: 'مدیر سازمان',
};

export const CHANNEL_LABEL_MAP = {
  IN_APP: 'اعلان درون‌برنامه‌ای',
  SMS_MOCK: 'پیامک (شبیه‌سازی‌شده)',
};

export const CAMPAIGN_CHANNELS = [
  { value: 'IN_APP', label: 'اعلان درون‌برنامه‌ای' },
  { value: 'SMS_MOCK', label: 'پیامک (شبیه‌سازی‌شده)' },
];

export const ORDER_STATUS_OPTIONS = [
  { value: '', label: 'همه وضعیت‌ها' },
  { value: 'PENDING_PAYMENT', label: 'در انتظار پرداخت' },
  { value: 'PAID', label: 'پرداخت‌شده' },
  { value: 'PAYMENT_FAILED', label: 'پرداخت ناموفق' },
  { value: 'EXPIRED', label: 'منقضی‌شده' },
];
