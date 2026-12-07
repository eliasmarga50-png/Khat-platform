import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { AuditEntryView, ExporterLicenseView, StationView, UserView } from '@khat/contracts';
import { adminApi } from '../api/admin.ts';
import { normalizeApiError } from '../api/client.ts';
import { Badge } from '../components/ui/Badge.tsx';
import { Button } from '../components/ui/Button.tsx';
import { Card } from '../components/ui/Card.tsx';
import { Input, Select } from '../components/ui/Input.tsx';
import { Modal } from '../components/ui/Modal.tsx';
import { DataTable } from '../components/ui/Table.tsx';
import { useToast } from '../context/ToastContext.tsx';

export function AdminUsersPage() {
  const { pushToast } = useToast();
  const [rows, setRows] = useState<UserView[]>([]);
  const [stations, setStations] = useState<StationView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [roleFilter, setRoleFilter] = useState('');
  const [q, setQ] = useState('');

  const [repOpen, setRepOpen] = useState(false);
  const [repName, setRepName] = useState('');
  const [repEmail, setRepEmail] = useState('');
  const [repPassword, setRepPassword] = useState('');
  const [repStationId, setRepStationId] = useState('');
  const [busy, setBusy] = useState(false);

  const [auditEntries, setAuditEntries] = useState<AuditEntryView[] | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [usersRes, stationsRes] = await Promise.all([
        adminApi.listUsers({ role: roleFilter || undefined, q: q.trim() || undefined }),
        adminApi.listStations(),
      ]);
      setRows(usersRes.items);
      setStations(stationsRes);
      if (stationsRes[0] && !repStationId) setRepStationId(stationsRes[0].id);
    } catch (err) {
      setError(normalizeApiError(err).message);
    } finally {
      setLoading(false);
    }
  }, [roleFilter, q, repStationId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleToggleStatus = async (user: UserView) => {
    const nextStatus = user.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    try {
      await adminApi.updateUserStatus(user.id, nextStatus, `Status updated to ${nextStatus} by admin`);
      pushToast({ variant: 'success', title: `User marked ${nextStatus}` });
      await load();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Status update failed', description: normalizeApiError(err).message });
    }
  };

  const handleCreateRep = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      await adminApi.createRepresentative({
        fullName: repName,
        email: repEmail,
        password: repPassword,
        stationIds: repStationId ? [repStationId] : [],
      });
      pushToast({ variant: 'success', title: 'Farmer representative created' });
      setRepOpen(false);
      setRepName('');
      setRepEmail('');
      setRepPassword('');
      await load();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Creation failed', description: normalizeApiError(err).message });
    } finally {
      setBusy(false);
    }
  };

  const handleViewAudit = async (userId: string) => {
    try {
      const res = await adminApi.getUserAudit(userId);
      setAuditEntries(res.items);
    } catch (err) {
      pushToast({ variant: 'error', title: 'Failed to load audit log', description: normalizeApiError(err).message });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Users & Roles</h1>
          <p className="text-sm text-slate-600">Manage user statuses, create farmer representatives, and inspect audit history</p>
        </div>
        <Button onClick={() => setRepOpen(true)}>Create Representative</Button>
      </div>

      <Card>
        <div className="mb-4 grid gap-3 sm:grid-cols-3">
          <Input label="Search name or email" value={q} onChange={(e) => setQ(e.target.value)} />
          <Select
            label="Role"
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
            options={[
              { value: '', label: 'All roles' },
              { value: 'ADMIN', label: 'Admin' },
              { value: 'FARMER_REP', label: 'Farmer Representative' },
              { value: 'EXPORTER', label: 'Exporter' },
              { value: 'BUYER', label: 'Foreign Buyer' },
            ]}
          />
          <div className="flex items-end">
            <Button variant="secondary" onClick={() => void load()}>
              Filter
            </Button>
          </div>
        </div>

        <DataTable
          loading={loading}
          error={error}
          onRetry={() => void load()}
          rows={rows}
          rowKey={(r) => r.id}
          columns={[
            { key: 'name', header: 'Name', render: (r) => r.fullName },
            { key: 'email', header: 'Email', render: (r) => r.email },
            { key: 'role', header: 'Role', render: (r) => <Badge tone="info">{r.role}</Badge> },
            {
              key: 'status',
              header: 'Status',
              render: (r) => <Badge tone={r.status === 'ACTIVE' ? 'success' : 'danger'}>{r.status}</Badge>,
            },
            {
              key: 'actions',
              header: '',
              render: (r) => (
                <div className="flex gap-2">
                  <Button size="sm" variant="ghost" onClick={() => void handleViewAudit(r.id)}>
                    Audit
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => void handleToggleStatus(r)}>
                    {r.status === 'ACTIVE' ? 'Suspend' : 'Activate'}
                  </Button>
                </div>
              ),
            },
          ]}
        />
      </Card>

      <Modal open={repOpen} title="Create Farmer Representative" onClose={() => setRepOpen(false)}>
        <form onSubmit={(e) => void handleCreateRep(e)} className="space-y-4">
          <Input label="Full Name" value={repName} onChange={(e) => setRepName(e.target.value)} />
          <Input label="Email" type="email" value={repEmail} onChange={(e) => setRepEmail(e.target.value)} />
          <Input label="Temporary Password" type="password" value={repPassword} onChange={(e) => setRepPassword(e.target.value)} />
          <Select
            label="Kebele Station"
            value={repStationId}
            onChange={(e) => setRepStationId(e.target.value)}
            options={stations.map((s) => ({ value: s.id, label: `${s.name} (${s.kebele})` }))}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setRepOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              Create Representative
            </Button>
          </div>
        </form>
      </Modal>

      <Modal open={Boolean(auditEntries)} title="Account Audit History" onClose={() => setAuditEntries(null)}>
        <div className="max-h-80 space-y-2 overflow-y-auto">
          {(auditEntries ?? []).map((entry) => (
            <div key={entry.id} className="rounded-lg border border-slate-100 bg-slate-50 p-3 text-xs">
              <div className="flex justify-between font-semibold text-slate-900">
                <span>
                  #{entry.sequence} {entry.action}
                </span>
                <span className="text-slate-500">{new Date(entry.occurredAt).toLocaleString()}</span>
              </div>
              {entry.reason && <p className="mt-1 text-slate-600">{entry.reason}</p>}
            </div>
          ))}
        </div>
      </Modal>
    </div>
  );
}

export function AdminStationsPage() {
  const { pushToast } = useToast();
  const [rows, setRows] = useState<StationView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [kebele, setKebele] = useState('');
  const [woreda, setWoreda] = useState('');
  const [region, setRegion] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRows(await adminApi.listStations());
    } catch (err) {
      setError(normalizeApiError(err).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      await adminApi.createStation({ name, kebele, woreda, region });
      pushToast({ variant: 'success', title: 'Kebele station created' });
      setOpen(false);
      setName('');
      setKebele('');
      setWoreda('');
      setRegion('');
      await load();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Creation failed', description: normalizeApiError(err).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Kebele Stations</h1>
          <p className="text-sm text-slate-600">Manage active collection stations for farmer representatives</p>
        </div>
        <Button onClick={() => setOpen(true)}>Add Station</Button>
      </div>

      <Card>
        <DataTable
          loading={loading}
          error={error}
          onRetry={() => void load()}
          rows={rows}
          rowKey={(r) => r.id}
          columns={[
            { key: 'name', header: 'Station', render: (r) => r.name },
            { key: 'kebele', header: 'Kebele', render: (r) => r.kebele },
            { key: 'woreda', header: 'Woreda', render: (r) => r.woreda },
            { key: 'region', header: 'Region', render: (r) => r.region },
            {
              key: 'active',
              header: 'Status',
              render: (r) => <Badge tone={r.isActive ? 'success' : 'neutral'}>{r.isActive ? 'Active' : 'Inactive'}</Badge>,
            },
          ]}
        />
      </Card>

      <Modal open={open} title="Create Kebele Station" onClose={() => setOpen(false)}>
        <form onSubmit={(e) => void handleCreate(e)} className="space-y-4">
          <Input label="Station Name" value={name} onChange={(e) => setName(e.target.value)} />
          <Input label="Kebele" value={kebele} onChange={(e) => setKebele(e.target.value)} />
          <Input label="Woreda" value={woreda} onChange={(e) => setWoreda(e.target.value)} />
          <Input label="Region" value={region} onChange={(e) => setRegion(e.target.value)} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              Create Station
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

export function AdminLicensesPage() {
  const { pushToast } = useToast();
  const [rows, setRows] = useState<ExporterLicenseView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState('PENDING');
  const [reviewing, setReviewing] = useState<ExporterLicenseView | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await adminApi.listLicenses({ status: statusFilter || undefined });
      setRows(res.items);
    } catch (err) {
      setError(normalizeApiError(err).message);
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleReview = async (decision: 'APPROVED' | 'REJECTED') => {
    if (!reviewing) return;
    setBusy(true);
    try {
      await adminApi.reviewLicense(reviewing.id, decision, reason || `${decision} by administrator`);
      pushToast({ variant: 'success', title: `License ${decision.toLowerCase()}` });
      setReviewing(null);
      setReason('');
      await load();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Review failed', description: normalizeApiError(err).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Exporter License Verification</h1>
        <p className="text-sm text-slate-600">Approve or reject exporter license submissions</p>
      </div>

      <Card>
        <div className="mb-4 flex flex-wrap items-end gap-3">
          <div className="w-56">
            <Select
              label="Status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              options={[
                { value: '', label: 'All submissions' },
                { value: 'PENDING', label: 'Pending Review' },
                { value: 'APPROVED', label: 'Approved' },
                { value: 'REJECTED', label: 'Rejected' },
                { value: 'EXPIRED', label: 'Expired' },
              ]}
            />
          </div>
          <Button variant="secondary" onClick={() => void load()}>
            Refresh
          </Button>
        </div>

        <DataTable
          loading={loading}
          error={error}
          onRetry={() => void load()}
          rows={rows}
          rowKey={(r) => r.id}
          emptyTitle="No license submissions"
          emptyDescription="Exporter license submissions matching this filter will appear here."
          columns={[
            { key: 'num', header: 'License #', render: (r) => r.licenseNumber },
            { key: 'auth', header: 'Authority', render: (r) => r.issuingAuthority },
            {
              key: 'status',
              header: 'Status',
              render: (r) => (
                <Badge tone={r.effectiveStatus === 'APPROVED' ? 'success' : r.effectiveStatus === 'REJECTED' ? 'danger' : 'warning'}>
                  {r.effectiveStatus}
                </Badge>
              ),
            },
            { key: 'exp', header: 'Expires', render: (r) => new Date(r.expiresAt).toLocaleDateString() },
            {
              key: 'actions',
              header: '',
              render: (r) =>
                r.status === 'PENDING' ? (
                  <Button size="sm" onClick={() => setReviewing(r)}>
                    Review
                  </Button>
                ) : (
                  <span className="text-xs text-slate-400">{r.reviewReason ?? 'Reviewed'}</span>
                ),
            },
          ]}
        />
      </Card>

      <Modal
        open={Boolean(reviewing)}
        title={`Review License ${reviewing?.licenseNumber ?? ''}`}
        onClose={() => setReviewing(null)}
      >
        <div className="space-y-4">
          <Input
            label="Review Reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Verification reference or rejection reason"
          />
          <div className="flex justify-end gap-2">
            <Button variant="danger" loading={busy} onClick={() => void handleReview('REJECTED')}>
              Reject
            </Button>
            <Button loading={busy} onClick={() => void handleReview('APPROVED')}>
              Approve
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
