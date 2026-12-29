import { api } from './api.js';
import { buildQueryString } from '../utils/format.js';

export const eventsApi = {
  // Public
  listPublishedEvents: (query) =>
    api.get(`/event-management/public/events${buildQueryString(query)}`, { auth: false }),
  getPublishedEvent: (eventId) =>
    api.get(`/event-management/public/events/${eventId}`, { auth: false }),
  listPublishedEventSessions: (eventId) =>
    api.get(`/event-management/public/events/${eventId}/sessions`, { auth: false }),

  // Authenticated catalog (NOT public)
  listVenueCatalog: (query) =>
    api.get(`/event-management/venues/catalog${buildQueryString(query)}`),

  // Tenant Events
  listEvents: (tenantId) =>
    api.get(`/event-management/tenants/${tenantId}/events`),
  createEvent: (tenantId, payload) =>
    api.post(`/event-management/tenants/${tenantId}/events`, payload),
  getEvent: (tenantId, eventId) =>
    api.get(`/event-management/tenants/${tenantId}/events/${eventId}`),
  updateEvent: (tenantId, eventId, payload) =>
    api.patch(`/event-management/tenants/${tenantId}/events/${eventId}`, payload),
  deleteEvent: (tenantId, eventId) =>
    api.delete(`/event-management/tenants/${tenantId}/events/${eventId}`),
  publishEvent: (tenantId, eventId) =>
    api.post(`/event-management/tenants/${tenantId}/events/${eventId}/publish`),
  cancelEvent: (tenantId, eventId) =>
    api.post(`/event-management/tenants/${tenantId}/events/${eventId}/cancel`),
  completeEvent: (tenantId, eventId) =>
    api.post(`/event-management/tenants/${tenantId}/events/${eventId}/complete`),

  // Tenant Sessions
  listSessions: (tenantId, eventId) =>
    api.get(`/event-management/tenants/${tenantId}/events/${eventId}/sessions`),
  createSession: (tenantId, eventId, payload) =>
    api.post(`/event-management/tenants/${tenantId}/events/${eventId}/sessions`, payload),
  getSession: (tenantId, sessionId) =>
    api.get(`/event-management/tenants/${tenantId}/sessions/${sessionId}`),
  updateSession: (tenantId, sessionId, payload) =>
    api.patch(`/event-management/tenants/${tenantId}/sessions/${sessionId}`, payload),
  deleteSession: (tenantId, sessionId) =>
    api.delete(`/event-management/tenants/${tenantId}/sessions/${sessionId}`),
  cancelSession: (tenantId, sessionId) =>
    api.post(`/event-management/tenants/${tenantId}/sessions/${sessionId}/cancel`),
  completeSession: (tenantId, sessionId) =>
    api.post(`/event-management/tenants/${tenantId}/sessions/${sessionId}/complete`),

  // Tenant Time Slots (read-only active)
  listTenantTimeSlots: (tenantId) =>
    api.get(`/event-management/tenants/${tenantId}/time-slots`),

  // Tenant Venues
  listTenantVenues: (tenantId) =>
    api.get(`/event-management/tenants/${tenantId}/venues`),
  createTenantVenue: (tenantId, payload) =>
    api.post(`/event-management/tenants/${tenantId}/venues`, payload),
  getTenantVenue: (tenantId, venueId) =>
    api.get(`/event-management/tenants/${tenantId}/venues/${venueId}`),
  updateTenantVenue: (tenantId, venueId, payload) =>
    api.patch(`/event-management/tenants/${tenantId}/venues/${venueId}`, payload),
  replaceTenantVenueSeats: (tenantId, venueId, seats) =>
    api.put(`/event-management/tenants/${tenantId}/venues/${venueId}/seats`, { seats }),
  deleteTenantVenue: (tenantId, venueId) =>
    api.delete(`/event-management/tenants/${tenantId}/venues/${venueId}`),

  // Platform Admin Time Slots
  adminListTimeSlots: () => api.get('/event-management/admin/time-slots'),
  adminCreateTimeSlot: (payload) =>
    api.post('/event-management/admin/time-slots', payload),
  adminUpdateTimeSlot: (timeSlotId, payload) =>
    api.patch(`/event-management/admin/time-slots/${timeSlotId}`, payload),
  adminDeactivateTimeSlot: (timeSlotId) =>
    api.post(`/event-management/admin/time-slots/${timeSlotId}/deactivate`),
  adminDeleteTimeSlot: (timeSlotId) =>
    api.delete(`/event-management/admin/time-slots/${timeSlotId}`),

  // Platform Admin Venue Catalog
  adminListCatalogVenues: () => api.get('/event-management/admin/venue-catalog'),
  adminCreateCatalogVenue: (payload) =>
    api.post('/event-management/admin/venue-catalog', payload),
  adminUpdateCatalogVenue: (venueId, payload) =>
    api.patch(`/event-management/admin/venue-catalog/${venueId}`, payload),
  adminReplaceCatalogVenueSeats: (venueId, seats) =>
    api.put(`/event-management/admin/venue-catalog/${venueId}/seats`, { seats }),
  adminArchiveCatalogVenue: (venueId) =>
    api.post(`/event-management/admin/venue-catalog/${venueId}/archive`),
  adminDeleteCatalogVenue: (venueId) =>
    api.delete(`/event-management/admin/venue-catalog/${venueId}`),
};
