import type {
  CreateNegotiationInput,
  NegotiationView,
  OrderView,
  Paginated,
  PaymentIntentView,
  ProposeTermsInput,
} from '@khat/contracts';
import { apiClient } from './client.ts';

export const tradingApi = {
  async listNegotiations(
    params?: Record<string, string | number | undefined>,
  ): Promise<Paginated<NegotiationView>> {
    const { data } = await apiClient.get<Paginated<NegotiationView>>('/negotiations', { params });
    return data;
  },
  async getNegotiation(id: string): Promise<NegotiationView> {
    const { data } = await apiClient.get<NegotiationView>(`/negotiations/${id}`);
    return data;
  },
  async createNegotiation(
    input: CreateNegotiationInput,
    idempotencyKey: string,
  ): Promise<NegotiationView> {
    const { data } = await apiClient.post<NegotiationView>('/negotiations', input, {
      headers: { 'Idempotency-Key': idempotencyKey },
    });
    return data;
  },
  async proposeTerms(id: string, input: ProposeTermsInput): Promise<NegotiationView> {
    const { data } = await apiClient.post<NegotiationView>(`/negotiations/${id}/proposals`, input);
    return data;
  },
  async acceptTerms(id: string, termsVersion: number, idempotencyKey: string, note?: string) {
    const { data } = await apiClient.post<{ order: OrderView; negotiation: NegotiationView }>(
      `/negotiations/${id}/accept`,
      { termsVersion, note },
      { headers: { 'Idempotency-Key': idempotencyKey } },
    );
    return data;
  },
  async declineNegotiation(id: string, reason: string): Promise<NegotiationView> {
    const { data } = await apiClient.post<NegotiationView>(`/negotiations/${id}/decline`, {
      reason,
    });
    return data;
  },
  async withdrawNegotiation(id: string, reason: string): Promise<NegotiationView> {
    const { data } = await apiClient.post<NegotiationView>(`/negotiations/${id}/withdraw`, {
      reason,
    });
    return data;
  },
  async listOrders(
    params?: Record<string, string | number | undefined>,
  ): Promise<Paginated<OrderView>> {
    const { data } = await apiClient.get<Paginated<OrderView>>('/orders', { params });
    return data;
  },
  async getOrder(id: string): Promise<OrderView> {
    const { data } = await apiClient.get<OrderView>(`/orders/${id}`);
    return data;
  },
  async markReady(id: string, handoverLocation?: string, note?: string): Promise<OrderView> {
    const { data } = await apiClient.post<OrderView>(`/orders/${id}/ready`, {
      handoverLocation,
      note,
    });
    return data;
  },
  async completeOrder(id: string, reason?: string): Promise<OrderView> {
    const { data } = await apiClient.post<OrderView>(`/orders/${id}/complete`, { reason });
    return data;
  },
  async cancelOrder(id: string, reason?: string): Promise<OrderView> {
    const { data } = await apiClient.post<OrderView>(`/orders/${id}/cancel`, { reason });
    return data;
  },
  async initiatePayment(id: string, provider: 'CHAPA' | 'TELEBIRR'): Promise<{ payment: PaymentIntentView }> {
    const { data } = await apiClient.post<{ payment: PaymentIntentView }>(
      `/orders/${id}/payment`,
      { provider },
    );
    return data;
  },
};
