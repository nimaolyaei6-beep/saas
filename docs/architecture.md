# معماری پلتفرم SaaS مدیریت رویداد و فروش بلیت

## چرا این پروژه یک میکروسرویس واقعی است و نه یک مونولیت؟

در این پروژه از ساختار **Monorepo** استفاده شده تا مدیریت قراردادهای مشترک، Docker Compose و توسعه هماهنگ پنج سرویس ساده‌تر باشد؛ اما **Monorepo به معنای Monolith نیست**.

تفاوت‌های کلیدی با معماری مونولیت:

| ویژگی | مونولیت (Monolith) | معماری این پروژه (Microservices) |
|---|---|---|
| اپلیکیشن و پردازش (Runtime) | یک اپلیکیشن NestJS و یک Process واحد | پنج اپلیکیشن مستقل NestJS، هرکدام با `main.ts` و Process مجزا |
| بیلد و استقرار (Deploy) | همه‌چیز با هم بیلد و دیپلوی می‌شود | هر سرویس `Dockerfile`، `package.json` و چرخه دیپلوی مستقل دارد |
| پایگاه داده | یک دیتابیس مشترک با Foreign Key بین ماژول‌ها | **Database per Service**: `identity_db` منحصراً متعلق به Identity Service است |
| ارتباط بین سرویس‌ها | فراخوانی مستقیم سرویس‌ها/کلاس‌ها در حافظه | فقط از طریق قراردادهای مشخص: REST داخلی (`x-internal-service-key`) یا پیام‌های RabbitMQ |
| تحمل خطا (Fault Isolation) | خطای یک ماژول کل سیستم را متوقف می‌کند | قطع بودن RabbitMQ یا سرویس‌های دیگر روی HTTP API سرویس Identity اثر ندارد |

## پنج میکروسرویس برنامه‌ریزی‌شده

1. **Identity & Tenant Service** *(پیاده‌سازی‌شده در این مرحله)* — مالک `identity_db`، پورت `3001`
2. Event Management Service *(آینده)* — مالک `event_db`
3. Ticketing Service *(آینده)* — مالک `ticketing_db`
4. Audience & Marketing Service *(آینده)* — مالک `audience_db`
5. Notification Service *(آینده)* — مالک `notification_db`

## مرز مالکیت داده در Identity & Tenant Service

دیتابیس `identity_db` دقیقاً شامل پنج جدول کاربردی است:

- `users`
- `tenants`
- `tenant_members` (کلید اصلی ترکیبی `(tenant_id, user_id)` و Partial Unique Indexes برای یک `OWNER` و حداکثر یک `MANAGER`)
- `plans` (همراه با `CHECK` constraintهای غیرمنفی در سطح PostgreSQL)
- `subscriptions` (همراه با `CHECK` constraintها و Partial Unique Index برای یک اشتراک `ACTIVE` در هر Tenant)

هیچ میکروسرویس دیگری اجازه اتصال مستقیم به `identity_db` را ندارد. سرویس‌های آینده برای بررسی وضعیت سازمان، عضویت کاربر، نقش سازمانی و سقف‌های اشتراک، فقط از Endpoint داخلی زیر استفاده می‌کنند:

```http
POST /api/v1/internal/tenants/:tenantId/context
x-internal-service-key: <INTERNAL_SERVICE_KEY>
Content-Type: application/json

{
  "userId": "<user-uuid>"
}
```

## امنیت و چندمستأجری (Multi-Tenancy)

- احراز هویت با **JWT** و هش رمز عبور با **Argon2id**.
- در هر درخواست احراز هویت‌شده، وضعیت فعلی کاربر (`status`) و نقش سیستمی (`system_role`) مستقیماً از PostgreSQL استعلام می‌شود تا تعلیق کاربر فوراً اعمال شود و به claim قدیمی JWT اعتماد نشود.
- نقش سازمانی (`OWNER` / `MANAGER`) و وضعیت سازمان (`ACTIVE` / `SUSPENDED`) روی تمام Endpointهای tenant-scoped از دیتابیس خوانده می‌شوند.
- هیچ کاربری در ثبت‌نام عادی نمی‌تواند `PLATFORM_ADMIN` انتخاب کند.
- کلید سرویس داخلی با مقایسه timing-safe (`crypto.timingSafeEqual` روی SHA-256 digest) بررسی می‌شود و هرگز لاگ نمی‌شود.

## پیش‌نیازهای آینده (Frontend و API Gateway)

- API Gateway و Frontend در این مرحله ایجاد نشده‌اند.
- هنگام پیاده‌سازی Frontend در مراحل بعدی، تمام رابط کاربری، فرم‌ها، برچسب‌ها، ناوبری، خطاها و اعلان‌ها باید **فارسی و راست‌به‌چپ (RTL)** باشند.
