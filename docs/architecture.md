# معماری پلتفرم SaaS مدیریت رویداد و فروش بلیت

## چرا این پروژه یک میکروسرویس واقعی است و نه یک مونولیت؟

در این پروژه از ساختار **Monorepo** مبتنی بر npm workspaces استفاده شده، اما **Monorepo به معنای Monolith نیست**:

| ویژگی | مونولیت (Monolith) | معماری این پروژه (Microservices) |
|---|---|---|
| اپلیکیشن و پردازش (Runtime) | یک اپلیکیشن NestJS واحد | اپلیکیشن‌های مستقل NestJS با `main.ts` و Process مجزا |
| بیلد و استقرار (Deploy) | دیپلوی واحد | هر سرویس `Dockerfile`، `package.json` و چرخه دیپلوی مستقل دارد |
| پایگاه داده | یک دیتابیس مشترک با Foreign Key بین ماژول‌ها | **Database per Service**: `identity_db` برای Identity، `event_db` برای Event Management، `ticketing_db` برای Ticketing، `audience_db` برای Audience & Marketing و `notification_db` برای Notification |
| ارتباط بین سرویس‌ها | فراخوانی مستقیم در حافظه | REST داخلی (`x-internal-service-key` / `Authorization: Bearer`) یا پیام‌های RabbitMQ (`saas.events` با فیلد `data`) |
| تحمل خطا (Fault Isolation) | خطای یک ماژول کل سیستم را متوقف می‌کند | قطع بودن سرویس Identity یا Event Management باعث Fail-Closed شدن درخواست‌های وابسته (`503`) بدون نشت داده می‌شود |

## وضعیت پنج میکروسرویس پلتفرم

1. **Identity & Tenant Service** *(پیاده‌سازی‌شده)* — مالک `identity_db`، پورت `3001` (هاست DB: `5432`)
2. **Event Management Service** *(پیاده‌سازی‌شده)* — مالک `event_db`، پورت `3002` (هاست DB: `5433`)
3. **Ticketing Service** *(پیاده‌سازی‌شده)* — مالک `ticketing_db`، پورت `3003` (هاست DB: `5434`)
4. **Audience & Marketing Service** *(پیاده‌سازی‌شده)* — مالک `audience_db`، پورت `3004` (هاست DB: `5435`)
5. **Notification Service** *(پیاده‌سازی‌شده)* — مالک `notification_db`، پورت `3005` (هاست DB: `5436`)

---

## مرز مالکیت داده

### ۱. Identity & Tenant Service (`identity_db`)
شامل ۵ جدول: `users`، `tenants`، `tenant_members`، `plans` و `subscriptions`.
- `POST /api/v1/internal/tenants/:tenantId/context` (محافظت‌شده با `x-internal-service-key`) وضعیت سازمان، عضویت، نقش (`OWNER`/`MANAGER`)، وضعیت اشتراک و سقف `maxActiveEvents` را برمی‌گرداند.
- `GET /api/v1/auth/me` (محافظت‌شده با JWT) وضعیت زنده کاربر (`ACTIVE`/`SUSPENDED`) و نقش سیستمی فعلی (`USER`/`PLATFORM_ADMIN`) را مستقیم از PostgreSQL می‌خواند.

### ۲. Event Management Service (`event_db`)
شامل دقیقاً ۵ جدول بدون هیچ Foreign Key بین‌سرویسی:
- `venues`: سالن‌های کاتالوگ سیستمی (`is_catalog=true, tenant_id=NULL`) و سالن‌های اختصاصی Tenant (`is_catalog=false, tenant_id NOT NULL`). ظرفیت سالن مشتق از `seats` است.
- `seats`: صندلی‌های فیزیکی سالن با قید یکتایی `(venue_id, row_label, seat_number)`. بدون وضعیت موجودی/بلاک.
- `events`: اطلاعات پایه رویداد، وضعیت تجمعی (`DRAFT`, `PUBLISHED`, `CANCELLED`, `COMPLETED`) و ستون‌های فنی هماهنگ‌سازی (`pending_operation`، `pending_operation_at`، `pending_operation_attempts`، `pending_operation_next_retry_at`، `pending_operation_last_error`).
- `time_slots`: اسلات‌های پیش‌فرض سیستمی با قید `EXCLUDE USING gist` (`time_slots_no_active_overlap_excl`) روی رنج‌های فعال `[starts_at, ends_at)`. ۴ اسلات اولیه: `14:00–16:00`, `16:00–18:00`, `18:00–20:00`, `20:00–22:00`.
- `sessions`: رکوردهای مستقل هر سانس با `ticket_price` از نوع `BIGINT` (سریال‌شده به‌شکل رشته عددی)، وضعیت مستقل (`SCHEDULED`, `CANCELLED`, `COMPLETED`)، ستون‌های فنی هماهنگ‌سازی (`pending_operation` و ...)، و قیدهای یکتایی `(event_id, session_date, time_slot_id)` و `(venue_id, session_date, time_slot_id)`.

### ۳. Ticketing Service (`ticketing_db`)
شامل دقیقاً ۴ جدول بدون جدول Outbox مجزا و بدون هیچ Foreign Key بین‌سرویسی:
- `session_seats`: موجودی صندلی به ازای هر سانس با snapshot ردیف/شماره، وضعیت‌های مجاز `AVAILABLE`/`RESERVED`/`SOLD`، مرجع رزرو `reserved_order_id` + `reserved_until`، و پرچم ماندگار `sales_closed`.
- `orders`: سفارش مشتری با snapshot رویداد، `total_amount` از نوع `BIGINT` (رشته عددی دقیق)، وضعیت‌های `PENDING_PAYMENT`/`PAID`/`PAYMENT_FAILED`/`EXPIRED` و انقضای ۱۰ دقیقه‌ای بر اساس ساعت PostgreSQL.
- `order_items`: اقلام سفارش با `unit_price BIGINT >= 0` و قید یکتایی `(order_id, session_seat_id)`.
- `payments`: تاریخچه پرداخت‌ها (`order_id` غیر یکتا) با وضعیت‌های `PENDING`/`SUCCESS`/`FAILED` و ستون‌های Outbox جهت انتشار مطمئن `OrderPaid` v1 روی RabbitMQ (`saas.events` → `ticketing.order.paid.v1.queue` با `mandatory: true`).

قفل‌گذاری Ticketing با `SELECT pg_advisory_xact_lock(hashtextextended(sessionId, 2))::text AS locked` به ترتیب صعودی UUID انجام می‌شود.

### ۴. Audience & Marketing Service (`audience_db`)
شامل دقیقاً ۶ جدول بدون هیچ Foreign Key بین‌سرویسی:
- `audience_profiles`: تجمیع آمار مشتری به ازای هر Tenant (`UNIQUE(tenant_id, user_id)`) شامل `first_purchase_at`، `last_purchase_at`، `purchase_count` و `total_spent NUMERIC(38, 0)`.
- `purchase_history`: تاریخچه سفارش‌های موفق دریافت‌شده از `OrderPaid` (`UNIQUE(order_id)`). ستون `event_title` به‌صورت عمدی به‌عنوان snapshot تاریخی عنوان رویداد در لحظه خرید حفظ می‌شود تا در صورت تغییر عنوان رویداد در آینده، سوابق خرید مشتری معتبر باقی بماند.
- `segments`: سگمنت‌های مشتری مخصوص هر Tenant (`UNIQUE(tenant_id, name)`). در حال حاضر فقط عملیات CRUD پیاده‌سازی شده است و قابلیت **Segment Preview پیاده‌سازی نشده است**.
- `campaigns`: کمپین‌های بازاریابی Tenant در کانال‌های `IN_APP` و `SMS_MOCK` (صرفاً mock/demo؛ بدون ارسال پیامک واقعی). وضعیت‌های تجمعی: `PROCESSING`، `COMPLETED`، `COMPLETED_WITH_ERRORS`.
- `campaign_recipients`: snapshot گیرندگان کمپین (`PRIMARY KEY(campaign_id, user_id)`) همراه با ستون‌های Outbox برای انتشار مطمئن `CampaignMessageRequested` v1 (با `request_message_id` پایدار) و ستون‌های idempotency برای نتیجه نهایی `CampaignDeliveryResult` v1 (`SUCCESS` / `FAILED`).
- `waitlist_entries`: ثبت صرفاً علاقه‌مندی مشتری برای سانس‌های تماماً فروخته‌شده (`PRIMARY KEY(session_id, user_id)`). تخصیص خودکار بلیت، خرید خودکار یا ارسال اعلان خودکار هنگام آزاد شدن صندلی پیاده‌سازی نشده است.

یکپارچه‌سازی‌های سرویس ۴:
- **REST داخلی با Identity:** بررسی عضویت/نقش (`OWNER`/`MANAGER`)، وضعیت اشتراک و سقف `maxCampaignsPerMonth` (مقدار `0` یعنی صفر کمپین مجاز؛ همراه با advisory lock به ازای `(tenantId, UTC YYYY-MM)`).
- **REST داخلی با Event Management:** بررسی وضعیت انتشار، برنامه‌ریزی و `salesEligible` سانس در Waitlist و مالکیت Tenant برای مشاهده لیست انتظار.
- **REST داخلی با Ticketing:** بررسی دقیق موجودی صندلی‌های سانس برای تایید وضعیت تماماً فروخته‌شده (`sold-out`) پیش از ثبت Waitlist.
- **RabbitMQ (مصرف):** صف‌های ماندگار اختصاصی `audience.order.paid.v1.queue` (کلید `ticketing.order.paid.v1`) و `audience.campaign.delivery-result.v1.queue` (کلید `notification.campaign.delivery-result.v1`) با `ConfirmChannel` برای انتشار مطمئن retry، DLX `audience.dlx` و DLQهای اختصاصی.
- **RabbitMQ (انتشار):** انتشار `CampaignMessageRequested` v1 (کلید `audience.campaign.message-requested.v1`) با `ConfirmChannel`، `persistent: true` و `mandatory: true` برای سرویس **Notification Service**.

APIهای REST سرویس ۴ (`/api/v1`):
- CRM: `GET /tenants/:tenantId/audience/customers`، `/:userId`، `/:userId/purchases`
- Segments (CRUD فقط — بدون Preview): `GET/POST /tenants/:tenantId/segments`، `PATCH/DELETE /tenants/:tenantId/segments/:segmentId`
- Campaigns: `GET/POST /tenants/:tenantId/campaigns`، `GET /:campaignId`، `GET /:campaignId/recipients`
- Waitlist (مشتری): `POST/DELETE /sessions/:sessionId/waitlist`
- Waitlist (برگزارکننده): `GET /tenants/:tenantId/sessions/:sessionId/waitlist`
- Health: `GET /health`

### ۵. Notification Service (`notification_db`، پورت `3005`)
میکروسرویس مستقل NestJS برای اعلان‌های درون‌برنامه‌ای (`IN_APP`)، شبیه‌سازی محلی پیامک (`SMS_MOCK`) و نگهداری تاریخچه تلاش‌های تحویل. این سرویس با **Audience & Marketing Service** کاملاً مستقل است و دیتابیس جداگانه دارد.

شامل دقیقاً **۲ جدول اصلی** (بدون Inbox، Outbox، Idempotency یا هیچ جدول سوم دیگری):
- `notifications`: `id` (UUID)، `tenant_id` (UUID nullable)، `recipient_user_id` (UUID)، `title` (`VARCHAR(255)`)، `message` (`TEXT`)، `channel` (`IN_APP` | `SMS_MOCK`)، `status` (`PENDING` | `SUCCESS` | `FAILED`)، `created_at` و `read_at` (nullable با قید `CHECK` که `read_at` برای `SMS_MOCK` همیشه `NULL` بماند).
- `delivery_attempts`: `id` (UUID)، `notification_id` (Foreign Key به `notifications` بدون قید `UNIQUE`)، `status` (`SUCCESS` | `FAILED`)، `attempted_at` و `result_message`.

یکپارچه‌سازی‌ها و رفتار کلیدی سرویس ۵:
- **Idempotency قطعی با UUIDv5:** با namespace ثابت `86000293-8ba7-45b2-b2f6-0090edffd437`:
  - `OrderPaid`: `order-paid:v1:{tenantId}:{orderId}`
  - اعلان کمپین: `campaign-notification:v1:{tenantId}:{campaignId}:{recipientUserId}`
  - شناسه پیام خروجی `CampaignDeliveryResult`: `campaign-delivery-result:v1:{tenantId}:{campaignId}:{recipientUserId}`
  - درج اتمی با `INSERT ... ON CONFLICT ("id") DO NOTHING RETURNING "id"` و بررسی تطابق فیلدهای تغییرناپذیر در تحویل‌های تکراری.
- **RabbitMQ (مصرف):** صف‌های ماندگار اختصاصی `notification.order.paid.v1.queue` (کلید `ticketing.order.paid.v1`) و `notification.campaign.message-requested.v1.queue` (کلید `audience.campaign.message-requested.v1`)، با DLX اختصاصی `notification.dlx`، retry محدود تا ۳ بار (`x-notification-retry-count`) و `ConfirmChannel`.
- **RabbitMQ (انتشار):** انتشار `CampaignDeliveryResult` v1 (کلید `notification.campaign.delivery-result.v1`) فقط با وضعیت نهایی `SUCCESS` یا `FAILED`، `producer = notification-service`، `persistent: true`، `mandatory: true` و بازسازی بدون تکرار ارسال در صورت خطای انتشار پس از commit.
- **REST داخلی با Identity:** تایید HS256 JWT همراه با فراخوانی زنده `GET /api/v1/auth/me` و بررسی نقش `OWNER`/`MANAGER` از `POST /api/v1/internal/tenants/:tenantId/context` (هر دو Fail-Closed).
- **SMS_MOCK:** صرفاً شبیه‌سازی قطعی و محلی با `SMS_MOCK_SIMULATION_MODE` (`SUCCESS` | `FAIL_ALWAYS` | `FAIL_FIRST_TWO_THEN_SUCCESS`) و حداکثر ۳ تلاش کل؛ بدون هیچ اتصال به سرویس پیامک واقعی، بله، ایمیل یا Push.

APIهای REST سرویس ۵ (`/api/v1`):
- مشتری: `GET /notifications`، `GET /notifications/unread`، `PATCH /notifications/:notificationId/read` (فقط `IN_APP` کاربر احراز هویت‌شده؛ حفظ `read_at` اولیه؛ پشتیبانی از UUIDv5)
- برگزارکننده: `GET /tenants/:tenantId/campaigns/:campaignId/recipients/:recipientUserId/delivery-attempts` (فقط `OWNER`/`MANAGER` فعال Tenant)
- Health: `GET /health`

موارد پیاده‌سازی‌نشده: API Gateway، Frontend، ارسال واقعی پیامک/ایمیل/Push و یکپارچه‌سازی با سرویس‌های پیام‌رسان خارجی.

---

## قابلیت اطمینان بین‌سرویسی (Two-Phase Durable Sagas)

- هیچ فراخوانی HTTP بین‌سرویسی داخل تراکنش باز PostgreSQL انجام نمی‌شود.
- `publishEvent`، `cancelEvent`، `createSession` (روی رویداد `PUBLISHED`)، `cancelSession` و `completeSession` با ذخیره `pending_operation` و زمان اجاره (`lease`) اجرا می‌شوند؛ `LifecycleReconciliationService` عملیات‌های معلق را به‌صورت دوره‌ای بازیابی و تکمیل می‌کند.
- پاسخ‌های `syncSessionInventory` و `closeSessionSales` به‌صورت کامل بررسی می‌شوند؛ هر پاسخ `CLOSED_SKIPPED` یا ناقص رد می‌شود تا رویداد/سانس روی موجودی بسته منتشر نشود.
- در `ticketing-context` فیلدهای `eventPendingOperation`، `sessionPendingOperation` و `salesEligible` ارسال می‌شوند و Ticketing در وضعیت‌های معلق به‌صورت **Fail-Closed** فروش و پرداخت را مسدود می‌کند.
- سقف‌های هم‌تراز: حداکثر `5,000` صندلی/سانس، حداکثر `200` سانس/بچ و حداکثر `50,000` صندلی/بچ؛ سقف بدنه JSON برابر `2mb` در Event Management و `10mb` در Ticketing (خطای `413 PAYLOAD_TOO_LARGE`).

---

## چرخه عمر مستقل Session و وضعیت تجمعی Event

- هر تغییر عملیاتی Session (`SCHEDULED → CANCELLED` یا `SCHEDULED → COMPLETED`) فقط وضعیت همان Session را عوض می‌کند و روی دیگر Sessionها اثری ندارد.
- عملیات‌های عملیاتی Session روی Event در وضعیت `DRAFT` مجاز نیستند.
- محاسبه وضعیت تجمعی Event از طریق یک قانون واحد (`computeEventAggregateStatus`) انجام می‌شود:
  1. حداقل یک `SCHEDULED` باقی مانده باشد → `PUBLISHED`
  2. هیچ `SCHEDULED` باقی نمانده و همه `CANCELLED` باشند → `CANCELLED`
  3. هیچ `SCHEDULED` باقی نمانده و حداقل یک `COMPLETED` وجود داشته باشد → `COMPLETED`
- `cancelEvent` فقط Sessionهای `SCHEDULED` را به `CANCELLED` تبدیل می‌کند، Sessionهای `COMPLETED`/`CANCELLED` قبلی را حفظ می‌کند و وضعیت نهایی Event را با همین قانون واحد محاسبه می‌کند.
- `completeEvent` در حالتی که رویداد به‌صورت معتبر قبلاً به `COMPLETED` رسیده باشد **Idempotent** است و `200 OK` برمی‌گرداند.
- سیاست ایجاد Session جدید روی Event در وضعیت `PUBLISHED` حفظ شده است؛ ویرایش/حذف Sessionهای غیر-`DRAFT` مسدود است.

---

## ترتیب قفل‌گذاری (Lock Ordering) در Event Management

برای جلوگیری از race condition و deadlock، تمام تراکنش‌های چندمنبعی یک ترتیب قفل ثابت را رعایت می‌کنند:

1. **Tenant Advisory Lock** (`SELECT pg_advisory_xact_lock(hashtextextended(tenantId, 1))::text AS locked` از طریق `$queryRaw`) — منحصراً در `publishEvent` برای اعمال اتمیک سقف `maxActiveEvents` (شامل رویدادهای `PUBLISHED` و پیش‌نویس‌های با `pending_operation = 'PUBLISH'`).
2. **Event Row** (`SELECT ... FROM events WHERE id = ... AND tenant_id = ... FOR UPDATE`) — در تمام عملیات‌های تغییر Event و تمام عملیات‌های ایجاد/ویرایش/حذف/انتقال Session.
3. **Venue Row(s)** (`FOR UPDATE` به‌ترتیب صعودی UUID در عملیات چندسالنه) — برای هم‌گام‌سازی ویرایش سالن/صندلی و ایجاد/ویرایش Session.
4. **TimeSlot Row(s)** (`FOR UPDATE` به‌ترتیب صعودی UUID در عملیات چنداسلتی) — برای هم‌گام‌سازی ویرایش/غیرفعال‌سازی/حذف TimeSlot و ایجاد/ویرایش Session.
5. **Session Row** (`FOR UPDATE`) — پیش از ویرایش، حذف یا تغییر وضعیت Session.

عملیات‌های مستقل روی Venue فقط Venue را قفل می‌کنند (و هرگز Event/TimeSlot را قفل نمی‌کنند)، و عملیات‌های مستقل روی TimeSlot فقط TimeSlot را قفل می‌کنند (و هرگز Event/Venue را قفل نمی‌کنند).

---

## امنیت و چندمستأجری

- احراز هویت با **JWT (`HS256`)** و هش رمز عبور در Identity با **Argon2id**.
- در Event Management و Ticketing:
  - مسیرهای Tenant-scoped با `TenantAccessGuard` وضعیت `ACTIVE` بودن Tenant، عضویت کاربر و نقش `OWNER`/`MANAGER` را از `POST /api/v1/internal/tenants/:tenantId/context` بررسی می‌کنند (Fail-Closed با `503`).
  - بررسی تجاری `subscriptionStatus === ACTIVE` و سقف پویای `maxActiveEvents` به‌صورت جداگانه در `EventsService.publishEvent` اعمال می‌شود تا سازمان‌هایی که اشتراکشان منقضی شده همچنان بتوانند مدیریت/لغو/گزارش‌گیری روی داده‌های خود را انجام دهند.
  - مسیرهای مدیریتی `PLATFORM_ADMIN` با `SystemRolesGuard` به‌صورت زنده وضعیت و نقش فعلی کاربر را از `GET /api/v1/auth/me` سرویس Identity بررسی می‌کنند (بدون کش، Fail-Closed با `503`، عدم لاگ کردن توکن‌ها).
- کلید سرویس داخلی با مقایسه timing-safe بررسی می‌شود و در هیچ لاگ یا پاسخی افشا نمی‌گردد.
- API Gateway و Frontend هنوز پیاده‌سازی نشده‌اند.
