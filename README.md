# پلتفرم SaaS مدیریت رویداد و فروش بلیت (Microservices Monorepo)

این مخزن پیاده‌سازی Backend یک پلتفرم SaaS مدیریت رویداد و فروش بلیت بر پایه **معماری واقعی میکروسرویس (Microservices)** و **Database per Service** است. تا این مرحله سه میکروسرویس اصلی پیاده‌سازی شده‌اند:

1. **Identity & Tenant Service** *(پیاده‌سازی‌شده — پورت `3001`، دیتابیس `identity_db`)*
2. **Event Management Service** *(پیاده‌سازی‌شده — پورت `3002`، دیتابیس `event_db`)*
3. **Ticketing Service** *(پیاده‌سازی‌شده — پورت `3003`، دیتابیس `ticketing_db`)*
4. Audience & Marketing Service *(آینده)*
5. Notification Service *(آینده)*

> **Monorepo به معنای Monolith نیست:** هر میکروسرویس یک اپلیکیشن مستقل NestJS با Process، `Dockerfile`، `package.json`، Prisma schema و دیتابیس اختصاصی خودش است. هیچ فرانت‌اند یا API Gateway هنوز ایجاد نشده است و رابط‌های کاربری آینده پلتفرم **فارسی و راست‌به‌چپ (RTL)** خواهند بود.

---

## ۱. ساختار پروژه

```text
event-saas-backend/
├── apps/
│   ├── identity-service/           # پورت 3001 — مالک انحصاری identity_db
│   ├── event-management-service/   # پورت 3002 — مالک انحصاری event_db
│   └── ticketing-service/          # پورت 3003 — مالک انحصاری ticketing_db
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
```

- Identity Health / Swagger: `http://localhost:3001/health` | `http://localhost:3001/docs`
- Event Management Health / Swagger: `http://localhost:3002/health` | `http://localhost:3002/docs`
- Ticketing Health / Swagger: `http://localhost:3003/health` | `http://localhost:3003/docs`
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
- [مستندات پکیج قراردادها](./packages/messaging-contracts/README.md)
