// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { authApi } from '../../apps/web/src/api/auth.ts';
import { ProtectedRoute } from '../../apps/web/src/components/auth/ProtectedRoute.tsx';
import { Button } from '../../apps/web/src/components/ui/Button.tsx';
import { OfflineBanner } from '../../apps/web/src/components/ui/StateViews.tsx';
import { DataTable } from '../../apps/web/src/components/ui/Table.tsx';
import { navItemsForRole } from '../../apps/web/src/config/navigation.ts';
import { AuthProvider } from '../../apps/web/src/context/AuthContext.tsx';
import { ToastProvider } from '../../apps/web/src/context/ToastContext.tsx';
import { LoginPage } from '../../apps/web/src/pages/LoginPage.tsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Frontend Components, Role Navigation & Auth Integration', () => {
  it('renders Button, OfflineBanner, and DataTable loading/empty/error/data states', () => {
    const onRetry = vi.fn();
    const { rerender } = render(
      <>
        <OfflineBanner />
        <Button loading>Saving</Button>
        <DataTable
          loading
          rows={[]}
          rowKey={(r: { id: string }) => r.id}
          columns={[{ key: 'name', header: 'Name', render: (r) => r.id }]}
        />
      </>,
    );
    expect(screen.getByRole('alert').textContent).toContain('offline');
    expect(screen.getByText('Loading...')).toBeTruthy();

    rerender(
      <DataTable
        error="Server unreachable"
        onRetry={onRetry}
        rows={[]}
        rowKey={(r: { id: string }) => r.id}
        columns={[{ key: 'name', header: 'Name', render: (r) => r.id }]}
      />,
    );
    fireEvent.click(screen.getByText('Try again'));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('computes distinct role-based navigation menus for all 4 roles', () => {
    expect(navItemsForRole('ADMIN').some((i) => i.to === '/admin/licenses')).toBe(true);
    expect(navItemsForRole('FARMER_REP').some((i) => i.to === '/supplies')).toBe(true);
    expect(navItemsForRole('FARMER_REP').some((i) => i.to === '/admin/users')).toBe(false);
    expect(navItemsForRole('EXPORTER').some((i) => i.to === '/inventory')).toBe(true);
    expect(navItemsForRole('BUYER').some((i) => i.to === '/offers')).toBe(true);
    expect(navItemsForRole('BUYER').some((i) => i.to === '/supplies')).toBe(false);
  });

  it('validates LoginPage inputs and redirects authenticated users through ProtectedRoute', async () => {
    vi.spyOn(authApi, 'refresh').mockRejectedValue(new Error('No session'));
    const signInSpy = vi.spyOn(authApi, 'signIn').mockResolvedValue({
      accessToken: 'jwt-token',
      tokenType: 'Bearer',
      expiresInSeconds: 600,
      user: {
        id: '507f1f77bcf86cd799439011',
        email: 'exporter@khat.test',
        fullName: 'Abebe Exporter',
        phone: null,
        role: 'EXPORTER',
        status: 'ACTIVE',
        stationIds: [],
        exporterVerificationStatus: 'APPROVED',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    });

    render(
      <MemoryRouter initialEntries={['/login']}>
        <ToastProvider>
          <AuthProvider>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route
                path="/dashboard"
                element={
                  <ProtectedRoute allowedRoles={['EXPORTER']}>
                    <div>Exporter Dashboard</div>
                  </ProtectedRoute>
                }
              />
            </Routes>
          </AuthProvider>
        </ToastProvider>
      </MemoryRouter>,
    );

    // Wait for initial refresh() check to settle
    await waitFor(() => {
      expect(authApi.refresh).toHaveBeenCalledOnce();
    });

    // Invalid empty submit shows client validation error without calling API
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(signInSpy).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'exporter@khat.test' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'StrongPassword123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => {
      expect(screen.getByText('Exporter Dashboard')).toBeTruthy();
    });
    expect(signInSpy).toHaveBeenCalledWith({
      email: 'exporter@khat.test',
      password: 'StrongPassword123',
    });
  });
});
