import type { NotificationPreferences, NotificationView, Paginated } from '@khat/contracts';
import { apiClient } from './client.ts';

export interface NotificationFeed extends Paginated<NotificationView> {
  unreadCount: number;
}

export const notificationsApi = {
  async list(params?: { page?: number; limit?: number; unreadOnly?: boolean }): Promise<NotificationFeed> {
    const { data } = await apiClient.get<NotificationFeed>('/notifications', { params });
    return data;
  },
  async markRead(id: string): Promise<NotificationView> {
    const { data } = await apiClient.post<NotificationView>(`/notifications/${id}/read`);
    return data;
  },
  async markAllRead(): Promise<{ markedRead: number }> {
    const { data } = await apiClient.post<{ markedRead: number }>('/notifications/read-all');
    return data;
  },
  async getPreferences(): Promise<NotificationPreferences> {
    const { data } = await apiClient.get<NotificationPreferences>('/notifications/preferences');
    return data;
  },
  async updatePreferences(input: Partial<NotificationPreferences>): Promise<NotificationPreferences> {
    const { data } = await apiClient.patch<NotificationPreferences>('/notifications/preferences', input);
    return data;
  },
};
