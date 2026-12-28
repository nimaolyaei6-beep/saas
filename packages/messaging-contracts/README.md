# @event-saas/messaging-contracts

پکیج مشترک قراردادهای پیام‌رسانی RabbitMQ برای پلتفرم SaaS مدیریت رویداد و فروش بلیت.

این پکیج **هیچ منطق کسب‌وکاری مربوط به میکروسرویس‌ها** را شامل نمی‌شود و صرفاً شامل موارد زیر است:

- نام Exchange مشترک (`saas.events` از نوع durable `topic`)
- کلیدهای مسیریابی (Routing Keys) با الگوی `<producer>.<entity>.<action>.v1`
- ساختار Envelope مشترک پیام‌ها
- انواع TypeScript و Schemaهای اعتبارسنجی Zod برای سه پیام اصلی:
  - `OrderPaid` (`ticketing.order.paid.v1` — فیلد `amount` به‌صورت رشته عددی `BIGINT`؛ تولیدکننده در `ticketing-service` پیاده‌سازی شده است)
  - `CampaignMessageRequested` (`audience.campaign.message-requested.v1`)
  - `CampaignDeliveryResult` (`notification.campaign.delivery-result.v1`)

> توجه: میکروسرویس **Identity & Tenant Service** در این مرحله نیازی به انتشار یا مصرف این سه پیام ندارد.

## نحوه استفاده در سرویس‌های آینده

```ts
import {
  SAAS_EVENTS_EXCHANGE,
  ROUTING_KEYS,
  orderPaidMessageSchema,
  type OrderPaidMessage,
} from '@event-saas/messaging-contracts';

const validated: OrderPaidMessage = orderPaidMessageSchema.parse(rawPayload);
```

## قوانین مصرف‌کننده‌ها (Consumers)

- هر Consumer باید Queue ماندگار (durable) اختصاصی خود را داشته باشد.
- پیام‌های مهم باید با `persistent: true` ارسال شوند.
- پس از پردازش موفق، `ACK` ارسال شود.
- مصرف‌کننده‌ها باید Idempotent باشند (با استفاده از `messageId`).
- سیاست Retry محدود و صف Dead Letter Queue (DLQ) پیاده‌سازی شود.
- هرگز `tenantId` در داخل `data` تکرار نشود؛ این فیلد فقط در Envelope قرار می‌گیرد.
