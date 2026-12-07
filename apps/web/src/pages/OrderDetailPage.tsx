import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { OrderView } from '@khat/contracts';
import { normalizeApiError } from '../api/client.ts';
import { tradingApi } from '../api/trading.ts';
import { Badge } from '../components/ui/Badge.tsx';
import { Button } from '../components/ui/Button.tsx';
import { Card } from '../components/ui/Card.tsx';
import { Input, Select } from '../components/ui/Input.tsx';
import { ErrorState, LoadingState } from '../components/ui/StateViews.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';

export function OrderDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const { pushToast } = useToast();

  const [order, setOrder] = useState<OrderView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [handoverLocation, setHandoverLocation] = useState('');
  const [provider, setProvider] = useState<'CHAPA' | 'TELEBIRR'>('CHAPA');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError(null);
    try {
      setOrder(await tradingApi.getOrder(id));
    } catch (err) {
      setError(normalizeApiError(err).message);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const runAction = async (fn: () => Promise<unknown>, successTitle: string) => {
    setBusy(true);
    try {
      await fn();
      pushToast({ variant: 'success', title: successTitle });
      await load();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Action failed', description: normalizeApiError(err).message });
    } finally {
      setBusy(false);
    }
  };

  const handlePay = async () => {
    if (!order) return;
    setBusy(true);
    try {
      const res = await tradingApi.initiatePayment(order.id, provider);
      pushToast({ variant: 'success', title: 'Payment initiated', description: `Ref: ${res.payment.reference}` });
      if (res.payment.checkoutUrl) {
        window.open(res.payment.checkoutUrl, '_blank', 'noopener,noreferrer');
      }
      await load();
    } catch (err) {
      pushToast({ variant: 'error', title: 'Payment initiation failed', description: normalizeApiError(err).message });
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <LoadingState />;
  if (error || !order) return <ErrorState message={error ?? 'Order not found'} onRetry={() => void load()} />;

  const isSeller = user?.id === order.sellerId;
  const isBuyer = user?.id === order.buyerId;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link to="/orders" className="text-xs font-medium text-brand-600 hover:underline">
            ← Back to Orders
          </Link>
          <h1 className="mt-1 text-2xl font-bold text-slate-900">Order {order.reference}</h1>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={order.status === 'COMPLETED' ? 'success' : order.status === 'CANCELLED' ? 'danger' : 'info'}>
            {order.status}
          </Badge>
          <Badge tone={order.paymentStatus === 'PAID' ? 'success' : 'neutral'}>
            Payment: {order.paymentStatus}
          </Badge>
        </div>
      </div>

      <Card title="Order Summary">
        <dl className="grid gap-4 sm:grid-cols-3 text-sm">
          <div>
            <dt className="text-xs text-slate-500">Type</dt>
            <dd className="font-semibold text-slate-900">{order.type}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">Quantity</dt>
            <dd className="font-semibold text-slate-900">{(order.terms.quantityGrams / 1000).toFixed(1)} kg</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">Total Amount</dt>
            <dd className="font-semibold text-slate-900">
              {(order.amountMinor / 100).toFixed(2)} {order.currency}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">Delivery Terms</dt>
            <dd className="text-slate-700">{order.terms.deliveryTerms}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">Collection Terms</dt>
            <dd className="text-slate-700">{order.terms.collectionTerms}</dd>
          </div>
        </dl>

        <div className="mt-5 flex flex-wrap items-end gap-3 border-t border-slate-100 pt-4">
          {isBuyer && order.paymentRequired && order.status === 'PENDING_PAYMENT' && (
            <>
              <div className="w-44">
                <Select
                  label="Payment Provider"
                  value={provider}
                  onChange={(e) => setProvider(e.target.value as 'CHAPA' | 'TELEBIRR')}
                  options={[
                    { value: 'CHAPA', label: 'Chapa' },
                    { value: 'TELEBIRR', label: 'Telebirr' },
                  ]}
                />
              </div>
              <Button loading={busy} onClick={() => void handlePay()}>
                Pay Now
              </Button>
            </>
          )}

          {isSeller && order.status === 'CONFIRMED' && (
            <>
              <div className="w-56">
                <Input
                  label="Handover Location"
                  value={handoverLocation}
                  onChange={(e) => setHandoverLocation(e.target.value)}
                  placeholder="Station gate / cargo bay"
                />
              </div>
              <Button
                loading={busy}
                onClick={() =>
                  void runAction(
                    () => tradingApi.markReady(order.id, handoverLocation || undefined),
                    'Order marked ready for handover',
                  )
                }
              >
                Mark Ready for Handover
              </Button>
            </>
          )}

          {isBuyer && order.status === 'READY_FOR_HANDOVER' && (
            <Button
              loading={busy}
              onClick={() =>
                void runAction(() => tradingApi.completeOrder(order.id), 'Order completed')
              }
            >
              Confirm Receipt & Complete
            </Button>
          )}

          {(isBuyer || isSeller) &&
            ['PENDING_PAYMENT', 'CONFIRMED'].includes(order.status) &&
            order.paymentStatus !== 'PAID' && (
              <Button
                variant="danger"
                loading={busy}
                onClick={() =>
                  void runAction(
                    () => tradingApi.cancelOrder(order.id, 'Cancelled by party'),
                    'Order cancelled',
                  )
                }
              >
                Cancel Order
              </Button>
            )}
        </div>
      </Card>

      <Card title="Immutable Order History">
        <div className="space-y-3">
          {order.statusHistory.map((entry) => (
            <div key={entry.sequence} className="rounded-lg border border-slate-100 bg-slate-50 p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-slate-900">
                  #{entry.sequence} {entry.from ? `${entry.from} → ` : ''}
                  {entry.to}
                </span>
                <span className="text-slate-500">{new Date(entry.occurredAt).toLocaleString()}</span>
              </div>
              {entry.reason && <p className="mt-1 text-slate-700">{entry.reason}</p>}
              <p className="mt-1 font-mono text-[10px] text-slate-400 truncate">hash: {entry.hash}</p>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
