import type { ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import type { Role } from '@khat/contracts';
import { AuthProvider } from './context/AuthContext.tsx';
import { ToastProvider } from './context/ToastContext.tsx';
import { ProtectedRoute } from './components/auth/ProtectedRoute.tsx';
import { AppLayout } from './components/layout/AppLayout.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { RegisterPage } from './pages/RegisterPage.tsx';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage.tsx';
import { ResetPasswordPage } from './pages/ResetPasswordPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { ProfilePage } from './pages/ProfilePage.tsx';
import { NotificationsPage } from './pages/NotificationsPage.tsx';
import { SuppliesPage } from './pages/SuppliesPage.tsx';
import { SupplyDetailPage } from './pages/SupplyDetailPage.tsx';
import { OffersPage } from './pages/OffersPage.tsx';
import { OfferDetailPage } from './pages/OfferDetailPage.tsx';
import { InventoryPage } from './pages/InventoryPage.tsx';
import { NegotiationsPage } from './pages/NegotiationsPage.tsx';
import { NegotiationDetailPage } from './pages/NegotiationDetailPage.tsx';
import { OrdersPage } from './pages/OrdersPage.tsx';
import { OrderDetailPage } from './pages/OrderDetailPage.tsx';
import { PaymentsPage } from './pages/PaymentsPage.tsx';
import { AdminLicensesPage, AdminStationsPage, AdminUsersPage } from './pages/AdminPages.tsx';

function AppRoute({ roles, element }: { roles?: Role[]; element: ReactNode }) {
  return (
    <ProtectedRoute allowedRoles={roles}>
      <AppLayout>{element}</AppLayout>
    </ProtectedRoute>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <ToastProvider>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />

            <Route path="/dashboard" element={<AppRoute element={<DashboardPage />} />} />
            <Route
              path="/supplies"
              element={<AppRoute roles={['FARMER_REP', 'EXPORTER', 'ADMIN']} element={<SuppliesPage />} />}
            />
            <Route
              path="/supplies/:id"
              element={<AppRoute roles={['FARMER_REP', 'EXPORTER', 'ADMIN']} element={<SupplyDetailPage />} />}
            />
            <Route
              path="/offers"
              element={<AppRoute roles={['EXPORTER', 'BUYER', 'ADMIN']} element={<OffersPage />} />}
            />
            <Route
              path="/offers/:id"
              element={<AppRoute roles={['EXPORTER', 'BUYER', 'ADMIN']} element={<OfferDetailPage />} />}
            />
            <Route
              path="/inventory"
              element={<AppRoute roles={['EXPORTER']} element={<InventoryPage />} />}
            />
            <Route
              path="/negotiations"
              element={
                <AppRoute
                  roles={['FARMER_REP', 'EXPORTER', 'BUYER', 'ADMIN']}
                  element={<NegotiationsPage />}
                />
              }
            />
            <Route
              path="/negotiations/:id"
              element={
                <AppRoute
                  roles={['FARMER_REP', 'EXPORTER', 'BUYER', 'ADMIN']}
                  element={<NegotiationDetailPage />}
                />
              }
            />
            <Route
              path="/orders"
              element={
                <AppRoute
                  roles={['FARMER_REP', 'EXPORTER', 'BUYER', 'ADMIN']}
                  element={<OrdersPage />}
                />
              }
            />
            <Route
              path="/orders/:id"
              element={
                <AppRoute
                  roles={['FARMER_REP', 'EXPORTER', 'BUYER', 'ADMIN']}
                  element={<OrderDetailPage />}
                />
              }
            />
            <Route
              path="/payments"
              element={
                <AppRoute
                  roles={['FARMER_REP', 'EXPORTER', 'BUYER', 'ADMIN']}
                  element={<PaymentsPage />}
                />
              }
            />
            <Route
              path="/admin/licenses"
              element={<AppRoute roles={['ADMIN']} element={<AdminLicensesPage />} />}
            />
            <Route
              path="/admin/users"
              element={<AppRoute roles={['ADMIN']} element={<AdminUsersPage />} />}
            />
            <Route
              path="/admin/stations"
              element={<AppRoute roles={['ADMIN']} element={<AdminStationsPage />} />}
            />
            <Route path="/notifications" element={<AppRoute element={<NotificationsPage />} />} />
            <Route path="/profile" element={<AppRoute element={<ProfilePage />} />} />

            <Route path="*" element={<Navigate to="/dashboard" replace />} />
          </Routes>
        </AuthProvider>
      </ToastProvider>
    </BrowserRouter>
  );
}
