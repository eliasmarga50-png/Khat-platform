import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { NegotiationView } from '@khat/contracts';
import { normalizeApiError } from '../api/client.ts';
import { tradingApi } from '../api/trading.ts';
import { Badge } from '../components/ui/Badge.tsx';
import { Button } from '../components/ui/Button.tsx';
import { Card } from '../components/ui/Card.tsx';
import { Input } from '../components/ui/Input.tsx';
import { Modal } from '../components/ui/Modal.tsx';
import { ErrorState, LoadingState } from '../components/ui/StateViews.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';

export function NegotiationDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const { pushToast } = useToast();
  const navigate = useNavigate();

  const [neg, setNeg] = useState<NegotiationView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [counterOpen, setCounterOpen] = useState(false);
  const [qtyKg, setQtyKg] = useState('');
  const [priceMajor, setPriceMajor] = useState('');
  const [deliveryTerms, setDeliveryTerms] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      const data = await tradingApi.getNegotiation(id);
      setNeg(data);
      setQtyKg((data.currentTerms.quantityGrams / 1000).toString());
      setPriceMajor((data.currentTerms.pricePerKgMinor / 100).toString());
      setDeliveryTerms(data.currentTerms.deliveryTerms);
    } catch (err) {
      setError(normalizeApiError(err).message);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleAccept = async () => {
    if (!neg) return;
    setBusy(true);
    try {
      const res = await tradingApi.acceptTerms(neg.id, neg.termsVersion, `acc-${neg.id}-${neg.termsVersion}`);
      pushToast({ variant: 'success', title: 'Terms accepted', description: `Order ${res.order.reference} created.` });
      navigate(`/orders/${res.order.id}`);
    } catch (err) {
      pushToast({ variant: 'error', title: 'Accept failed', description: normalizeApiError(err).message });
    } finally {
      setBusy(false);
    }
  };

  const handleCounter = async (event: FormEvent) => {
    event.preventDefault();
    if (!neg) return;
    setBusy(true);
    try {
      await tradingApi.proposeTerms(neg.id, {
        termsVersion: neg.termsVersion,
        terms: {
          ...neg.currentTerms,
          quantityGrams: Math.round(Number(qtyKg) * 1000),
          pricePerKgMinor: Math.round(Number(priceMajor) * 100),
          deliveryTerms,
        },
        ...(message.trim() ? { message: message.trim() } : {}),
      });
      pushToast({ variant: 'success', title: 'Counteroffer sent' });
      setCounterOpen(false);
      setMessage('');
      await load();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Counteroffer failed', description: normalizeApiError(err).message });
    } finally {
      setBusy(false);
    }
  };

  const handleClose = async (mode: 'decline' | 'withdraw') => {
    if (!neg) return;
    setBusy(true);
    try {
      if (mode === 'decline') await tradingApi.declineNegotiation(neg.id, 'Declined by party');
      else await tradingApi.withdrawNegotiation(neg.id, 'Withdrawn by party');
      pushToast({ variant: 'info', title: `Negotiation ${mode}d` });
      await load();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Action failed', description: normalizeApiError(err).message });
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <LoadingState />;
  if (error || !neg) return <ErrorState message={error ?? 'Negotiation not found'} onRetry={() => void load()} />;

  const isMyTurn = neg.currentTurnUserId === user?.id;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link to="/negotiations" className="text-xs font-medium text-brand-600 hover:underline">
            ← Back to Negotiations
          </Link>
          <h1 className="mt-1 text-2xl font-bold text-slate-900">
            {neg.stage === 'FARMER_TO_EXPORTER' ? 'Farmer → Exporter' : 'Exporter → Buyer'} Negotiation
          </h1>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={neg.status === 'OPEN' ? 'info' : neg.status === 'ACCEPTED' ? 'success' : 'neutral'}>
            {neg.status}
          </Badge>
          {neg.status === 'OPEN' && (
            <Badge tone={isMyTurn ? 'success' : 'warning'}>
              {isMyTurn ? 'Your turn' : 'Waiting on counterparty'}
            </Badge>
          )}
        </div>
      </div>

      <Card title={`Current Terms (v${neg.termsVersion})`}>
        <dl className="grid gap-4 sm:grid-cols-3 text-sm">
          <div>
            <dt className="text-xs text-slate-500">Quantity</dt>
            <dd className="font-semibold text-slate-900">{(neg.currentTerms.quantityGrams / 1000).toFixed(1)} kg</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">Price per kg</dt>
            <dd className="font-semibold text-slate-900">
              {(neg.currentTerms.pricePerKgMinor / 100).toFixed(2)} {neg.currentTerms.currency}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">Delivery Terms</dt>
            <dd className="text-slate-800">{neg.currentTerms.deliveryTerms}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">Collection Terms</dt>
            <dd className="text-slate-800">{neg.currentTerms.collectionTerms}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">Quality Requirements</dt>
            <dd className="text-slate-800">{neg.currentTerms.qualityRequirements}</dd>
          </div>
        </dl>

        {neg.orderId && (
          <div className="mt-4">
            <Link to={`/orders/${neg.orderId}`} className="text-sm font-semibold text-brand-600 hover:underline">
              View Created Order →
            </Link>
          </div>
        )}

        {neg.allowedActions.length > 0 && (
          <div className="mt-5 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
            {neg.allowedActions.includes('ACCEPT') && (
              <Button loading={busy} onClick={() => void handleAccept()}>
                Accept Terms
              </Button>
            )}
            {neg.allowedActions.includes('PROPOSE') && (
              <Button variant="secondary" disabled={busy} onClick={() => setCounterOpen(true)}>
                Send Counteroffer
              </Button>
            )}
            {neg.allowedActions.includes('DECLINE') && (
              <Button variant="danger" disabled={busy} onClick={() => void handleClose('decline')}>
                Decline
              </Button>
            )}
            {neg.allowedActions.includes('WITHDRAW') && (
              <Button variant="ghost" disabled={busy} onClick={() => void handleClose('withdraw')}>
                Withdraw
              </Button>
            )}
          </div>
        )}
      </Card>

      <Card title="Immutable Negotiation History">
        <div className="space-y-3">
          {neg.history.map((entry) => (
            <div key={entry.sequence} className="rounded-lg border border-slate-100 bg-slate-50 p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-slate-900">
                  #{entry.sequence} {entry.action}
                </span>
                <span className="text-slate-500">{new Date(entry.occurredAt).toLocaleString()}</span>
              </div>
              {entry.message && <p className="mt-1 text-slate-700">{entry.message}</p>}
              <p className="mt-1 font-mono text-[10px] text-slate-400 truncate">hash: {entry.hash}</p>
            </div>
          ))}
        </div>
      </Card>

      <Modal open={counterOpen} title="Send Counteroffer" onClose={() => setCounterOpen(false)}>
        <form onSubmit={(e) => void handleCounter(e)} className="space-y-4">
          <Input label="Quantity (kg)" type="number" min="0.5" step="0.5" value={qtyKg} onChange={(e) => setQtyKg(e.target.value)} />
          <Input
            label={`Price per kg (${neg.currentTerms.currency})`}
            type="number"
            min="1"
            value={priceMajor}
            onChange={(e) => setPriceMajor(e.target.value)}
          />
          <Input label="Delivery Terms" value={deliveryTerms} onChange={(e) => setDeliveryTerms(e.target.value)} />
          <Input label="Message (optional)" value={message} onChange={(e) => setMessage(e.target.value)} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setCounterOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              Submit Counteroffer
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
