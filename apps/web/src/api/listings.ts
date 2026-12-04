import type {
  CreateOfferInput,
  CreateSupplyInput,
  ListingPhoto,
  OfferAllocationView,
  OfferView,
  Paginated,
  SupplyView,
} from '@khat/contracts';
import { apiClient } from './client.ts';

export const listingsApi = {
  async listSupplies(
    params?: Record<string, string | number | undefined>,
  ): Promise<Paginated<SupplyView>> {
    const { data } = await apiClient.get<Paginated<SupplyView>>('/supplies', { params });
    return data;
  },
  async getSupply(id: string): Promise<SupplyView> {
    const { data } = await apiClient.get<SupplyView>(`/supplies/${id}`);
    return data;
  },
  async createSupply(input: CreateSupplyInput, idempotencyKey: string): Promise<SupplyView> {
    const { data } = await apiClient.post<SupplyView>('/supplies', input, {
      headers: { 'Idempotency-Key': idempotencyKey },
    });
    return data;
  },
  async publishSupply(id: string): Promise<SupplyView> {
    const { data } = await apiClient.post<SupplyView>(`/supplies/${id}/publish`);
    return data;
  },
  async suspendSupply(id: string, reason?: string): Promise<SupplyView> {
    const { data } = await apiClient.post<SupplyView>(`/supplies/${id}/suspend`, { reason });
    return data;
  },
  async closeSupply(id: string, reason?: string): Promise<SupplyView> {
    const { data } = await apiClient.post<SupplyView>(`/supplies/${id}/close`, { reason });
    return data;
  },
  async withdrawSupply(id: string, reason?: string): Promise<SupplyView> {
    const { data } = await apiClient.post<SupplyView>(`/supplies/${id}/withdraw`, { reason });
    return data;
  },
  async uploadSupplyPhoto(id: string, file: File): Promise<ListingPhoto> {
    const form = new FormData();
    form.append('photo', file);
    const { data } = await apiClient.post<ListingPhoto>(`/supplies/${id}/photos`, form, {
      headers: { 'content-type': 'multipart/form-data' },
    });
    return data;
  },
  async deleteSupplyPhoto(id: string, photoId: string): Promise<void> {
    await apiClient.delete(`/supplies/${id}/photos/${photoId}`);
  },
  async listOffers(
    params?: Record<string, string | number | undefined>,
  ): Promise<Paginated<OfferView>> {
    const { data } = await apiClient.get<Paginated<OfferView>>('/offers', { params });
    return data;
  },
  async getOffer(id: string): Promise<OfferView> {
    const { data } = await apiClient.get<OfferView>(`/offers/${id}`);
    return data;
  },
  async listInventory(page = 1, limit = 20): Promise<Paginated<OfferAllocationView>> {
    const { data } = await apiClient.get<Paginated<OfferAllocationView>>('/offers/inventory', {
      params: { page, limit },
    });
    return data;
  },
  async createOffer(input: CreateOfferInput, idempotencyKey: string): Promise<OfferView> {
    const { data } = await apiClient.post<OfferView>('/offers', input, {
      headers: { 'Idempotency-Key': idempotencyKey },
    });
    return data;
  },
  async publishOffer(id: string): Promise<OfferView> {
    const { data } = await apiClient.post<OfferView>(`/offers/${id}/publish`);
    return data;
  },
  async suspendOffer(id: string, reason?: string): Promise<OfferView> {
    const { data } = await apiClient.post<OfferView>(`/offers/${id}/suspend`, { reason });
    return data;
  },
  async closeOffer(id: string, reason?: string): Promise<OfferView> {
    const { data } = await apiClient.post<OfferView>(`/offers/${id}/close`, { reason });
    return data;
  },
  async withdrawOffer(id: string, reason?: string): Promise<OfferView> {
    const { data } = await apiClient.post<OfferView>(`/offers/${id}/withdraw`, { reason });
    return data;
  },
  async uploadOfferPhoto(id: string, file: File): Promise<ListingPhoto> {
    const form = new FormData();
    form.append('photo', file);
    const { data } = await apiClient.post<ListingPhoto>(`/offers/${id}/photos`, form, {
      headers: { 'content-type': 'multipart/form-data' },
    });
    return data;
  },
  async deleteOfferPhoto(id: string, photoId: string): Promise<void> {
    await apiClient.delete(`/offers/${id}/photos/${photoId}`);
  },
};
