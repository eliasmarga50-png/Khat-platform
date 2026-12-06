import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { SupplyView } from '@khat/contracts';
import { normalizeApiError } from '../api/client.ts';
import { listingsApi } from '../api/listings.ts';
import { tradingApi } from '../api/trading.ts';
import { Badge } from '../components/ui/Badge.tsx';
import { Button } from '../components/ui/Button.tsx';
import { Card } from '../components/ui/Card.tsx';
import { Input } from '../components/ui/Input.tsx';
import { ErrorState, LoadingState } from '../components/ui/StateViews.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';

export function SupplyDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const { pushToast } = useToast();
  const navigate = useNavigate();

  const [supply, setSupply] = useState<SupplyView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Exporter offer form
  const [qtyKg, setQtyKg] = useState('10');
  const [pricePerKgEtb, setPricePerKgEtb] = useState('500');
  const [qualityReq, setQualityReq] = useState('Fresh Grade A');
  const [collectionTerms, setCollectionTerms] = useState('Kebele station pickup');
  const [deliveryTerms, setDeliveryTerms] = useState('Same-day dispatch');
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      setSupply(await listingsApi.getSupply(id));
    } catch (err) {
      setError(normalizeApiError(err).message);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleLifecycle = async (action: 'publish' | 'suspend' | 'close' | 'withdraw') => {
    if (!supply) return;
    try {
      if (action === 'publish') await listingsApi.publishSupply(supply.id);
      if (action === 'suspend') await listingsApi.suspendSupply(supply.id, 'Paused by representative');
      if (action === 'close') await listingsApi.closeSupply(supply.id, 'Closed by representative');
      if (action === 'withdraw') await listingsApi.withdrawSupply(supply.id, 'Withdrawn');
      pushToast({ variant: 'success', title: `Supply ${action}ed` });
      await load();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Action failed', description: normalizeApiError(err).message });
    }
  };

  const handlePhotoUpload = async (file: File | undefined) => {
    if (!file || !supply) return;
    try {
      await listingsApi.uploadSupplyPhoto(supply.id, file);
      pushToast({ variant: 'success', title: 'Photo uploaded' });
      await load();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Upload failed', description: normalizeApiError(err).message });
    }
  };

  const handleOpenNegotiation = async (event: FormEvent) => {
    event.preventDefault();
    if (!supply) return;
    setSubmitting(true);
    try {
      const neg = await tradingApi.createNegotiation(
        {
          stage: 'FARMER_TO_EXPORTER',
          resourceId: supply.id,
          terms: {
            quantityGrams: Math.round(Number(qtyKg) * 1000),
            pricePerKgMinor: Math.round(Number(pricePerKgEtb) * 100),
            currency: 'ETB',
            qualityRequirements: qualityReq,
            collectionTerms,
            deliveryTerms,
          },
        },
        `neg-sup-${supply.id}-${Date.now()}`,
      );
      pushToast({ variant: 'success', title: 'Offer submitted' });
      navigate(`/negotiations/${neg.id}`);
    } catch (err) {
      pushToast({ variant: 'error', title: 'Could not submit offer', description: normalizeApiError(err).message });
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) return <LoadingState />;
  if (error || !supply) return <ErrorState message={error ?? 'Supply not found'} onRetry={() => void load()} />;

  const isOwner = user?.id === supply.representativeId;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link to="/supplies" className="text-xs font-medium text-brand-600 hover:underline">
            ← Back to Supplies
          </Link>
          <h1 className="mt-1 text-2xl font-bold text-slate-900">{supply.stationName}</h1>
        </div>
        <Badge tone={supply.effectiveStatus === 'ACTIVE' ? 'success' : 'warning'}>
          {supply.effectiveStatus}
        </Badge>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Availability & Freshness">
          <dl className="grid grid-cols-2 gap-4 text-sm">
            <div>
              <dt className="text-xs text-slate-500">Available</dt>
              <dd className="font-semibold text-slate-900">{(supply.remainingGrams / 1000).toFixed(1)} kg</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Reserved / Sold</dt>
              <dd className="font-semibold text-slate-900">
                {(supply.reservedGrams / 1000).toFixed(1)} / {(supply.soldGrams / 1000).toFixed(1)} kg
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Harvested</dt>
              <dd className="text-slate-700">{new Date(supply.harvestAt).toLocaleString()}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Expires ({supply.freshnessWindowHours}h window)</dt>
              <dd className="text-slate-700">{new Date(supply.expiresAt).toLocaleString()}</dd>
            </div>
          </dl>
          {supply.notes && <p className="mt-4 text-sm text-slate-600">{supply.notes}</p>}

          {isOwner && (
            <div className="mt-5 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
              {(supply.status === 'DRAFT' || supply.status === 'SUSPENDED') && (
                <Button size="sm" onClick={() => void handleLifecycle('publish')}>
                  Publish
                </Button>
              )}
              {supply.status === 'ACTIVE' && (
                <Button size="sm" variant="secondary" onClick={() => void handleLifecycle('suspend')}>
                  Suspend
                </Button>
              )}
              {['DRAFT', 'ACTIVE', 'SUSPENDED'].includes(supply.status) && (
                <>
                  <Button size="sm" variant="secondary" onClick={() => void handleLifecycle('close')}>
                    Close
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => void handleLifecycle('withdraw')}>
                    Withdraw
                  </Button>
                </>
              )}
            </div>
          )}
        </Card>

        <Card title="Photos">
          {supply.photos.length === 0 ? (
            <p className="text-xs text-slate-500">No photos uploaded yet.</p>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              {supply.photos.map((photo) => (
                <img
                  key={photo.id}
                  src={photo.url}
                  alt="Khat supply"
                  className="h-32 w-full rounded-lg border border-slate-200 object-cover"
                />
              ))}
            </div>
          )}
          {isOwner && (
            <div className="mt-4">
              <label className="inline-block cursor-pointer rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">
                Upload Photo
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="hidden"
                  onChange={(e) => void handlePhotoUpload(e.target.files?.[0])}
                />
              </label>
            </div>
          )}
        </Card>
      </div>

      {user?.role === 'EXPORTER' && ['ACTIVE', 'PARTIALLY_RESERVED'].includes(supply.effectiveStatus) && (
        <Card title="Submit Purchase Offer (Workflow A)" description="Open a negotiation with this farmer representative">
          <form onSubmit={(e) => void handleOpenNegotiation(e)} className="grid gap-4 sm:grid-cols-2">
            <Input label="Quantity (kg)" type="number" min="0.5" step="0.5" value={qtyKg} onChange={(e) => setQtyKg(e.target.value)} />
            <Input label="Price per kg (ETB)" type="number" min="1" value={pricePerKgEtb} onChange={(e) => setPricePerKgEtb(e.target.value)} />
            <Input label="Quality requirements" value={qualityReq} onChange={(e) => setQualityReq(e.target.value)} />
            <Input label="Collection terms" value={collectionTerms} onChange={(e) => setCollectionTerms(e.target.value)} />
            <Input label="Delivery terms" value={deliveryTerms} onChange={(e) => setDeliveryTerms(e.target.value)} />
            <div className="flex items-end">
              <Button type="submit" loading={submitting}>
                Submit Offer
              </Button>
            </div>
          </form>
        </Card>
      )}
    </div>
  );
}
