# پلتفرم SaaS مدیریت رویداد و فروش بلیت — میکروسرویس Identity & Tenant Service

این مخزن پیاده‌سازی مرحله اول یک پلتفرم SaaS مدیریت رویداد و فروش بلیت بر پایه **معماری واقعی میکروسرویس (Microservices)** است. در این مرحله فقط میکروسرویس اول یعنی **Identity & Tenant Service** پیاده‌سازی شده است.

## ۱. معرفی پروژه و معماری میکروسرویس

این پروژه در قالب یک **Monorepo** مبتنی بر npm workspaces سازماندهی شده تا در آینده چهار میکروسرویس دیگر نیز به‌عنوان اپلیکیشن‌های کاملاً مستقل به پوشه `apps/` اضافه شوند:

1. **Identity & Tenant Service** *(پیاده‌سازی‌شده)*
2. Event Management Service *(آینده)*
3. Ticketing Service *(آینده)*
4. Audience & Marketing Service *(آینده)*
5. Notification Service *(آینده)*

**Monorepo به معنای Monolith نیست:**
- `identity-service` یک اپلیکیشن NestJS کاملاً مستقل با Process، `Dockerfile` و `package.json` جداگانه است.
- پایگاه داده `identity_db` منحصراً متعلق به این سرویس است.
- هیچ فرانت‌اند، API Gateway یا سرویس دیگری در این مرحله ساخته نشده است.
- رابط‌های کاربری آینده پلتفرم به‌صورت **فارسی و راست‌به‌چپ (RTL)** طراحی خواهند شد.

## ۲. مسئولیت‌های Identity & Tenant Service

- مدیریت حساب کاربری و احراز هویت با JWT و Argon2id
- مدیریت سازمان‌ها (Tenants) و اسلاگ یکتا (با پشتیبانی از نام‌های فارسی)
- مدیریت عضویت و نقش‌های سازمانی (`OWNER` یکتا و حداکثر یک `MANAGER`)
- مدیریت نقش مدیر کل پلتفرم (`PLATFORM_ADMIN`)
- مدیریت پلن‌های اشتراک (`plans`)
- مدیریت اشتراک‌ها و تاریخچه اشتراک سازمان‌ها (`subscriptions`) همراه با Job زمان‌بندی‌شده انقضا
- ارائه API داخلی (`x-internal-service-key`) برای سرویس‌های آینده

## ۳. ساختار پروژه

```text
event-saas-backend/
├── apps/
│   └── identity-service/
│       ├── src/
│       │   ├── auth/
│       │   ├── users/
│       │   ├── tenants/
│       │   ├── tenant-members/
│       │   ├── plans/
│       │   ├── subscriptions/
│       │   ├── internal/
│       │   ├── common/
│       │   ├── database/
│       │   ├── health/
│       │   ├── config/
│       │   ├── app.module.ts
│       │   └── main.ts
│       ├── prisma/
│       │   ├── schema.prisma
│       │   ├── seed.ts
│       │   └── migrations/
│       ├── prisma.config.ts
│       ├── generated/prisma/
│       ├── test/
│       ├── Dockerfile
│       └── package.json
├── packages/
│   └── messaging-contracts/
├── docs/
│   ├── architecture.md
│   └── rabbitmq-contract.md
├── docker-compose.yml
├── package.json
├── package-lock.json
├── .env.example
└── README.md
```

## ۴. تکنولوژی‌های استفاده‌شده

- **NestJS 12** و **TypeScript 5.9 (Strict Mode, ESM)**
- **Node.js 26 LTS** (در Dockerfile)
- **PostgreSQL 17** (دیتابیس اختصاصی `identity_db`)
- **Prisma ORM 7.10.1** با Driver Adapter رسمی `@prisma/adapter-pg` و `pg` و `prisma.config.ts`
- **RabbitMQ 4 (Management)** به‌عنوان broker مشترک آینده (Identity در زمان اجرا به آن وابسته نیست)
- **JWT** (`@nestjs/jwt`) و **Argon2id** (`argon2`)
- **Swagger / OpenAPI** (`@nestjs/swagger`)
- **class-validator / class-transformer** و **Zod 4**
- **Helmet**، **CORS** قابل تنظیم و **@nestjs/throttler** برای Rate Limiting
- **@nestjs/schedule** برای انقضای دوره‌ای اشتراک‌ها
- **Jest 30** و **Supertest**

## ۵. پیش‌نیازها

- Node.js >= 22 (پیشنهادی: Node.js 26 LTS)
- npm >= 10
- Docker و Docker Compose (برای اجرای کانتینری PostgreSQL، RabbitMQ و سرویس Identity)

## ۶. تنظیم متغیرهای محیطی (`.env`)

فایل `.env.example` را کپی کرده و مقادیر امن وارد کنید:

```bash
cp .env.example .env
```

برای تولید کلیدهای امن حداقل ۳۲ کاراکتری:

```bash
openssl rand -hex 32
```

مهم‌ترین متغیرها:
- `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `POSTGRES_PORT`
- `IDENTITY_DATABASE_URL`
- `RABBITMQ_DEFAULT_USER`, `RABBITMQ_DEFAULT_PASS`
- `JWT_SECRET`, `JWT_ACCESS_EXPIRES_MINUTES` (پیش‌فرض ۶۰ دقیقه)
- `INTERNAL_SERVICE_KEY`
- `DEFAULT_SUBSCRIPTION_DAYS` (پیش‌فرض ۳۰ روز)
- `PLATFORM_ADMIN_NAME`, `PLATFORM_ADMIN_PHONE`, `PLATFORM_ADMIN_PASSWORD`
- متغیرهای پلن‌های نمونه Seed (`SEED_PLAN_BASIC_*`, `SEED_PLAN_PRO_*`, `SEED_PLAN_ENTERPRISE_*`)

> هیچ رمز یا کلیدی به‌صورت پیش‌فرض یا hardcoded در کد وجود ندارد. اگر متغیرهای Seed تنظیم نشده باشند، رکورد ادمین یا پلن با مقادیر فرضی ایجاد نمی‌شود.

## ۷. اجرا با Docker Compose

```bash
docker compose up -d --build
```

سرویس `identity-service` منتظر healthy شدن `identity-postgres` می‌ماند (و به RabbitMQ وابسته نیست)، سپس مایگریشن‌های پروداکشن را با `prisma migrate deploy` اجرا کرده و روی پورت `3001` بالا می‌آید.

- Health Check: `http://localhost:3001/health`
- Swagger UI: `http://localhost:3001/docs`
- RabbitMQ Management UI: `http://localhost:15672`

برای اجرای Seed داخل کانتینر:

```bash
docker compose exec identity-service npm run db:seed:prod
```

## ۸. اجرای لوکال (توسعه)

```bash
# نصب وابستگی‌ها دقیقاً مطابق lockfile
npm ci

# بالا آوردن فقط زیرساخت دیتابیس و RabbitMQ
docker compose up -d identity-postgres rabbitmq

# تولید Prisma Client و اجرای مایگریشن‌ها
npm run prisma:generate
npm run prisma:migrate:deploy

# اجرای Seed ایمن و idempotent
npm run db:seed

# اجرای سرویس Identity در حالت توسعه
npm run dev
```

## ۹. مستندات Swagger

پس از راه‌اندازی سرویس (در صورت `SWAGGER_ENABLED=true`):

```text
http://localhost:3001/docs
```

## ۱۰. ورود مدیر کل پلتفرم (`PLATFORM_ADMIN`)

پس از تنظیم `PLATFORM_ADMIN_NAME`، `PLATFORM_ADMIN_PHONE` و `PLATFORM_ADMIN_PASSWORD` (حداقل ۱۲ کاراکتر) و اجرای Seed، می‌توانید با همان شماره تلفن و رمز عبور وارد شوید:

```bash
curl -X POST http://localhost:3001/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{
    "phone": "+989120000000",
    "password": "YOUR_STRONG_ADMIN_PASSWORD"
  }'
```

> اجرای مجدد Seed رمز عبور مدیر موجود را بازنویسی نمی‌کند.

## ۱۱. نمونه درخواست‌های مهم API

### ثبت‌نام کاربر عادی
```bash
curl -X POST http://localhost:3001/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{
    "fullName": "علی رضایی",
    "phone": "+989123456789",
    "email": "ali@example.com",
    "password": "StrongPassword!123"
  }'
```

### ایجاد سازمان (Tenant) با عضویت OWNER و اشتراک اولیه در یک تراکنش
```bash
curl -X POST http://localhost:3001/api/v1/tenants \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "موسسه رویداد تهران",
    "planId": "<ACTIVE_PLAN_UUID>"
  }'
```

### فراخوانی API داخلی توسط سرویس‌های آینده
```bash
curl -X POST http://localhost:3001/api/v1/internal/tenants/<TENANT_UUID>/context \
  -H "x-internal-service-key: <INTERNAL_SERVICE_KEY>" \
  -H "Content-Type: application/json" \
  -d '{
    "userId": "<USER_UUID>"
  }'
```

## ۱۲. اجرای تست‌ها

```bash
# بیلد پکیج قراردادها و سرویس Identity
npm run build

# تست‌های واحد (بدون نیاز به دیتابیس)
npm test

# تست‌های یکپارچه‌سازی و E2E روی PostgreSQL واقعی (فقط روی دیتابیس اختصاصی تست با پسوند _test)
# هشدار: تست‌های E2E تمام جداول سرویس Identity را با TRUNCATE پاک می‌کنند.
# هرگز این دستور را روی identity_db یا دیتابیس دارای داده واقعی اجرا نکنید.
# ابتدا دیتابیس خالی identity_db_test را بسازید و مایگریشن‌ها را روی آن اعمال کنید:
IDENTITY_DATABASE_URL="postgresql://identity_app:PASSWORD@localhost:5432/identity_db_test?schema=public" \
JWT_SECRET="your-test-jwt-secret-min-32-characters-long" \
INTERNAL_SERVICE_KEY="your-test-internal-service-key-min-32-chars" \
npm run prisma:migrate:deploy && \
IDENTITY_DATABASE_URL="postgresql://identity_app:PASSWORD@localhost:5432/identity_db_test?schema=public" \
JWT_SECRET="your-test-jwt-secret-min-32-characters-long" \
INTERNAL_SERVICE_KEY="your-test-internal-service-key-min-32-chars" \
npm run test:e2e
```

## ۱۳. اسناد تکمیلی

- [معماری میکروسرویس و مقایسه با مونولیت](./docs/architecture.md)
- [قرارداد پیام‌رسانی RabbitMQ](./docs/rabbitmq-contract.md)
- [مستندات پکیج قراردادها](./packages/messaging-contracts/README.md)
