# قرارداد پیام‌رسانی RabbitMQ (`saas.events`)

این سند قرارداد مشترک پیام‌رسانی ناهمزمان (Asynchronous) بین میکروسرویس‌های پلتفرم Event SaaS را تعریف می‌کند. پیاده‌سازی TypeScript و Zod در پکیج `@event-saas/messaging-contracts` قرار دارد.

> **توجه:** میکروسرویس **Identity & Tenant Service** در این مرحله نیازی به انتشار یا مصرف هیچ‌یک از این سه پیام ندارد و در زمان اجرا به در دسترس بودن RabbitMQ وابسته نیست.

## تنظیمات Exchange

- نام Exchange: `saas.events`
- نوع Exchange: `topic` (با `durable: true`)
- فرمت بدنه: JSON با کدگذاری `UTF-8` و تحویل ماندگار (`persistent: true`)
- الگوی Routing Key: `<producer>.<entity>.<action>.v1`

## ساختار Envelope مشترک

تمامی پیام‌ها باید از ساختار زیر پیروی کنند:

```json
{
  "messageId": "unique-uuid",
  "messageType": "OrderPaid",
  "version": 1,
  "occurredAt": "2026-12-23T12:00:00Z",
  "producer": "ticketing-service",
  "correlationId": "optional-id",
  "tenantId": "tenant-uuid",
  "data": {}
}
```

- `messageId`: شناسه یکتای UUID برای تضمین Idempotency در Consumerها.
- `messageType`: نام دقیق رویداد (`OrderPaid` | `CampaignMessageRequested` | `CampaignDeliveryResult`).
- `version`: نسخه قرارداد (`1`).
- `occurredAt`: زمان وقوع رویداد با فرمت UTC ISO-8601.
- `producer`: نام سرویس تولیدکننده.
- `correlationId`: شناسه اختیاری برای ردیابی زنجیره درخواست‌ها.
- `tenantId`: شناسه UUID سازمان (هرگز نباید داخل `data` تکرار شود).
- `data`: بار داده اختصاصی هر پیام.

---

## ۱. `OrderPaid`

- **Producer:** `ticketing-service`
- **Consumers:** `audience-service`, `notification-service`
- **Routing Key:** `ticketing.order.paid.v1`
- **فیلدهای `data`:**
  - `orderId` (UUID)
  - `userId` (UUID)
  - `sessionId` (UUID)
  - `eventId` (UUID)
  - `eventTitle` (string)
  - `eventCategory` (string)
  - `amount` (non-negative integer decimal string <= `9223372036854775807`)
  - `paidAt` (UTC ISO-8601 string)

*(فیلد `tenantId` فقط در Envelope است و داخل `data` تکرار نمی‌شود. منتشرکننده `ticketing-service` از ستون‌های Outbox جدول `payments`، `ConfirmChannel` با `confirmTimeout = 10s`، پرچم‌های `persistent: true` و `mandatory: true`، و ردیابی `basic.return` بر اساس `messageId` استفاده می‌کند.)*

### توپولوژی ماندگار `OrderPaid` v1
- **Exchange:** `saas.events` (`topic`, `durable: true`)
- **Queue نگهداری ماندگار:** `ticketing.order.paid.v1.queue` (`durable: true`)
- **Binding:** `saas.events` → `ticketing.order.paid.v1.queue` با Routing Key دقیق `ticketing.order.paid.v1`
- تا پیش از راه‌اندازی Consumerهای آینده (`audience-service` و `notification-service`)، این صف پیام‌های منتشرشده را به‌صورت ماندگار نگه می‌دارد تا هیچ پیامی به‌دلیل `NO_ROUTE` گم نشود.
- ستون `order_paid_published_at` **فقط** زمانی پر می‌شود که هم ACK بروکر دریافت شده باشد و هم پیام با `basic.return` برنگشته باشد.

## ۲. `CampaignMessageRequested`

- **Producer:** `audience-service`
- **Consumer:** `notification-service`
- **Routing Key:** `audience.campaign.message-requested.v1`
- **فیلدهای `data`:**
  - `campaignId` (UUID)
  - `recipientUserId` (UUID)
  - `channel` (`EMAIL` | `SMS` | `SMS_MOCK` | `PUSH` | `IN_APP`)
  - `title` (string)
  - `message` (string)

سرویس Audience به ازای هر گیرنده کمپین یک پیام مجزا تولید می‌کند تا وضعیت تحویل هر گیرنده مستقل قابل پیگیری باشد.

## ۳. `CampaignDeliveryResult`

- **Producer:** `notification-service`
- **Consumer:** `audience-service`
- **Routing Key:** `notification.campaign.delivery-result.v1`
- **فیلدهای `data`:**
  - `campaignId` (UUID)
  - `recipientUserId` (UUID)
  - `status` (`SENT` | `DELIVERED` | `SUCCESS` | `FAILED` — سرویس Audience فقط وضعیت‌های نهایی `SUCCESS` و `FAILED` را می‌پذیرد)
  - `attemptedAt` (UTC ISO-8601 string)
  - `errorMessage` (string، اختیاری)

---

## الزامات Queue و Consumerها

- هر Consumer باید یک **Queue ماندگار (`durable: true`) اختصاصی** برای خود تعریف کند و به `saas.events` با Routing Key مورد نیاز Bind شود.
- تأیید پیام (`ACK`) فقط پس از پردازش موفق و ذخیره در دیتابیس Consumer انجام شود.
- Consumerها باید **Idempotent** باشند و `messageId`های تکراری را بی‌اثر پردازش کنند.
- برای خطاهای موقت، سیاست **Retry محدود** و برای پیام‌های ناموفق دائمی، **Dead Letter Queue (DLQ)** تنظیم شود.

---

## توپولوژی پیاده‌سازی‌شده `notification-service`

- **DLX اختصاصی:** `notification.dlx` (`direct`, `durable: true`)
- **هدر Retry:** `x-notification-retry-count` (حداکثر ۳ تلاش مجدد پس از تحویل اولیه با انتشار تاییدشده روی صف اصلی و `mandatory: true`)

| صف اصلی (`durable: true`) | Exchange | Routing Key | صف DLQ (`durable: true`) |
|---|---|---|---|
| `notification.order.paid.v1.queue` | `saas.events` | `ticketing.order.paid.v1` | `notification.order.paid.v1.dlq` |
| `notification.campaign.message-requested.v1.queue` | `saas.events` | `audience.campaign.message-requested.v1` | `notification.campaign.message-requested.v1.dlq` |

- **کانال‌های مجاز در `notification-service`:** فقط `IN_APP` و `SMS_MOCK`. مقادیر قدیمی قرارداد (`EMAIL`، `SMS`، `PUSH`) بدون تغییر دادن پکیج قرارداد مشترک به DLQ هدایت می‌شوند.
- **انتشار `CampaignDeliveryResult` v1:** از روی وضعیت ماندگار `notifications` و `delivery_attempts` با `ConfirmChannel`، `persistent: true`، `mandatory: true`، `producer = notification-service`، `status` فقط `SUCCESS` یا `FAILED`، `occurredAt` و `attemptedAt` برابر با زمان آخرین تلاش ثبت‌شده، و `messageId` قطعی UUIDv5 مشتق از `campaign-delivery-result:v1:{tenantId}:{campaignId}:{recipientUserId}`.
- **خطای انتشار نتیجه پس از commit:** پیام ورودی `CampaignMessageRequested` بدون `ACK` باقی می‌ماند، کانال بازیافت می‌شود و در تحویل مجدد بدون اجرای دوباره `SMS_MOCK` و بدون درج تلاش جدید، نتیجه یکسان مجدداً منتشر می‌شود.
- **شکست شبیه‌سازی‌شده `SMS_MOCK`:** یک نتیجه کسب‌وکار معتبر است (`status = FAILED`) و به DLQ ارسال نمی‌شود.
