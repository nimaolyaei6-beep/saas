import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { SubscriptionsService } from './subscriptions.service.js';

@Injectable()
export class SubscriptionExpirationService {
  private readonly logger = new Logger(SubscriptionExpirationService.name);
  private isRunning = false;

  constructor(private readonly subscriptionsService: SubscriptionsService) {}

  @Cron(process.env.SUBSCRIPTION_EXPIRATION_CRON || '* * * * *', {
    name: 'expire-overdue-subscriptions',
  })
  async handleExpirationCron(): Promise<void> {
    if (this.isRunning) {
      return;
    }
    this.isRunning = true;
    try {
      const expiredCount = await this.subscriptionsService.expireOverdueSubscriptions();
      if (expiredCount > 0) {
        this.logger.log(`Expired ${expiredCount} overdue active subscription(s).`);
      }
    } catch (error) {
      this.logger.error(
        `Failed to expire overdue subscriptions: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    } finally {
      this.isRunning = false;
    }
  }
}
