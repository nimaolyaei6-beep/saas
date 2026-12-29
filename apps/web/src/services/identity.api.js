import { api } from './api.js';
import { buildQueryString } from '../utils/format.js';

export const identityApi = {
  // Public
  register: (payload) => api.post('/identity/auth/register', payload, { auth: false }),
  login: (payload) => api.post('/identity/auth/login', payload, { auth: false }),
  listPublicPlans: () => api.get('/identity/plans', { auth: false }),

  // Authenticated
  me: () => api.get('/identity/auth/me'),
  createTenant: (payload) => api.post('/identity/tenants', payload),
  listMyTenants: () => api.get('/identity/tenants/mine'),

  // Tenant (OWNER / MANAGER)
  getTenant: (tenantId) => api.get(`/identity/tenants/${tenantId}`),
  getSubscription: (tenantId) => api.get(`/identity/tenants/${tenantId}/subscription`),
  listMembers: (tenantId) => api.get(`/identity/tenants/${tenantId}/members`),

  // Tenant (OWNER only)
  updateTenant: (tenantId, payload) => api.patch(`/identity/tenants/${tenantId}`, payload),
  createSubscription: (tenantId, payload) =>
    api.post(`/identity/tenants/${tenantId}/subscriptions`, payload),
  addManager: (tenantId, payload) =>
    api.post(`/identity/tenants/${tenantId}/manager`, payload),
  removeManager: (tenantId, userId) =>
    api.delete(`/identity/tenants/${tenantId}/manager/${userId}`),

  // Platform Admin
  adminListPlans: (query) =>
    api.get(`/identity/admin/plans${buildQueryString(query)}`),
  adminCreatePlan: (payload) => api.post('/identity/admin/plans', payload),
  adminUpdatePlan: (planId, payload) =>
    api.patch(`/identity/admin/plans/${planId}`, payload),
  adminListTenants: (query) =>
    api.get(`/identity/admin/tenants${buildQueryString(query)}`),
  adminUpdateTenantStatus: (tenantId, status) =>
    api.patch(`/identity/admin/tenants/${tenantId}/status`, { status }),
  adminUpdateUserStatus: (userId, status) =>
    api.patch(`/identity/admin/users/${userId}/status`, { status }),
};
