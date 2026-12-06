import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Search } from 'lucide-react';
import type { SupplyView } from '@khat/contracts';
import { normalizeApiError } from '../api/client.ts';
import { listingsApi } from '../api/listings.ts';
import { Badge } from '../components/ui/Badge.tsx';
import { Button } from '../components/ui/Button.tsx';
import { Card } from '../components/ui/Card.tsx';
import { Input, Select } from '../components/ui/Input.tsx';
import { Modal } from '../components/ui/Modal.tsx';
import { DataTable } from '../components/ui/Table.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';

export function SuppliesPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const [rows, setRows] = useState<SupplyView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [q, setQ] = useState('');
  const [minKg, setMinKg] = useState('');
  const [view, setView] = useState<'current' | 'mine' | 'all'>(
    user?.role === 'FARMER_REP' ? 'mine' : user?.role === 'ADMIN' ? 'all' : 'current',
  );

  const [createOpen, setCreateOpen] = useState(false);
  const [stationId, setStationId] = useState(user?.stations?.[0]?.id ?? user?.stationIds?.[0] ?? '');
  const [quantityKg, setQuantityKg] = useState('50');
  const [grade, setGrade] = useState('A');
  const [notes, setNotes] = useState('');
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listingsApi.listSupplies({
        q: q.trim() || undefined,
        minQuantityGrams: minKg ? Math.round(Number(minKg) * 1000) : undefined,
        view,
      });
      setRows(res.items);
    } catch (err) {
      setError(normalizeApiError(err).message);
    } finally {
      setLoading(false);
    }
  }, [q, minKg, view]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (!stationId) {
      pushToast({ variant: 'error', title: 'Select a kebele station first' });
      return;
    }
    setCreating(true);
    try {
      const now = new Date();
      await listingsApi.createSupply(
        {
          stationId,
          quantityGrams: Math.round(Number(quantityKg) * 1000),
          harvestAt: now.toISOString(),
          availableAt: now.toISOString(),
          quality: { grade },
          ...(notes.trim() ? { notes: notes.trim() } : {}),
        },
        `sup-${Date.now()}`,
      );
      pushToast({ variant: 'success', title: 'Supply listing created (Draft)' });
      setCreateOpen(false);
      setNotes('');
      await load();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Failed to create supply', description: normalizeApiError(err).message });
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Kebele Supplies</h1>
          <p className="text-sm text-slate-600">
            Fresh khat supply listings with 48-hour perishability tracking
          </p>
        </div>
        {user?.role === 'FARMER_REP' && (
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" />
            Create Supply
          </Button>
        )}
      </div>

      <Card>
        <div className="mb-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-4">
          <Input
            label="Search notes or station"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Aweday, morning..."
          />
          <Input
            label="Min available (kg)"
            type="number"
            min="1"
            value={minKg}
            onChange={(e) => setMinKg(e.target.value)}
            placeholder="e.g. 20"
          />
          {user?.role !== 'EXPORTER' && (
            <Select
              label="View"
              value={view}
              onChange={(e) => setView(e.target.value as 'current' | 'mine' | 'all')}
              options={
                user?.role === 'ADMIN'
                  ? [
                      { value: 'all', label: 'All listings' },
                      { value: 'current', label: 'Currently available' },
                    ]
                  : [
                      { value: 'mine', label: 'My listings' },
                      { value: 'current', label: 'Currently active' },
                    ]
              }
            />
          )}
          <div className="flex items-end">
            <Button variant="secondary" onClick={() => void load()} className="w-full sm:w-auto">
              <Search className="h-4 w-4" />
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
          emptyTitle="No supply listings match"
          emptyDescription="Adjust filters or create a new kebele supply listing."
          columns={[
            {
              key: 'station',
              header: 'Station',
              render: (r) => (
                <Link to={`/supplies/${r.id}`} className="font-semibold text-brand-700 hover:underline">
                  {r.stationName}
                </Link>
              ),
            },
            {
              key: 'remaining',
              header: 'Available',
              render: (r) => `${(r.remainingGrams / 1000).toFixed(1)} kg`,
            },
            {
              key: 'status',
              header: 'Status',
              render: (r) => (
                <Badge
                  tone={
                    r.effectiveStatus === 'ACTIVE'
                      ? 'success'
                      : r.effectiveStatus === 'EXPIRED'
                        ? 'danger'
                        : 'warning'
                  }
                >
                  {r.effectiveStatus}
                </Badge>
              ),
            },
            {
              key: 'expires',
              header: 'Expires At',
              render: (r) => new Date(r.expiresAt).toLocaleString(),
            },
            {
              key: 'action',
              header: '',
              render: (r) => (
                <Link
                  to={`/supplies/${r.id}`}
                  className="text-xs font-semibold text-brand-600 hover:text-brand-700"
                >
                  View details
                </Link>
              ),
            },
          ]}
        />
      </Card>

      <Modal open={createOpen} title="Create Supply Listing" onClose={() => setCreateOpen(false)}>
        <form onSubmit={(e) => void handleCreate(e)} className="space-y-4">
          <Select
            label="Kebele Station"
            value={stationId}
            onChange={(e) => setStationId(e.target.value)}
            options={(user?.stations ?? []).map((s) => ({ value: s.id, label: `${s.name} (${s.kebele})` }))}
          />
          <Input
            label="Quantity (kg)"
            type="number"
            min="1"
            step="0.5"
            value={quantityKg}
            onChange={(e) => setQuantityKg(e.target.value)}
          />
          <Input label="Quality Grade" value={grade} onChange={(e) => setGrade(e.target.value)} />
          <Input
            label="Notes (optional)"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Morning harvest details"
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={creating}>
              Create Draft
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
