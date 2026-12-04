import type { Paginated, PaymentConfigView, PaymentIntentView } from '@khat/contracts';
import { apiClient } from './client.ts';

export const paymentsApi = {
  async getConfig(): Promise<PaymentConfigView> {
    const { data } = await apiClient.get<PaymentConfigView>('/payments/config');
    return data;
  },
  async listPayments(
    params?: Record<string, string | number | undefined>,
  ): Promise<Paginated<PaymentIntentView>> {
    const { data } = await apiClient.get<Paginated<PaymentIntentView>>('/payments', { params });
    return data;
  },
  async refreshPayment(id: string): Promise<PaymentIntentView> {
    const { data } = await apiClient.post<PaymentIntentView>(`/payments/${id}/refresh`);
    return data;
  },
};
