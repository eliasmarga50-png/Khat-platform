import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { NegotiationView } from '@khat/contracts';
import { normalizeApiError } from '../api/client.ts';
import { tradingApi } from '../api/trading.ts';
import { Badge } from '../components/ui/Badge.tsx';
import { Button } from '../components/ui/Button.tsx';
import { Card } from '../components/ui/Card.tsx';
import { Select } from '../components/ui/Input.tsx';
import { DataTable } from '../components/ui/Table.tsx';

export function NegotiationsPage() {
  const [rows, setRows] = useState<NegotiationView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stage, setStage] = useState('');
  const [status, setStatus] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await tradingApi.listNegotiations({
        stage: stage || undefined,
        status: status || undefined,
      });
      setRows(res.items);
    } catch (err) {
      setError(normalizeApiError(err).message);
    } finally {
      setLoading(false);
    }
  }, [stage, status]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Negotiations</h1>
        <p className="text-sm text-slate-600">Review offers, send counteroffers, and finalize agreements</p>
      </div>

      <Card>
        <div className="mb-4 grid gap-3 sm:grid-cols-3">
          <Select
            label="Stage"
            value={stage}
            onChange={(e) => setStage(e.target.value)}
            options={[
              { value: '', label: 'All stages' },
              { value: 'FARMER_TO_EXPORTER', label: 'Farmer → Exporter' },
              { value: 'EXPORTER_TO_BUYER', label: 'Exporter → Buyer' },
            ]}
          />
          <Select
            label="Status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            options={[
              { value: '', label: 'All statuses' },
              { value: 'OPEN', label: 'Open' },
              { value: 'ACCEPTED', label: 'Accepted' },
              { value: 'DECLINED', label: 'Declined' },
              { value: 'WITHDRAWN', label: 'Withdrawn' },
              { value: 'EXPIRED', label: 'Expired' },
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
          emptyTitle="No negotiations found"
          emptyDescription="Submit an offer on a supply listing or export offer to begin negotiating."
          columns={[
            {
              key: 'stage',
              header: 'Stage',
              render: (r) => (
                <Link to={`/negotiations/${r.id}`} className="font-semibold text-brand-700 hover:underline">
                  {r.stage === 'FARMER_TO_EXPORTER' ? 'Farmer → Exporter' : 'Exporter → Buyer'}
                </Link>
              ),
            },
            {
              key: 'qty',
              header: 'Quantity',
              render: (r) => `${(r.currentTerms.quantityGrams / 1000).toFixed(1)} kg`,
            },
            {
              key: 'price',
              header: 'Price / kg',
              render: (r) => `${(r.currentTerms.pricePerKgMinor / 100).toFixed(2)} ${r.currentTerms.currency}`,
            },
            { key: 'ver', header: 'Version', render: (r) => `v${r.termsVersion}` },
            {
              key: 'status',
              header: 'Status',
              render: (r) => (
                <Badge tone={r.status === 'OPEN' ? 'info' : r.status === 'ACCEPTED' ? 'success' : 'neutral'}>
                  {r.status}
                </Badge>
              ),
            },
            {
              key: 'action',
              header: '',
              render: (r) => (
                <Link to={`/negotiations/${r.id}`} className="text-xs font-semibold text-brand-600 hover:text-brand-700">
                  Open
                </Link>
              ),
            },
          ]}
        />
      </Card>
    </div>
  );
}
