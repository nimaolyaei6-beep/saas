import { api } from './api.js';
import { buildQueryString } from '../utils/format.js';

export const notificationApi = {
  // Customer In-App Inbox
  listNotifications: (query) =>
    api.get(`/notification/notifications${buildQueryString(query)}`),
  listUnreadNotifications: (query) =>
    api.get(`/notification/notifications/unread${buildQueryString(query)}`),
  markAsRead: (notificationId) =>
    api.patch(`/notification/notifications/${notificationId}/read`),

  // Organizer Campaign Recipient Delivery Attempts
  getDeliveryAttempts: (tenantId, campaignId, recipientUserId) =>
    api.get(
      `/notification/tenants/${tenantId}/campaigns/${campaignId}/recipients/${recipientUserId}/delivery-attempts`,
    ),
};
