# پلتفرم SaaS مدیریت رویداد و فروش بلیت (Microservices Monorepo)

این مخزن پیاده‌سازی Backend یک پلتفرم SaaS مدیریت رویداد و فروش بلیت بر پایه **معماری واقعی میکروسرویس (Microservices)** و **Database per Service** است. هر پنج میکروسرویس اصلی پلتفرم پیاده‌سازی شده‌اند:

1. **Identity & Tenant Service** *(پیاده‌سازی‌شده — پورت `3001`، دیتابیس `identity_db`)*
2. **Event Management Service** *(پیاده‌سازی‌شده — پورت `3002`، دیتابیس `event_db`)*
3. **Ticketing Service** *(پیاده‌سازی‌شده — پورت `3003`، دیتابیس `ticketing_db`)*
4. **Audience & Marketing Service** *(پیاده‌سازی‌شده — پورت `3004`، دیتابیس `audience_db`)*
5. **Notification Service** *(پیاده‌سازی‌شده — پورت `3005`، دیتابیس `notification_db`)*

> **Monorepo به معنای Monolith نیست:** هر میکروسرویس یک اپلیکیشن مستقل NestJS با Process، `Dockerfile`، `package.json`، Prisma schema و دیتابیس اختصاصی خودش است. هیچ فرانت‌اند یا API Gateway هنوز ایجاد نشده است و رابط‌های کاربری آینده پلتفرم **فارسی و راست‌به‌چپ (RTL)** خواهند بود.

---

## ۱. ساختار پروژه

```text
event-saas-backend/
├── apps/
│   ├── identity-service/           # پورت 3001 — مالک انحصاری identity_db
│   ├── event-management-service/   # پورت 3002 — مالک انحصاری event_db
│   ├── ticketing-service/          # پورت 3003 — مالک انحصاری ticketing_db
│   ├── audience-marketing-service/ # پورت 3004 — مالک انحصاری audience_db
│   └── notification-service/       # پورت 3005 — مالک انحصاری notification_db
├── packages/
│   └── messaging-contracts/        # قرارداد مشترک RabbitMQ (exchange: saas.events, فیلد data)
├── docs/
│   ├── architecture.md
│   └── rabbitmq-contract.md
├── docker-compose.yml
├── .dockerignore
├── .env.example
├── package.json
└── package-lock.json
```

---

## ۲. مسئولیت سرویس‌های پیاده‌سازی‌شده

### Identity & Tenant Service (`identity_db`، پورت `3001`)
- احراز هویت با JWT (`HS256`) و Argon2id، و ارائه `GET /api/v1/auth/me` (اعتبارسنجی زنده از دیتابیس)
- مدیریت کاربران، نقش سیستمی `PLATFORM_ADMIN`، سازمان‌ها (Tenants)، عضویت‌های `OWNER`/`MANAGER`، پلن‌ها و اشتراک‌ها
- API داخلی `POST /api/v1/internal/tenants/:tenantId/context` با هدر `x-internal-service-key`

### Event Management Service (`event_db`، پورت `3002`)
- **دقیقاً ۵ جدول اصلی:** `venues`، `seats`، `events`، `time_slots` و `sessions` (بدون هیچ Foreign Key بین‌سرویسی)
- **سالن‌ها و صندلی‌ها (`venues` / `seats`):** تفکیک سالن‌های کاتالوگ سیستمی و سالن‌های اختصاصی Tenant؛ ظرفیت مشتق از `seats` است.
- **سانس‌ها (`time_slots`):** اسلات‌های پیش‌فرض غیرهمپوشان با قید PostgreSQL `EXCLUDE USING gist`.
- **رویدادها و جلسات (`events` / `sessions`):** وضعیت مستقل Session (`SCHEDULED`/`CANCELLED`/`COMPLETED`) و محاسبه وضعیت تجمعی Event با `computeEventAggregateStatus`.
- **APIهای عمومی و داخلی:**
  - عمومی: `GET /api/v1/public/events`، `GET /api/v1/public/events/:eventId`، `GET /api/v1/public/events/:eventId/sessions` (فقط `PUBLISHED` / `SCHEDULED`)
  - داخلی: `GET /api/v1/internal/sessions/:sessionId/ticketing-context` با `x-internal-service-key`
- **یکپارچه‌سازی با Ticketing:** همگام‌سازی موجودی هنگام `publishEvent` و `createSession` روی رویداد `PUBLISHED` (با بازنشستگی ایمن در صورت Rollback)، بستن فروش هنگام `cancelEvent` / `cancelSession` / `completeSession`، و بازنشستگی ایمن هنگام حذف Session پیش‌نویس. `TICKETING_SERVICE_URL` الزامی است.

### Ticketing Service (`ticketing_db`، پورت `3003`)
- **دقیقاً ۴ جدول اصلی:** `session_seats`، `orders`، `order_items` و `payments` (بدون جدول Outbox مجزا و بدون Foreign Key بین‌سرویسی)
- **وضعیت صندلی سانس (`session_seats`):** صرفاً `AVAILABLE`، `RESERVED`، `SOLD` به همراه `reserved_order_id`، `reserved_until` و پرچم ماندگار `sales_closed`.
- **سفارش (`orders`):** وضعیت‌های `PENDING_PAYMENT`، `PAID`، `PAYMENT_FAILED`، `EXPIRED` با زمان انقضای دقیقاً ۱۰ دقیقه بر اساس ساعت PostgreSQL.
- **پرداخت (`payments`):** وضعیت‌های `PENDING`، `SUCCESS`، `FAILED`؛ ستون `order_id` غیر یکتا است (تاریخچه حفظ می‌شود و تلاش مجدد نیازمند سفارش جدید است). مبالغ به‌صورت `BIGINT` و رشته عددی دقیق ذخیره و ارسال می‌شوند.
- **انتشار RabbitMQ (`OrderPaid` v1):** ستون‌های Outbox مستقیم روی جدول `payments` قرار دارند؛ پیام با `ConfirmChannel`، تحویل ماندگار و `amount` به‌صورت رشته عددی روی `saas.events` با Routing Key برابر `ticketing.order.paid.v1` منتشر می‌شود.

### Audience & Marketing Service (`audience_db`، پورت `3004`)
- **دقیقاً ۶ جدول اصلی:** `audience_profiles`، `purchase_history`، `segments`، `campaigns`، `campaign_recipients` و `waitlist_entries`.
- **مصرف RabbitMQ:** مصرف مستقل `OrderPaid` v1 و `CampaignDeliveryResult` v1 (فقط `SUCCESS` / `FAILED`).
- **انتشار RabbitMQ:** انتشار `CampaignMessageRequested` v1 از طریق ستون‌های Outbox جدول `campaign_recipients`.

### Notification Service (`notification_db`، پورت `3005`)
- **دقیقاً ۲ جدول اصلی:** `notifications` و `delivery_attempts` (بدون جدول سوم، بدون Inbox/Outbox/Idempotency و بدون Foreign Key بین‌سرویسی).
- **Idempotency قطعی با UUIDv5:** شناسه‌های پایدار برای `OrderPaid`، اعلان کمپین و `CampaignDeliveryResult.messageId` با namespace ثابت `86000293-8ba7-45b2-b2f6-0090edffd437` و درج اتمی `INSERT ... ON CONFLICT DO NOTHING RETURNING`.
- **کانال‌ها:** فقط `IN_APP` و `SMS_MOCK` (شبیه‌سازی قطعی محلی بدون هیچ ارائه‌دهنده پیامک واقعی).
- **RabbitMQ:** مصرف مستقل `OrderPaid` v1 (`notification.order.paid.v1.queue`) و `CampaignMessageRequested` v1 (`notification.campaign.message-requested.v1.queue`) با DLX `notification.dlx`، retry محدود تا ۳ بار (`x-notification-retry-count`) و انتشار `CampaignDeliveryResult` v1 (`SUCCESS` / `FAILED`) با `ConfirmChannel`.
- **REST APIs:** لیست اعلان‌های درون‌برنامه‌ای مشتری، اعلان‌های خوانده‌نشده، علامت‌گذاری به‌عنوان خوانده‌شده (`PATCH /api/v1/notifications/:notificationId/read`) و مشاهده تاریخچه تلاش‌های تحویل گیرنده کمپین توسط `OWNER`/`MANAGER` فعال Tenant.

---

## ۳. تنظیمات محیطی (`.env`)

```bash
cp .env.example .env
```

هرگز فایل واقعی `.env` را در کنترل نسخه قرار ندهید و کلیدهای امن حداقل ۳۲ کاراکتری تولید کنید:

```bash
openssl rand -hex 32
```

پورت‌ها و متغیرهای کلیدی:
- **Identity:** `IDENTITY_PORT=3001`, `POSTGRES_PORT=5432`, `POSTGRES_DB=identity_db`, `IDENTITY_DATABASE_URL`, `JWT_SECRET`, `INTERNAL_SERVICE_KEY`
- **Event Management:** `EVENT_MANAGEMENT_PORT=3002`, `EVENT_POSTGRES_PORT=5433` (هاست) / `5432` (کانتینر), `EVENT_POSTGRES_DB=event_db`, `EVENT_DATABASE_URL`, `IDENTITY_SERVICE_URL=http://localhost:3001`, `TICKETING_SERVICE_URL=http://localhost:3003`, `SERVICE_HTTP_TIMEOUT_MS=5000`
- **Ticketing:** `TICKETING_PORT=3003`, `TICKETING_POSTGRES_PORT=5434` (هاست) / `5432` (کانتینر), `TICKETING_POSTGRES_DB=ticketing_db`, `TICKETING_DATABASE_URL`, `EVENT_MANAGEMENT_SERVICE_URL=http://localhost:3002`, `RABBITMQ_URL=amqp://...`
- **Audience & Marketing:** `AUDIENCE_PORT=3004`, `AUDIENCE_POSTGRES_PORT=5435` (هاست) / `5432` (کانتینر), `AUDIENCE_POSTGRES_DB=audience_db`, `AUDIENCE_DATABASE_URL`
- **Notification:** `NOTIFICATION_PORT=3005`, `NOTIFICATION_POSTGRES_PORT=5436` (هاست) / `5432` (کانتینر), `NOTIFICATION_POSTGRES_DB=notification_db`, `NOTIFICATION_POSTGRES_USER=notification_app`, `NOTIFICATION_DATABASE_URL`, `SMS_MOCK_SIMULATION_MODE=SUCCESS`, `NOTIFICATION_RABBITMQ_TEST_URL`

---

## ۴. اجرا با Docker Compose و لوکال

```bash
# اجرای کل پشته با Docker Compose
docker compose up -d --build

# یا اجرای لوکال (توسعه)
npm ci
docker compose up -d identity-postgres event-postgres ticketing-postgres rabbitmq

# Identity Service (پورت 3001 — npm run dev عمداً Identity را اجرا می‌کند)
npm run prisma:generate
npm run prisma:migrate:deploy
npm run db:seed
npm run dev

# Event Management Service (پورت 3002)
npm run prisma:generate:event
npm run prisma:migrate:deploy:event
npm run dev:event

# Ticketing Service (پورت 3003)
npm run prisma:generate:ticketing
npm run prisma:migrate:deploy:ticketing
npm run dev:ticketing

# Audience & Marketing Service (پورت 3004)
npm run prisma:generate:audience
npm run prisma:migrate:deploy:audience
npm run dev:audience

# Notification Service (پورت 3005)
npm run prisma:generate:notification
npm run prisma:migrate:deploy:notification
npm run dev:notification
```

- Identity Health / Swagger: `http://localhost:3001/health` | `http://localhost:3001/docs`
- Event Management Health / Swagger: `http://localhost:3002/health` | `http://localhost:3002/docs`
- Ticketing Health / Swagger: `http://localhost:3003/health` | `http://localhost:3003/docs`
- Audience & Marketing Health / Swagger: `http://localhost:3004/health` | `http://localhost:3004/docs`
- Notification Health / Swagger: `http://localhost:3005/health` | `http://localhost:3005/docs`
- RabbitMQ Management UI: `http://localhost:15672`

---

## ۵. تست‌ها و بررسی‌های پروژه

```bash
# بیلد و Typecheck همه سرویس‌ها
npm run build:all
npm run typecheck:all

# تست‌های واحد همه سرویس‌ها (بدون نیاز به دیتابیس)
npm run test:all

# تست‌های E2E سرویس Identity (فقط روی دیتابیس اختصاصی _test)
IDENTITY_DATABASE_URL="postgresql://identity_app:PASSWORD@localhost:5432/identity_db_test?schema=public" \
JWT_SECRET="your-test-jwt-secret-min-32-characters-long" \
INTERNAL_SERVICE_KEY="your-test-internal-service-key-min-32-chars" \
npm run prisma:migrate:deploy && npm run test:e2e

# تست‌های یکپارچه‌سازی هم‌زمانی PostgreSQL سرویس Event Management (فقط روی دیتابیس _test؛ با Ticketing شبیه‌سازی‌شده)
EVENT_DATABASE_URL="postgresql://event_app:PASSWORD@localhost:5433/event_db_test?schema=public" \
npm run prisma:migrate:deploy:event && \
EVENT_DATABASE_URL="postgresql://event_app:PASSWORD@localhost:5433/event_db_test?schema=public" \
npm run test:integration:event

# تست‌های یکپارچه‌سازی هم‌زمانی PostgreSQL سرویس Ticketing (فقط روی دیتابیس _test؛ با Event Management شبیه‌سازی‌شده)
TICKETING_DATABASE_URL="postgresql://ticketing_app:PASSWORD@localhost:5434/ticketing_db_test?schema=public" \
npm run prisma:migrate:deploy:ticketing && \
TICKETING_DATABASE_URL="postgresql://ticketing_app:PASSWORD@localhost:5434/ticketing_db_test?schema=public" \
npm run test:integration:ticketing

# تست‌های واقعی یکپارچه‌سازی HTTP بین‌سرویسی (نیازمند اجرای هر سه سرویس و RabbitMQ)
RUN_CROSS_SERVICE_INTEGRATION=true npm run test:integration:cross-service
```

---

## ۶. اسناد تکمیلی

- [راهنمای کامل تست و اجرای لوکال (ویندوز / PowerShell)](./docs/local-testing-guide.md)
- [معماری میکروسرویس، Saga دو‌فازی و الگوی قفل‌گذاری](./docs/architecture.md)
- [قرارداد پیام‌رسانی RabbitMQ](./docs/rabbitmq-contract.md)
- [مستندات سرویس Event Management](./apps/event-management-service/README.md)
- [مستندات سرویس Ticketing](./apps/ticketing-service/README.md)
- [مستندات سرویس Audience & Marketing](./apps/audience-marketing-service/README.md)
- [مستندات سرویس Notification](./apps/notification-service/README.md)
- [مستندات پکیج قراردادها](./packages/messaging-contracts/README.md)
