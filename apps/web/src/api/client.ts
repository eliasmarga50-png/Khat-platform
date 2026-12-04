import axios, { AxiosError, type AxiosRequestConfig } from 'axios';

export interface NormalizedApiError {
  status: number;
  code: string;
  message: string;
  details?: unknown;
  isOffline: boolean;
}

export function normalizeApiError(error: unknown): NormalizedApiError {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      status: 0,
      code: 'OFFLINE',
      message: 'You appear to be offline. Check your internet connection and try again.',
      isOffline: true,
    };
  }
  if (error instanceof AxiosError) {
    if (!error.response) {
      return {
        status: 0,
        code: 'NETWORK_ERROR',
        message: 'Unable to reach the server. Please try again.',
        isOffline: false,
      };
    }
    const payload = error.response.data as
      | { error?: { code?: string; message?: string; details?: unknown } }
      | undefined;
    return {
      status: error.response.status,
      code: payload?.error?.code ?? 'API_ERROR',
      message: payload?.error?.message ?? error.message ?? 'Request failed',
      details: payload?.error?.details,
      isOffline: false,
    };
  }
  if (error instanceof Error) {
    return { status: 0, code: 'UNKNOWN', message: error.message, isOffline: false };
  }
  return { status: 0, code: 'UNKNOWN', message: 'An unexpected error occurred', isOffline: false };
}

let accessToken: string | null = null;
let refreshPromise: Promise<string | null> | null = null;
let onUnauthorizedCallback: (() => void) | null = null;

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export function getAccessToken(): string | null {
  return accessToken;
}

export function setOnUnauthorized(cb: (() => void) | null): void {
  onUnauthorizedCallback = cb;
}

const baseURL = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '/api/v1';

export const apiClient = axios.create({
  baseURL,
  withCredentials: true,
  timeout: 15_000,
  headers: {
    'content-type': 'application/json',
  },
});

apiClient.interceptors.request.use((config) => {
  if (accessToken) {
    config.headers.Authorization = `Bearer ${accessToken}`;
  }
  return config;
});

async function refreshAccessToken(): Promise<string | null> {
  if (!refreshPromise) {
    refreshPromise = axios
      .post<{ accessToken: string }>(`${baseURL}/auth/refresh`, {}, { withCredentials: true })
      .then((res) => {
        accessToken = res.data.accessToken;
        return accessToken;
      })
      .catch(() => {
        accessToken = null;
        return null;
      })
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
}

type RetryableConfig = AxiosRequestConfig & { _retried?: boolean };

apiClient.interceptors.response.use(
  (response) => response,
  async (error: AxiosError) => {
    const config = error.config as RetryableConfig | undefined;
    const isAuthRoute =
      config?.url?.includes('/auth/sign-in') ||
      config?.url?.includes('/auth/register') ||
      config?.url?.includes('/auth/refresh');

    if (error.response?.status === 401 && config && !config._retried && !isAuthRoute) {
      config._retried = true;
      const newToken = await refreshAccessToken();
      if (newToken) {
        config.headers = { ...config.headers, Authorization: `Bearer ${newToken}` };
        return apiClient.request(config);
      }
      onUnauthorizedCallback?.();
    }
    return Promise.reject(error);
  },
);
