import type {
  AuthTokens,
  RegisterInput,
  SessionView,
  SignInInput,
  UserView,
} from '@khat/contracts';
import { apiClient, setAccessToken } from './client.ts';

export const authApi = {
  async register(input: RegisterInput): Promise<AuthTokens> {
    const { data } = await apiClient.post<AuthTokens>('/auth/register', input);
    setAccessToken(data.accessToken);
    return data;
  },

  async signIn(input: SignInInput): Promise<AuthTokens> {
    const { data } = await apiClient.post<AuthTokens>('/auth/sign-in', input);
    setAccessToken(data.accessToken);
    return data;
  },

  async refresh(): Promise<AuthTokens> {
    const { data } = await apiClient.post<AuthTokens>('/auth/refresh');
    setAccessToken(data.accessToken);
    return data;
  },

  async signOut(): Promise<void> {
    try {
      await apiClient.post('/auth/sign-out');
    } finally {
      setAccessToken(null);
    }
  },

  async forgotPassword(email: string): Promise<{ accepted: boolean; devToken?: string }> {
    const { data } = await apiClient.post<{ accepted: boolean; devToken?: string }>(
      '/auth/forgot-password',
      { email },
    );
    return data;
  },

  async resetPassword(token: string, password: string): Promise<{ reset: boolean }> {
    const { data } = await apiClient.post<{ reset: boolean }>('/auth/reset-password', {
      token,
      password,
    });
    return data;
  },

  async me(): Promise<UserView> {
    const { data } = await apiClient.get<UserView>('/users/me');
    return data;
  },

  async updateProfile(input: { fullName?: string; phone?: string | null }): Promise<UserView> {
    const { data } = await apiClient.patch<UserView>('/users/me', input);
    return data;
  },

  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    await apiClient.post('/users/me/password', { currentPassword, newPassword });
    setAccessToken(null);
  },

  async listSessions(): Promise<SessionView[]> {
    const { data } = await apiClient.get<{ items: SessionView[] }>('/auth/sessions');
    return data.items;
  },

  async revokeSession(id: string): Promise<void> {
    await apiClient.delete(`/auth/sessions/${id}`);
  },

  async revokeAllSessions(): Promise<void> {
    await apiClient.delete('/auth/sessions');
    setAccessToken(null);
  },
};
