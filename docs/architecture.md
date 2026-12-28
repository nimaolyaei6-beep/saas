# معماری پلتفرم SaaS مدیریت رویداد و فروش بلیت

## چرا این پروژه یک میکروسرویس واقعی است و نه یک مونولیت؟

در این پروژه از ساختار **Monorepo** مبتنی بر npm workspaces استفاده شده، اما **Monorepo به معنای Monolith نیست**:

| ویژگی | مونولیت (Monolith) | معماری این پروژه (Microservices) |
|---|---|---|
| اپلیکیشن و پردازش (Runtime) | یک اپلیکیشن NestJS واحد | اپلیکیشن‌های مستقل NestJS با `main.ts` و Process مجزا |
| بیلد و استقرار (Deploy) | دیپلوی واحد | هر سرویس `Dockerfile`، `package.json` و چرخه دیپلوی مستقل دارد |
| پایگاه داده | یک دیتابیس مشترک با Foreign Key بین ماژول‌ها | **Database per Service**: `identity_db` برای Identity، `event_db` برای Event Management و `ticketing_db` برای Ticketing |
| ارتباط بین سرویس‌ها | فراخوانی مستقیم در حافظه | REST داخلی (`x-internal-service-key` / `Authorization: Bearer`) یا پیام‌های RabbitMQ (`saas.events` با فیلد `data`) |
| تحمل خطا (Fault Isolation) | خطای یک ماژول کل سیستم را متوقف می‌کند | قطع بودن سرویس Identity یا Event Management باعث Fail-Closed شدن درخواست‌های وابسته (`503`) بدون نشت داده می‌شود |

## وضعیت پنج میکروسرویس پلتفرم

1. **Identity & Tenant Service** *(پیاده‌سازی‌شده)* — مالک `identity_db`، پورت `3001` (هاست DB: `5432`)
2. **Event Management Service** *(پیاده‌سازی‌شده)* — مالک `event_db`، پورت `3002` (هاست DB: `5433`)
3. **Ticketing Service** *(پیاده‌سازی‌شده)* — مالک `ticketing_db`، پورت `3003` (هاست DB: `5434`)
4. Audience & Marketing Service *(آینده)* — مالک `audience_db`
5. Notification Service *(آینده)* — مالک `notification_db`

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
