import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import type { Role } from '@khat/contracts';
import { ShieldAlert } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { LoadingState } from '../ui/StateViews.tsx';

export function ProtectedRoute({
  allowedRoles,
  children,
}: {
  allowedRoles?: Role[];
  children: ReactNode;
}) {
  const { user, isLoading, isAuthenticated } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <LoadingState message="Restoring session..." />
      </div>
    );
  }

  if (!isAuthenticated || !user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (allowedRoles && !allowedRoles.includes(user.role)) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 p-6 text-center">
        <ShieldAlert className="h-10 w-10 text-rose-600" />
        <h2 className="text-lg font-semibold text-slate-900">Access Restricted</h2>
        <p className="max-w-md text-sm text-slate-600">
          Your role ({user.role}) does not have permission to access this section.
        </p>
      </div>
    );
  }

  return <>{children}</>;
}
