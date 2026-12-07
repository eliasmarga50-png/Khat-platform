import { useCallback, useEffect, useState } from 'react';
import type {
  ExporterLicenseView,
  NegotiationView,
  OfferAllocationView,
  OfferView,
  OrderView,
  PaymentIntentView,
  StationView,
  SupplyView,
  UserView,
} from '@khat/contracts';
import { adminApi } from '../api/admin.ts';
import { normalizeApiError } from '../api/client.ts';
import { listingsApi } from '../api/listings.ts';
import { paymentsApi } from '../api/payments.ts';
import { tradingApi } from '../api/trading.ts';
import { Badge } from '../components/ui/Badge.tsx';
import { Card } from '../components/ui/Card.tsx';
import { DataTable, type Column } from '../components/ui/Table.tsx';

function useAsyncList<T>(loader: () => Promise<T[]>) {
  const [rows, setRows] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRows(await loader());
    } catch (err) {
      setError(normalizeApiError(err).message);
    } finally {
      setLoading(false);
    }
  }, [loader]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { rows, loading, error, reload };
}

function ListSection<T>({
  title,
  description,
  loader,
  columns,
  rowKey,
  emptyTitle,
  emptyDescription,
}: {
  title: string;
  description: string;
  loader: () => Promise<T[]>;
  columns: Column<T>[];
  rowKey: (row: T) => string;
  emptyTitle: string;
  emptyDescription: string;
}) {
  const { rows, loading, error, reload } = useAsyncList(loader);
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">{title}</h1>
        <p className="text-sm text-slate-600">{description}</p>
      </div>
      <Card>
        <DataTable
          loading={loading}
          error={error}
          onRetry={() => void reload()}
          rows={rows}
          rowKey={rowKey}
          columns={columns}
          emptyTitle={emptyTitle}
          emptyDescription={emptyDescription}
        />
      </Card>
    </div>
  );
}

export function SuppliesPage() {
  const loader = useCallback(async () => (await listingsApi.listSupplies()).items, []);
  return (
    <ListSection<SupplyView>
      title="Kebele Supplies"
      description="Fresh khat supply listings and remaining 48-hour freshness windows"
      loader={loader}
      rowKey={(r) => r.id}
      emptyTitle="No supply listings"
      emptyDescription="Active kebele supply listings will appear here."
      columns={[
        { key: 'station', header: 'Station', render: (r) => r.stationName },
        { key: 'qty', header: 'Remaining (g)', render: (r) => r.remainingGrams.toLocaleString() },
        { key: 'status', header: 'Status', render: (r) => <Badge tone="info">{r.effectiveStatus}</Badge> },
        { key: 'expires', header: 'Expires', render: (r) => new Date(r.expiresAt).toLocaleString() },
      ]}
    />
  );
}

export function OffersPage() {
  const loader = useCallback(async () => (await listingsApi.listOffers()).items, []);
  return (
    <ListSection<OfferView>
      title="Export Offers"
      description="Verified exporter inventory offers for foreign buyers"
      loader={loader}
      rowKey={(r) => r.id}
      emptyTitle="No export offers"
      emptyDescription="Published export offers will appear here."
      columns={[
        { key: 'title', header: 'Title', render: (r) => r.title },
        { key: 'qty', header: 'Remaining (g)', render: (r) => r.remainingGrams.toLocaleString() },
        { key: 'price', header: 'Price / kg', render: (r) => `${(r.pricePerKgMinor / 100).toFixed(2)} ${r.currency}` },
        { key: 'status', header: 'Status', render: (r) => <Badge tone="info">{r.effectiveStatus}</Badge> },
      ]}
    />
  );
}

export function InventoryPage() {
  const loader = useCallback(async () => (await listingsApi.listInventory()).items, []);
  return (
    <ListSection<OfferAllocationView>
      title="Purchased Inventory"
      description="Track completed farmer purchases and unallocated export inventory"
      loader={loader}
      rowKey={(r) => r.id}
      emptyTitle="No purchased inventory"
      emptyDescription="Completed farmer-to-exporter purchase orders appear here."
      columns={[
        { key: 'order', header: 'Purchase Order', render: (r) => r.sourcePurchaseOrderId },
        { key: 'total', header: 'Total (g)', render: (r) => r.totalGrams.toLocaleString() },
        { key: 'allocated', header: 'Allocated (g)', render: (r) => r.allocatedGrams.toLocaleString() },
        { key: 'free', header: 'Available (g)', render: (r) => r.unallocatedGrams.toLocaleString() },
      ]}
    />
  );
}

export function NegotiationsPage() {
  const loader = useCallback(async () => (await tradingApi.listNegotiations()).items, []);
  return (
    <ListSection<NegotiationView>
      title="Negotiations"
      description="Active offers, counteroffers, and agreements"
      loader={loader}
      rowKey={(r) => r.id}
      emptyTitle="No negotiations"
      emptyDescription="Start a negotiation from an active supply or export offer."
      columns={[
        { key: 'stage', header: 'Stage', render: (r) => r.stage },
        { key: 'qty', header: 'Quantity (g)', render: (r) => r.currentTerms.quantityGrams.toLocaleString() },
        { key: 'price', header: 'Price / kg', render: (r) => `${(r.currentTerms.pricePerKgMinor / 100).toFixed(2)} ${r.currentTerms.currency}` },
        { key: 'status', header: 'Status', render: (r) => <Badge tone="info">{r.status}</Badge> },
      ]}
    />
  );
}

export function OrdersPage() {
  const loader = useCallback(async () => (await tradingApi.listOrders()).items, []);
  return (
    <ListSection<OrderView>
      title="Orders"
      description="Purchase and sale orders across both trading stages"
      loader={loader}
      rowKey={(r) => r.id}
      emptyTitle="No orders yet"
      emptyDescription="Accepted negotiations automatically create orders here."
      columns={[
        { key: 'ref', header: 'Reference', render: (r) => r.reference },
        { key: 'type', header: 'Type', render: (r) => r.type },
        { key: 'amount', header: 'Amount', render: (r) => `${(r.amountMinor / 100).toFixed(2)} ${r.currency}` },
        { key: 'status', header: 'Status', render: (r) => <Badge tone="info">{r.status}</Badge> },
      ]}
    />
  );
}

export function PaymentsPage() {
  const loader = useCallback(async () => (await paymentsApi.listPayments()).items, []);
  return (
    <ListSection<PaymentIntentView>
      title="Payments"
      description="Payment intents, provider references, and settlement statuses"
      loader={loader}
      rowKey={(r) => r.id}
      emptyTitle="No payments"
      emptyDescription="Payment records for orders will appear here."
      columns={[
        { key: 'ref', header: 'Reference', render: (r) => r.reference },
        { key: 'provider', header: 'Provider', render: (r) => r.provider },
        { key: 'amount', header: 'Amount', render: (r) => `${(r.amountMinor / 100).toFixed(2)} ${r.currency}` },
        { key: 'status', header: 'Status', render: (r) => <Badge tone="info">{r.status}</Badge> },
      ]}
    />
  );
}

export function AdminUsersPage() {
  const loader = useCallback(async () => (await adminApi.listUsers()).items, []);
  return (
    <ListSection<UserView>
      title="Users & Roles"
      description="Manage platform accounts, statuses, and role assignments"
      loader={loader}
      rowKey={(r) => r.id}
      emptyTitle="No users found"
      emptyDescription="Registered platform users will appear here."
      columns={[
        { key: 'name', header: 'Name', render: (r) => r.fullName },
        { key: 'email', header: 'Email', render: (r) => r.email },
        { key: 'role', header: 'Role', render: (r) => <Badge tone="info">{r.role}</Badge> },
        { key: 'status', header: 'Status', render: (r) => <Badge tone={r.status === 'ACTIVE' ? 'success' : 'danger'}>{r.status}</Badge> },
      ]}
    />
  );
}

export function AdminStationsPage() {
  const loader = useCallback(async () => adminApi.listStations(), []);
  return (
    <ListSection<StationView>
      title="Kebele Stations"
      description="Active collection stations assigned to farmer representatives"
      loader={loader}
      rowKey={(r) => r.id}
      emptyTitle="No stations"
      emptyDescription="Create kebele collection stations to assign representatives."
      columns={[
        { key: 'name', header: 'Station', render: (r) => r.name },
        { key: 'kebele', header: 'Kebele', render: (r) => r.kebele },
        { key: 'woreda', header: 'Woreda', render: (r) => r.woreda },
        { key: 'region', header: 'Region', render: (r) => r.region },
      ]}
    />
  );
}

export function AdminLicensesPage() {
  const loader = useCallback(async () => (await adminApi.listLicenses()).items, []);
  return (
    <ListSection<ExporterLicenseView>
      title="Exporter Licenses"
      description="Review and verify exporter license submissions"
      loader={loader}
      rowKey={(r) => r.id}
      emptyTitle="No license submissions"
      emptyDescription="Exporter license submissions awaiting review will appear here."
      columns={[
        { key: 'number', header: 'License #', render: (r) => r.licenseNumber },
        { key: 'authority', header: 'Authority', render: (r) => r.issuingAuthority },
        { key: 'status', header: 'Status', render: (r) => <Badge tone="warning">{r.effectiveStatus}</Badge> },
        { key: 'expires', header: 'Expires', render: (r) => new Date(r.expiresAt).toLocaleDateString() },
      ]}
    />
  );
}
