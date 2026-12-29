import { api } from './api.js';
import { buildQueryString } from '../utils/format.js';

export const ticketingApi = {
  // Public
  getPublicSessionSeats: (sessionId) =>
    api.get(`/ticketing/public/sessions/${sessionId}/seats`, { auth: false }),

  // Customer Orders & Payment
  createOrder: (payload) => api.post('/ticketing/orders', payload),
  getOrder: (orderId) => api.get(`/ticketing/orders/${orderId}`),
  listMyOrders: (query) =>
    api.get(`/ticketing/me/orders${buildQueryString(query)}`),
  payOrder: (orderId, mockOutcome) =>
    api.post(`/ticketing/orders/${orderId}/pay`, undefined, {
      headers: mockOutcome ? { 'x-mock-payment-outcome': mockOutcome } : {},
    }),

  // Tenant Sales
  listTenantOrders: (tenantId, query) =>
    api.get(`/ticketing/tenants/${tenantId}/orders${buildQueryString(query)}`),
  getSessionSalesSummary: (tenantId, sessionId) =>
    api.get(`/ticketing/tenants/${tenantId}/sessions/${sessionId}/sales-summary`),
};
