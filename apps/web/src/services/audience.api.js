import { api } from './api.js';
import { buildQueryString } from '../utils/format.js';

export const audienceApi = {
  // Customer Waitlist
  joinWaitlist: (sessionId) => api.post(`/audience/sessions/${sessionId}/waitlist`),
  leaveWaitlist: (sessionId) => api.delete(`/audience/sessions/${sessionId}/waitlist`),

  // Organizer Waitlist
  listSessionWaitlist: (tenantId, sessionId, query) =>
    api.get(
      `/audience/tenants/${tenantId}/sessions/${sessionId}/waitlist${buildQueryString(query)}`,
    ),

  // Organizer CRM Customers (no search or edit API exists)
  listCustomers: (tenantId, query) =>
    api.get(`/audience/tenants/${tenantId}/audience/customers${buildQueryString(query)}`),
  getCustomer: (tenantId, userId) =>
    api.get(`/audience/tenants/${tenantId}/audience/customers/${userId}`),
  listCustomerPurchases: (tenantId, userId, query) =>
    api.get(
      `/audience/tenants/${tenantId}/audience/customers/${userId}/purchases${buildQueryString(query)}`,
    ),

  // Organizer Segments
  listSegments: (tenantId, query) =>
    api.get(`/audience/tenants/${tenantId}/segments${buildQueryString(query)}`),
  createSegment: (tenantId, payload) =>
    api.post(`/audience/tenants/${tenantId}/segments`, payload),
  updateSegment: (tenantId, segmentId, payload) =>
    api.patch(`/audience/tenants/${tenantId}/segments/${segmentId}`, payload),
  deleteSegment: (tenantId, segmentId) =>
    api.delete(`/audience/tenants/${tenantId}/segments/${segmentId}`),

  // Organizer Campaigns (immutable once created; no edit/delete API)
  listCampaigns: (tenantId, query) =>
    api.get(`/audience/tenants/${tenantId}/campaigns${buildQueryString(query)}`),
  createCampaign: (tenantId, payload) =>
    api.post(`/audience/tenants/${tenantId}/campaigns`, payload),
  getCampaign: (tenantId, campaignId) =>
    api.get(`/audience/tenants/${tenantId}/campaigns/${campaignId}`),
  listCampaignRecipients: (tenantId, campaignId, query) =>
    api.get(
      `/audience/tenants/${tenantId}/campaigns/${campaignId}/recipients${buildQueryString(query)}`,
    ),
};
