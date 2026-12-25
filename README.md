# پلتفرم SaaS مدیریت رویداد و فروش بلیت (Microservices Monorepo)

این مخزن پیاده‌سازی Backend یک پلتفرم SaaS مدیریت رویداد و فروش بلیت بر پایه **معماری واقعی میکروسرویس (Microservices)** و **Database per Service** است. تا این مرحله دو میکروسرویس اول پیاده‌سازی شده‌اند:

1. **Identity & Tenant Service** *(پیاده‌سازی‌شده — پورت `3001`، دیتابیس `identity_db`)*
2. **Event Management Service** *(پیاده‌سازی‌شده — Phase 2 — پورت `3002`، دیتابیس `event_db`)*
3. Ticketing Service *(آینده — هنوز پیاده‌سازی نشده است)*
4. Audience & Marketing Service *(آینده)*
5. Notification Service *(آینده)*

> **Monorepo به معنای Monolith نیست:** هر میکروسرویس یک اپلیکیشن مستقل NestJS با Process، `Dockerfile`، `package.json`، Prisma schema و دیتابیس اختصاصی خودش است. هیچ فرانت‌اند یا API Gateway هنوز ایجاد نشده است و رابط‌های کاربری آینده پلتفرم **فارسی و راست‌به‌چپ (RTL)** خواهند بود.

---

## ۱. ساختار پروژه

```text
event-saas-backend/
├── apps/
│   ├── identity-service/           # پورت 3001 — مالک انحصاری identity_db
│   └── event-management-service/   # پورت 3002 — مالک انحصاری event_db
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
- **سالن‌ها و صندلی‌ها (`venues` / `seats`):**
  - تفکیک سالن‌های کاتالوگ سیستمی (`is_catalog = true, tenant_id = NULL` — فقط مدیریت‌شده توسط `PLATFORM_ADMIN`) و سالن‌های اختصاصی Tenant (`is_catalog = false, tenant_id NOT NULL`).
  - ظرفیت سالن از تعداد صندلی‌ها مشتق می‌شود (فیلد ذخیره شده ندارد). ویرایش/آرشیو/جایگزینی صندلی در صورت وجود سانس `SCHEDULED` مسدود می‌شود.
- **سانس‌ها (`time_slots`):**
  - اسلات‌های پیش‌فرض غیرهمپوشان سیستمی با Seed ایدمپوتنت: `14:00–16:00`، `16:00–18:00`، `18:00–20:00` و `20:00–22:00`.
  - محافظت در سطح PostgreSQL با قید `EXCLUDE USING gist` (`time_slots_no_active_overlap_excl`).
- **رویدادها و جلسات (`events` / `sessions`):**
  - هر Session رکورد مستقل با وضعیت مستقل خودش است (`SCHEDULED` / `CANCELLED` / `COMPLETED`).
  - وضعیت تجمعی Event (`DRAFT` / `PUBLISHED` / `CANCELLED` / `COMPLETED`) از روی وضعیت همه Sessionهای آن محاسبه می‌شود:
    - در صورت باقی ماندن حداقل یک `SCHEDULED` → `PUBLISHED`
    - اگر هیچ `SCHEDULED` نمانده و همه `CANCELLED` باشند → `CANCELLED`
    - اگر هیچ `SCHEDULED` نمانده و حداقل یک `COMPLETED` وجود داشته باشد → `COMPLETED`
  - برای دریافت وضعیت مستقل هر Session از `GET /api/v1/tenants/:tenantId/events/:eventId/sessions` استفاده کنید.
  - `ticketPrice` به‌صورت `BIGINT` ذخیره و در JSON به‌شکل رشته عددی (decimal string) برگردانده می‌شود.
  - سیاست فعلی ایجاد Session جدید روی Event در وضعیت `PUBLISHED` حفظ شده است؛ اما ویرایش یا حذف Sessionهای غیر-`DRAFT` مسدود است.
- **امنیت و احراز هویت زنده:**
  - دسترسی عملیات‌های Tenant از طریق `POST /api/v1/internal/tenants/:tenantId/context` بررسی می‌شود (Fail-Closed با `503`).
  - عملیات‌های `PLATFORM_ADMIN` روی کاتالوگ سالن و اسلات‌های زمانی در هر درخواست به‌صورت زنده از طریق `GET /api/v1/auth/me` سرویس Identity بررسی می‌شوند.
- **محدوده Ticketing (پیاده‌سازی‌نشده):**
  - جدول و APIهای `SessionSeats`، وضعیت‌های `AVAILABLE`/`HELD`/`SOLD`/`BLOCKED`، نگهداری موقت ۱۰ دقیقه‌ای، سفارش، پرداخت و استرداد وجه متعلق به **Ticketing Service** آینده است و در این سرویس پیاده‌سازی نشده‌اند.
  - لغو Event در Event Management به‌معنای لغو رزرو یا بازپرداخت وجه در Ticketing نیست.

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
- **Event Management:** `EVENT_MANAGEMENT_PORT=3002`, `EVENT_POSTGRES_PORT=5433` (هاست) / `5432` (کانتینر), `EVENT_POSTGRES_DB=event_db`, `EVENT_DATABASE_URL`, `IDENTITY_SERVICE_URL=http://localhost:3001` (داخل Docker: `http://identity-service:3001`), `SERVICE_HTTP_TIMEOUT_MS=5000`, `TICKETING_SERVICE_URL=` (اختیاری و خالی)

---

## ۴. اجرا با Docker Compose و لوکال

```bash
# اجرای کل پشته با Docker Compose
docker compose up -d --build

# یا اجرای لوکال (توسعه)
npm ci
docker compose up -d identity-postgres event-postgres rabbitmq

# Identity Service (پورت 3001 — npm run dev عمداً Identity را اجرا می‌کند)
npm run prisma:generate
npm run prisma:migrate:deploy
npm run db:seed
npm run dev

# Event Management Service (پورت 3002)
npm run prisma:generate:event
npm run prisma:migrate:deploy:event
npm run dev:event
```

- Identity Health / Swagger: `http://localhost:3001/health` | `http://localhost:3001/docs`
- Event Management Health / Swagger: `http://localhost:3002/health` | `http://localhost:3002/docs`
- RabbitMQ Management UI: `http://localhost:15672`

---

## ۵. تست‌ها و بررسی‌های پروژه

```bash
# بیلد و Typecheck
npm run build:contracts
npm run build
npm run build:event
npm run lint
npm run lint:event

# تست‌های واحد (بدون نیاز به دیتابیس)
npm test
npm run test:event

# تست‌های E2E سرویس Identity (فقط روی دیتابیس اختصاصی _test)
IDENTITY_DATABASE_URL="postgresql://identity_app:PASSWORD@localhost:5432/identity_db_test?schema=public" \
JWT_SECRET="your-test-jwt-secret-min-32-characters-long" \
INTERNAL_SERVICE_KEY="your-test-internal-service-key-min-32-chars" \
npm run prisma:migrate:deploy && npm run test:e2e

# تست‌های یکپارچه‌سازی هم‌زمانی PostgreSQL سرویس Event Management (فقط روی دیتابیس _test)
EVENT_DATABASE_URL="postgresql://event_app:PASSWORD@localhost:5433/event_db_test?schema=public" \
npm run prisma:migrate:deploy:event && \
EVENT_DATABASE_URL="postgresql://event_app:PASSWORD@localhost:5433/event_db_test?schema=public" \
npm --workspace=@event-saas/event-management-service run test:integration
```

---

## ۶. اسناد تکمیلی

- [معماری میکروسرویس و الگوی قفل‌گذاری](./docs/architecture.md)
- [قرارداد پیام‌رسانی RabbitMQ](./docs/rabbitmq-contract.md)
- [مستندات سرویس Event Management](./apps/event-management-service/README.md)
- [مستندات پکیج قراردادها](./packages/messaging-contracts/README.md)
