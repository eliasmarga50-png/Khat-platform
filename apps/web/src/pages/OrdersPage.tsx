import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { OrderView } from '@khat/contracts';
import { normalizeApiError } from '../api/client.ts';
import { tradingApi } from '../api/trading.ts';
import { Badge } from '../components/ui/Badge.tsx';
import { Button } from '../components/ui/Button.tsx';
import { Card } from '../components/ui/Card.tsx';
import { Select } from '../components/ui/Input.tsx';
import { DataTable } from '../components/ui/Table.tsx';

export function OrdersPage() {
  const [rows, setRows] = useState<OrderView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [type, setType] = useState('');
  const [status, setStatus] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await tradingApi.listOrders({
        type: type || undefined,
        status: status || undefined,
      });
      setRows(res.items);
    } catch (err) {
      setError(normalizeApiError(err).message);
    } finally {
      setLoading(false);
    }
  }, [type, status]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Orders</h1>
        <p className="text-sm text-slate-600">Track purchase and export sale orders through handover and completion</p>
      </div>

      <Card>
        <div className="mb-4 grid gap-3 sm:grid-cols-3">
          <Select
            label="Order Type"
            value={type}
            onChange={(e) => setType(e.target.value)}
            options={[
              { value: '', label: 'All types' },
              { value: 'PURCHASE', label: 'Farmer Purchase' },
              { value: 'SALE', label: 'Export Sale' },
            ]}
          />
          <Select
            label="Status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            options={[
              { value: '', label: 'All statuses' },
              { value: 'PENDING_PAYMENT', label: 'Pending Payment' },
              { value: 'CONFIRMED', label: 'Confirmed' },
              { value: 'READY_FOR_HANDOVER', label: 'Ready for Handover' },
              { value: 'COMPLETED', label: 'Completed' },
              { value: 'CANCELLED', label: 'Cancelled' },
            ]}
          />
          <div className="flex items-end">
            <Button variant="secondary" onClick={() => void load()}>
              Refresh
            </Button>
          </div>
        </div>

        <DataTable
          loading={loading}
          error={error}
          onRetry={() => void load()}
          rows={rows}
          rowKey={(r) => r.id}
          emptyTitle="No orders yet"
          emptyDescription="Accepted negotiations create orders here."
          columns={[
            {
              key: 'ref',
              header: 'Reference',
              render: (r) => (
                <Link to={`/orders/${r.id}`} className="font-semibold text-brand-700 hover:underline">
                  {r.reference}
                </Link>
              ),
            },
            { key: 'type', header: 'Type', render: (r) => r.type },
            {
              key: 'amount',
              header: 'Amount',
              render: (r) => `${(r.amountMinor / 100).toFixed(2)} ${r.currency}`,
            },
            {
              key: 'status',
              header: 'Order Status',
              render: (r) => (
                <Badge tone={r.status === 'COMPLETED' ? 'success' : r.status === 'CANCELLED' ? 'danger' : 'info'}>
                  {r.status}
                </Badge>
              ),
            },
            {
              key: 'payment',
              header: 'Payment',
              render: (r) => <Badge tone={r.paymentStatus === 'PAID' ? 'success' : 'neutral'}>{r.paymentStatus}</Badge>,
            },
            {
              key: 'action',
              header: '',
              render: (r) => (
                <Link to={`/orders/${r.id}`} className="text-xs font-semibold text-brand-600 hover:text-brand-700">
                  Track
                </Link>
              ),
            },
          ]}
        />
      </Card>
    </div>
  );
}
