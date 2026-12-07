import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { ExporterLicenseView, OfferAllocationView } from '@khat/contracts';
import { adminApi } from '../api/admin.ts';
import { normalizeApiError } from '../api/client.ts';
import { listingsApi } from '../api/listings.ts';
import { Badge } from '../components/ui/Badge.tsx';
import { Button } from '../components/ui/Button.tsx';
import { Card } from '../components/ui/Card.tsx';
import { Input } from '../components/ui/Input.tsx';
import { Modal } from '../components/ui/Modal.tsx';
import { DataTable } from '../components/ui/Table.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import { useToast } from '../context/ToastContext.tsx';

export function InventoryPage() {
  const { user, refreshUser } = useAuth();
  const { pushToast } = useToast();

  const [allocations, setAllocations] = useState<OfferAllocationView[]>([]);
  const [licenses, setLicenses] = useState<ExporterLicenseView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [licenseModal, setLicenseModal] = useState(false);
  const [licenseNumber, setLicenseNumber] = useState('');
  const [issuingAuthority, setIssuingAuthority] = useState('Ministry of Trade');
  const [expiresAt, setExpiresAt] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [inv, lics] = await Promise.all([
        listingsApi.listInventory(),
        adminApi.myExporterLicenses(),
      ]);
      setAllocations(inv.items);
      setLicenses(lics);
    } catch (err) {
      setError(normalizeApiError(err).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSubmitLicense = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    try {
      await adminApi.submitExporterLicense({
        licenseNumber,
        issuingAuthority,
        expiresAt: new Date(expiresAt).toISOString(),
      });
      pushToast({ variant: 'success', title: 'Exporter license submitted for review' });
      setLicenseModal(false);
      await Promise.all([load(), refreshUser()]);
    } catch (err) {
      pushToast({ variant: 'error', title: 'Submission failed', description: normalizeApiError(err).message });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Purchased Inventory & License</h1>
          <p className="text-sm text-slate-600">
            Manage farmer-purchased stock and your exporter verification status
          </p>
        </div>
        {user?.exporterVerificationStatus !== 'APPROVED' && (
          <Button onClick={() => setLicenseModal(true)}>Submit Export License</Button>
        )}
      </div>

      <Card title="Purchased Inventory Allocations">
        <DataTable
          loading={loading}
          error={error}
          onRetry={() => void load()}
          rows={allocations}
          rowKey={(r) => r.id}
          emptyTitle="No purchased inventory yet"
          emptyDescription="Completed farmer-to-exporter orders appear here for creating export offers."
          columns={[
            { key: 'order', header: 'Purchase Order', render: (r) => r.sourcePurchaseOrderId },
            { key: 'total', header: 'Purchased (kg)', render: (r) => (r.totalGrams / 1000).toFixed(1) },
            { key: 'alloc', header: 'Allocated (kg)', render: (r) => (r.allocatedGrams / 1000).toFixed(1) },
            { key: 'free', header: 'Available (kg)', render: (r) => (r.unallocatedGrams / 1000).toFixed(1) },
          ]}
        />
      </Card>

      <Card title="Exporter License Submissions">
        <DataTable
          loading={loading}
          rows={licenses}
          rowKey={(r) => r.id}
          emptyTitle="No license submissions"
          emptyDescription="Submit your export license to unlock publishing offers to foreign buyers."
          columns={[
            { key: 'num', header: 'License #', render: (r) => r.licenseNumber },
            { key: 'auth', header: 'Authority', render: (r) => r.issuingAuthority },
            { key: 'status', header: 'Status', render: (r) => <Badge tone={r.effectiveStatus === 'APPROVED' ? 'success' : 'warning'}>{r.effectiveStatus}</Badge> },
            { key: 'reason', header: 'Review Notes', render: (r) => r.reviewReason ?? '—' },
          ]}
        />
      </Card>

      <Modal open={licenseModal} title="Submit Export License" onClose={() => setLicenseModal(false)}>
        <form onSubmit={(e) => void handleSubmitLicense(e)} className="space-y-4">
          <Input label="License Number" value={licenseNumber} onChange={(e) => setLicenseNumber(e.target.value)} />
          <Input label="Issuing Authority" value={issuingAuthority} onChange={(e) => setIssuingAuthority(e.target.value)} />
          <Input label="Expiration Date" type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setLicenseModal(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={submitting}>
              Submit for Verification
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
