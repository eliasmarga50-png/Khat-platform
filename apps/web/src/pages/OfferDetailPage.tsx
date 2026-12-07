import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { OfferView } from '@khat/contracts';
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

export function OfferDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const { pushToast } = useToast();
  const navigate = useNavigate();

  const [offer, setOffer] = useState<OfferView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [qtyKg, setQtyKg] = useState('10');
  const [pricePerKgMajor, setPricePerKgMajor] = useState('45');
  const [qualityReq, setQualityReq] = useState('Export Grade A');
  const [collectionTerms, setCollectionTerms] = useState('Bole Air Cargo Terminal');
  const [deliveryTerms, setDeliveryTerms] = useState('CIF');
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const data = await listingsApi.getOffer(id);
      setOffer(data);
      setPricePerKgMajor((data.pricePerKgMinor / 100).toString());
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
    if (!offer) return;
    try {
      if (action === 'publish') await listingsApi.publishOffer(offer.id);
      if (action === 'suspend') await listingsApi.suspendOffer(offer.id, 'Paused by exporter');
      if (action === 'close') await listingsApi.closeOffer(offer.id, 'Closed by exporter');
      if (action === 'withdraw') await listingsApi.withdrawOffer(offer.id, 'Withdrawn');
      pushToast({ variant: 'success', title: `Offer ${action}ed` });
      await load();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Action failed', description: normalizeApiError(err).message });
    }
  };

  const handleOpenNegotiation = async (event: FormEvent) => {
    event.preventDefault();
    if (!offer) return;
    setSubmitting(true);
    try {
      const neg = await tradingApi.createNegotiation(
        {
          stage: 'EXPORTER_TO_BUYER',
          resourceId: offer.id,
          terms: {
            quantityGrams: Math.round(Number(qtyKg) * 1000),
            pricePerKgMinor: Math.round(Number(pricePerKgMajor) * 100),
            currency: offer.currency,
            qualityRequirements: qualityReq,
            collectionTerms,
            deliveryTerms,
          },
        },
        `neg-off-${offer.id}-${Date.now()}`,
      );
      pushToast({ variant: 'success', title: 'Purchase offer submitted' });
      navigate(`/negotiations/${neg.id}`);
    } catch (err) {
      pushToast({ variant: 'error', title: 'Could not submit offer', description: normalizeApiError(err).message });
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) return <LoadingState />;
  if (error || !offer) return <ErrorState message={error ?? 'Offer not found'} onRetry={() => void load()} />;

  const isOwner = user?.id === offer.exporterId;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link to="/offers" className="text-xs font-medium text-brand-600 hover:underline">
            ← Back to Export Offers
          </Link>
          <h1 className="mt-1 text-2xl font-bold text-slate-900">{offer.title}</h1>
        </div>
        <Badge tone={offer.effectiveStatus === 'ACTIVE' ? 'success' : 'warning'}>
          {offer.effectiveStatus}
        </Badge>
      </div>

      <Card title="Offer Details">
        <dl className="grid gap-4 sm:grid-cols-3 text-sm">
          <div>
            <dt className="text-xs text-slate-500">Available</dt>
            <dd className="font-semibold text-slate-900">{(offer.remainingGrams / 1000).toFixed(1)} kg</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">Listed Price</dt>
            <dd className="font-semibold text-slate-900">
              {(offer.pricePerKgMinor / 100).toFixed(2)} {offer.currency}/kg
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">Available Until</dt>
            <dd className="text-slate-700">{new Date(offer.availableUntil).toLocaleString()}</dd>
          </div>
        </dl>
        {offer.description && <p className="mt-4 text-sm text-slate-600">{offer.description}</p>}

        {isOwner && (
          <div className="mt-5 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
            {(offer.status === 'DRAFT' || offer.status === 'SUSPENDED') && (
              <Button size="sm" onClick={() => void handleLifecycle('publish')}>
                Publish
              </Button>
            )}
            {offer.status === 'ACTIVE' && (
              <Button size="sm" variant="secondary" onClick={() => void handleLifecycle('suspend')}>
                Suspend
              </Button>
            )}
            {['DRAFT', 'ACTIVE', 'SUSPENDED'].includes(offer.status) && (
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

      {user?.role === 'BUYER' && ['ACTIVE', 'PARTIALLY_RESERVED'].includes(offer.effectiveStatus) && (
        <Card title="Submit Purchase Offer (Workflow B)" description="Negotiate terms with this licensed exporter">
          <form onSubmit={(e) => void handleOpenNegotiation(e)} className="grid gap-4 sm:grid-cols-2">
            <Input label="Quantity (kg)" type="number" min="0.5" step="0.5" value={qtyKg} onChange={(e) => setQtyKg(e.target.value)} />
            <Input label={`Price per kg (${offer.currency})`} type="number" min="1" value={pricePerKgMajor} onChange={(e) => setPricePerKgMajor(e.target.value)} />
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
