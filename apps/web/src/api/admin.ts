import type {
  AuditEntryView,
  ExporterLicenseView,
  Paginated,
  StationView,
  UserView,
} from '@khat/contracts';
import { apiClient } from './client.ts';

export const adminApi = {
  async listUsers(
    params?: Record<string, string | number | undefined>,
  ): Promise<Paginated<UserView>> {
    const { data } = await apiClient.get<Paginated<UserView>>('/admin/users', { params });
    return data;
  },
  async createRepresentative(input: {
    email: string;
    password: string;
    fullName: string;
    phone?: string;
    stationIds: string[];
  }): Promise<UserView> {
    const { data } = await apiClient.post<UserView>('/admin/users/representatives', input);
    return data;
  },
  async updateUserStatus(id: string, status: 'ACTIVE' | 'PENDING' | 'SUSPENDED', reason: string) {
    const { data } = await apiClient.patch<UserView>(`/admin/users/${id}/status`, {
      status,
      reason,
    });
    return data;
  },
  async getUserAudit(id: string): Promise<Paginated<AuditEntryView>> {
    const { data } = await apiClient.get<Paginated<AuditEntryView>>(`/admin/users/${id}/audit`);
    return data;
  },
  async listStations(): Promise<StationView[]> {
    const { data } = await apiClient.get<{ items: StationView[] }>('/stations');
    return data.items;
  },
  async createStation(input: { name: string; kebele: string; woreda: string; region: string }) {
    const { data } = await apiClient.post<StationView>('/admin/stations', input);
    return data;
  },
  async updateStation(id: string, input: { isActive?: boolean; name?: string }) {
    const { data } = await apiClient.patch<StationView>(`/admin/stations/${id}`, input);
    return data;
  },
  async submitExporterLicense(input: {
    licenseNumber: string;
    issuingAuthority: string;
    expiresAt: string;
    notes?: string;
  }): Promise<ExporterLicenseView> {
    const { data } = await apiClient.post<ExporterLicenseView>('/exporter-licenses', input);
    return data;
  },
  async myExporterLicenses(): Promise<ExporterLicenseView[]> {
    const { data } = await apiClient.get<{ items: ExporterLicenseView[] }>('/exporter-licenses/me');
    return data.items;
  },
  async listLicenses(params?: Record<string, string | number | undefined>) {
    const { data } = await apiClient.get<Paginated<ExporterLicenseView>>(
      '/admin/exporter-licenses',
      { params },
    );
    return data;
  },
  async reviewLicense(id: string, decision: 'APPROVED' | 'REJECTED', reason: string) {
    const { data } = await apiClient.post<ExporterLicenseView>(
      `/admin/exporter-licenses/${id}/review`,
      { decision, reason },
    );
    return data;
  },
};
