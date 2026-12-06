import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Search } from 'lucide-react';
import type { OfferView } from '@khat/contracts';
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

export function OffersPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const [rows, setRows] = useState<OfferView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [q, setQ] = useState('');
  const [currency, setCurrency] = useState('');
  const [view, setView] = useState<'current' | 'mine' | 'all'>(
    user?.role === 'EXPORTER' ? 'mine' : user?.role === 'ADMIN' ? 'all' : 'current',
  );

  const [createOpen, setCreateOpen] = useState(false);
  const [sourcePurchaseOrderId, setSourcePurchaseOrderId] = useState('');
  const [title, setTitle] = useState('');
  const [quantityKg, setQuantityKg] = useState('10');
  const [pricePerKg, setPricePerKg] = useState('45');
  const [offerCurrency, setOfferCurrency] = useState('USD');
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listingsApi.listOffers({
        q: q.trim() || undefined,
        currency: currency.trim().toUpperCase() || undefined,
        view,
      });
      setRows(res.items);
    } catch (err) {
      setError(normalizeApiError(err).message);
    } finally {
      setLoading(false);
    }
  }, [q, currency, view]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    setCreating(true);
    try {
      await listingsApi.createOffer(
        {
          sourcePurchaseOrderId,
          title,
          quantityGrams: Math.round(Number(quantityKg) * 1000),
          pricePerKgMinor: Math.round(Number(pricePerKg) * 100),
          currency: offerCurrency.toUpperCase(),
          quality: { grade: 'Export A' },
          availableUntil: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
        },
        `off-${Date.now()}`,
      );
      pushToast({ variant: 'success', title: 'Export offer created (Draft)' });
      setCreateOpen(false);
      await load();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Failed to create offer', description: normalizeApiError(err).message });
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Export Offers</h1>
          <p className="text-sm text-slate-600">Browse and publish export-ready khat inventory offers</p>
        </div>
        {user?.role === 'EXPORTER' && (
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" />
            Create Export Offer
          </Button>
        )}
      </div>

      <Card>
        <div className="mb-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-4">
          <Input label="Search title" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Grade A..." />
          <Input label="Currency" value={currency} onChange={(e) => setCurrency(e.target.value)} placeholder="USD, ETB..." />
          {user?.role !== 'BUYER' && (
            <Select
              label="View"
              value={view}
              onChange={(e) => setView(e.target.value as 'current' | 'mine' | 'all')}
              options={
                user?.role === 'ADMIN'
                  ? [
                      { value: 'all', label: 'All offers' },
                      { value: 'current', label: 'Currently available' },
                    ]
                  : [
                      { value: 'mine', label: 'My offers' },
                      { value: 'current', label: 'Currently active' },
                    ]
              }
            />
          )}
          <div className="flex items-end">
            <Button variant="secondary" onClick={() => void load()}>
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
          emptyTitle="No export offers found"
          emptyDescription="Adjust filters or create an offer from purchased inventory."
          columns={[
            {
              key: 'title',
              header: 'Offer',
              render: (r) => (
                <Link to={`/offers/${r.id}`} className="font-semibold text-brand-700 hover:underline">
                  {r.title}
                </Link>
              ),
            },
            { key: 'qty', header: 'Available', render: (r) => `${(r.remainingGrams / 1000).toFixed(1)} kg` },
            { key: 'price', header: 'Price / kg', render: (r) => `${(r.pricePerKgMinor / 100).toFixed(2)} ${r.currency}` },
            { key: 'status', header: 'Status', render: (r) => <Badge tone="info">{r.effectiveStatus}</Badge> },
            {
              key: 'action',
              header: '',
              render: (r) => (
                <Link to={`/offers/${r.id}`} className="text-xs font-semibold text-brand-600 hover:text-brand-700">
                  View details
                </Link>
              ),
            },
          ]}
        />
      </Card>

      <Modal open={createOpen} title="Create Export Offer" onClose={() => setCreateOpen(false)}>
        <form onSubmit={(e) => void handleCreate(e)} className="space-y-4">
          <Input
            label="Source Purchase Order ID"
            value={sourcePurchaseOrderId}
            onChange={(e) => setSourcePurchaseOrderId(e.target.value)}
            placeholder="24-char order ID"
          />
          <Input label="Offer Title" value={title} onChange={(e) => setTitle(e.target.value)} />
          <div className="grid grid-cols-2 gap-3">
            <Input label="Quantity (kg)" type="number" min="1" value={quantityKg} onChange={(e) => setQuantityKg(e.target.value)} />
            <Input label="Price / kg" type="number" min="1" value={pricePerKg} onChange={(e) => setPricePerKg(e.target.value)} />
          </div>
          <Input label="Currency" value={offerCurrency} onChange={(e) => setOfferCurrency(e.target.value)} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={creating}>
              Create Offer
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
