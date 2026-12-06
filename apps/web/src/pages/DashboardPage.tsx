import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.tsx';
import { navItemsForRole } from '../config/navigation.ts';
import { Badge } from '../components/ui/Badge.tsx';
import { Card } from '../components/ui/Card.tsx';

export function DashboardPage() {
  const { user } = useAuth();
  if (!user) return null;

  const quickLinks = navItemsForRole(user.role).filter((item) => item.to !== '/dashboard');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Welcome back, {user.fullName}</h1>
          <p className="mt-1 text-sm text-slate-600">
            Role-scoped workspace for your authorized platform operations.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone="info">{user.role}</Badge>
          {user.role === 'EXPORTER' && (
            <Badge
              tone={
                user.exporterVerificationStatus === 'APPROVED'
                  ? 'success'
                  : user.exporterVerificationStatus === 'REJECTED'
                    ? 'danger'
                    : 'warning'
              }
            >
              License: {user.exporterVerificationStatus}
            </Badge>
          )}
        </div>
      </div>

      {user.role === 'FARMER_REP' && user.stations && user.stations.length > 0 && (
        <Card title="Assigned Kebele Stations" description="Locations you are authorized to publish supply from">
          <div className="flex flex-wrap gap-2">
            {user.stations.map((station) => (
              <Badge key={station.id} tone={station.isActive ? 'success' : 'neutral'}>
                {station.name} ({station.kebele}, {station.woreda})
              </Badge>
            ))}
          </div>
        </Card>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {quickLinks.map((item) => {
          const Icon = item.icon;
          return (
            <Link
              key={item.to}
              to={item.to}
              className="group rounded-xl border border-slate-200 bg-white p-5 shadow-xs transition-all hover:border-brand-300 hover:shadow-md"
            >
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-50 text-brand-600 group-hover:bg-brand-600 group-hover:text-white">
                  <Icon className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">{item.label}</h3>
                  <p className="text-xs text-slate-500">Open {item.label.toLowerCase()}</p>
                </div>
              </div>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
