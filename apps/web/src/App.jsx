import { Navigate, Route, Routes } from 'react-router-dom';
import { AdminRoute, ProtectedRoute } from './components/RouteGuards.jsx';
import { AuthProvider } from './hooks/useAuth.jsx';
import { ToastProvider } from './hooks/useToast.jsx';

import { LoginPage } from './pages/auth/LoginPage.jsx';
import { RegisterPage } from './pages/auth/RegisterPage.jsx';

import { CreateOrganizationPage } from './pages/customer/CreateOrganizationPage.jsx';
import { EventDetailPage } from './pages/customer/EventDetailPage.jsx';
import { EventsPage } from './pages/customer/EventsPage.jsx';
import { MyOrdersPage } from './pages/customer/MyOrdersPage.jsx';
import { NotificationsPage } from './pages/customer/NotificationsPage.jsx';
import { OrderDetailPage } from './pages/customer/OrderDetailPage.jsx';
import { PlansPage } from './pages/customer/PlansPage.jsx';
import { SessionSeatPage } from './pages/customer/SessionSeatPage.jsx';

import { OrganizerCampaignDetailPage } from './pages/organizer/OrganizerCampaignDetailPage.jsx';
import { OrganizerCampaignsPage } from './pages/organizer/OrganizerCampaignsPage.jsx';
import { OrganizerCustomersPage } from './pages/organizer/OrganizerCustomersPage.jsx';
import { OrganizerEventDetailPage } from './pages/organizer/OrganizerEventDetailPage.jsx';
import { OrganizerEventsPage } from './pages/organizer/OrganizerEventsPage.jsx';
import { OrganizerOrdersPage } from './pages/organizer/OrganizerOrdersPage.jsx';
import { OrganizerOverviewPage } from './pages/organizer/OrganizerOverviewPage.jsx';
import { OrganizerSegmentsPage } from './pages/organizer/OrganizerSegmentsPage.jsx';
import { OrganizerSettingsPage } from './pages/organizer/OrganizerSettingsPage.jsx';
import { OrganizerTimeSlotsPage } from './pages/organizer/OrganizerTimeSlotsPage.jsx';
import { OrganizerVenuesPage } from './pages/organizer/OrganizerVenuesPage.jsx';

import { AdminPlansPage } from './pages/admin/AdminPlansPage.jsx';
import { AdminTenantsPage } from './pages/admin/AdminTenantsPage.jsx';
import { AdminTimeSlotsPage } from './pages/admin/AdminTimeSlotsPage.jsx';
import { AdminUsersPage } from './pages/admin/AdminUsersPage.jsx';
import { AdminVenuesPage } from './pages/admin/AdminVenuesPage.jsx';

import { NotFoundPage } from './pages/NotFoundPage.jsx';

export function App() {
  return (
    <ToastProvider>
      <AuthProvider>
        <Routes>
          <Route path="/" element={<Navigate to="/events" replace />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />

          {/* Public & Customer Routes */}
          <Route path="/events" element={<EventsPage />} />
          <Route path="/events/:eventId" element={<EventDetailPage />} />
          <Route path="/sessions/:sessionId" element={<SessionSeatPage />} />
          <Route path="/plans" element={<PlansPage />} />

          <Route
            path="/orders"
            element={
              <ProtectedRoute>
                <MyOrdersPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/orders/:orderId"
            element={
              <ProtectedRoute>
                <OrderDetailPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/notifications"
            element={
              <ProtectedRoute>
                <NotificationsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/organizations/new"
            element={
              <ProtectedRoute>
                <CreateOrganizationPage />
              </ProtectedRoute>
            }
          />

          {/* Organizer Routes */}
          <Route
            path="/organizer/:tenantId"
            element={
              <ProtectedRoute>
                <OrganizerOverviewPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/organizer/:tenantId/settings"
            element={
              <ProtectedRoute>
                <OrganizerSettingsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/organizer/:tenantId/events"
            element={
              <ProtectedRoute>
                <OrganizerEventsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/organizer/:tenantId/events/:eventId"
            element={
              <ProtectedRoute>
                <OrganizerEventDetailPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/organizer/:tenantId/venues"
            element={
              <ProtectedRoute>
                <OrganizerVenuesPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/organizer/:tenantId/time-slots"
            element={
              <ProtectedRoute>
                <OrganizerTimeSlotsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/organizer/:tenantId/orders"
            element={
              <ProtectedRoute>
                <OrganizerOrdersPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/organizer/:tenantId/customers"
            element={
              <ProtectedRoute>
                <OrganizerCustomersPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/organizer/:tenantId/segments"
            element={
              <ProtectedRoute>
                <OrganizerSegmentsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/organizer/:tenantId/campaigns"
            element={
              <ProtectedRoute>
                <OrganizerCampaignsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/organizer/:tenantId/campaigns/:campaignId"
            element={
              <ProtectedRoute>
                <OrganizerCampaignDetailPage />
              </ProtectedRoute>
            }
          />

          {/* Platform Admin Routes */}
          <Route
            path="/admin"
            element={<Navigate to="/admin/plans" replace />}
          />
          <Route
            path="/admin/plans"
            element={
              <AdminRoute>
                <AdminPlansPage />
              </AdminRoute>
            }
          />
          <Route
            path="/admin/tenants"
            element={
              <AdminRoute>
                <AdminTenantsPage />
              </AdminRoute>
            }
          />
          <Route
            path="/admin/users"
            element={
              <AdminRoute>
                <AdminUsersPage />
              </AdminRoute>
            }
          />
          <Route
            path="/admin/venues"
            element={
              <AdminRoute>
                <AdminVenuesPage />
              </AdminRoute>
            }
          />
          <Route
            path="/admin/time-slots"
            element={
              <AdminRoute>
                <AdminTimeSlotsPage />
              </AdminRoute>
            }
          />

          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </AuthProvider>
    </ToastProvider>
  );
}
