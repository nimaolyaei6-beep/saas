import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { NotificationMessagingConsumerService } from './notification-messaging.consumer.js';

@Module({
  imports: [NotificationsModule],
  providers: [NotificationMessagingConsumerService],
  exports: [NotificationMessagingConsumerService],
})
export class MessagingConsumerModule {}
