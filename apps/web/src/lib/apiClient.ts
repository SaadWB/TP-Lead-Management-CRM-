import { ApiResponse } from '@crm/shared';

function getApiBase(): string {
  // Explicit override via environment variable (e.g. if pointing to a separate dedicated backend)
  if (
    process.env.NEXT_PUBLIC_API_URL &&
    process.env.NEXT_PUBLIC_API_URL !== 'http://localhost:5000' &&
    process.env.NEXT_PUBLIC_API_URL !== 'http://127.0.0.1:5000'
  ) {
    return process.env.NEXT_PUBLIC_API_URL.replace(/\/$/, '');
  }

  // Same-origin relative URL (handled natively by Next.js API routes on both localhost and Vercel)
  return '';
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const TRANSIENT_STATUS = new Set([502, 503, 504]);

/** Error carrying the HTTP status, so callers can tell "logged out" (401) from "server busy" (503). */
export class ApiError extends Error {
  status: number;
  transient: boolean;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.transient = status === 0 || TRANSIENT_STATUS.has(status);
  }
}

class ApiClient {
  private refreshPromise: Promise<string | 'unauthorized' | 'unavailable'> | null = null;

  public getToken(): string | null {
    if (typeof window === 'undefined') return null;
    return localStorage.getItem('token');
  }

  public setToken(token: string | null): void {
    if (typeof window === 'undefined') return;
    if (token) {
      localStorage.setItem('token', token);
    } else {
      localStorage.removeItem('token');
    }
  }

  /** Logs the user out locally (only for a REAL authentication failure). */
  private clearSession(): void {
    this.setToken(null);
    if (typeof window !== 'undefined') {
      localStorage.removeItem('crm_user');
    }
  }

  /**
   * Returns the new access token, 'unauthorized' when the refresh token is really invalid,
   * or 'unavailable' when the server / database / network had a temporary problem.
   * Previously ANY failure (a 500 from a dropped DB connection, a network blip, a Vercel
   * timeout page) wiped the token, which is why telecallers were logged out so often.
   */
  private async tryRefreshToken(): Promise<string | 'unauthorized' | 'unavailable'> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = (async () => {
      const apiBase = getApiBase();
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const res = await fetch(`${apiBase}/api/v1/auth/refresh`, {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
          });

          if (res.status === 401 || res.status === 403) {
            this.clearSession();
            return 'unauthorized';
          }

          if (res.ok) {
            const data: ApiResponse<{ token: string; refreshToken?: string }> = await res.json().catch(() => ({} as any));
            if (data.success && data.data?.token) {
              this.setToken(data.data.token);
              return data.data.token;
            }
          }
        } catch {
          // network error: retry below
        }
        await sleep(400 * attempt);
      }
      return 'unavailable';
    })().finally(() => {
      this.refreshPromise = null;
    });

    return this.refreshPromise;
  }

  async request<T>(
    endpoint: string,
    options: RequestInit = {},
    isRetry = false
  ): Promise<ApiResponse<T>> {
    const token = this.getToken();
    const headers: Record<string, string> = {
      ...(options.headers as Record<string, string>),
    };

    if (!(options.body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
    }

    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    // Lets the server compute "today", "10 AM", report ranges etc. in the user's timezone
    if (typeof window !== 'undefined') {
      headers['X-TZ-Offset'] = String(-new Date().getTimezoneOffset());
    }

    const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
    const apiBase = getApiBase();
    const url = `${apiBase}/api/v1${cleanEndpoint}`;

    const method = (options.method || 'GET').toUpperCase();
    // Reads are safe to repeat; writes are retried by the caller (see the lead save queue)
    const maxAttempts = method === 'GET' ? 3 : 1;

    for (let attempt = 1; ; attempt++) {
      let response: Response;
      try {
        response = await fetch(url, {
          cache: 'no-store',
          credentials: 'include',
          ...options,
          headers,
        });
      } catch (networkErr: any) {
        if (attempt < maxAttempts) {
          await sleep(400 * attempt);
          continue;
        }
        console.error(`[API Error] ${endpoint}:`, networkErr);
        throw new ApiError('Network problem: please check your internet connection and try again.', 0);
      }

      if (TRANSIENT_STATUS.has(response.status) && attempt < maxAttempts) {
        await sleep(500 * attempt);
        continue;
      }

      const responseText = await response.text();
      let data: ApiResponse<T>;
      try {
        data = responseText ? JSON.parse(responseText) : ({} as ApiResponse<T>);
      } catch {
        if (!response.ok) {
          throw new ApiError(
            TRANSIENT_STATUS.has(response.status)
              ? 'The server is busy right now. Please try again in a moment.'
              : `Server returned error (${response.status}): ${responseText.slice(0, 200) || response.statusText}`,
            response.status
          );
        }
        throw new ApiError(`Unexpected response from server: ${responseText.slice(0, 100)}`, response.status);
      }

      if (!response.ok) {
        const isAuthRoute =
          cleanEndpoint.includes('/auth/login') ||
          cleanEndpoint.includes('/auth/refresh') ||
          cleanEndpoint.includes('/auth/logout');

        // Transparent auto-refresh on 401 for active user sessions
        if (response.status === 401 && !isAuthRoute && !isRetry) {
          const refreshed = await this.tryRefreshToken();
          if (refreshed !== 'unauthorized' && refreshed !== 'unavailable') {
            return this.request<T>(endpoint, options, true);
          }
          if (refreshed === 'unavailable') {
            // Keep the session: the server could not be reached right now
            throw new ApiError('Connection problem while renewing your session. Please try again.', 503);
          }
        }

        if (response.status === 401 && !isAuthRoute && typeof window !== 'undefined') {
          this.clearSession();
        }
        console.error(`[API Error] ${endpoint}:`, data?.message || response.status);
        throw new ApiError(data?.message || `Request failed with status ${response.status}`, response.status);
      }

      return data;
    }
  }

  get<T>(endpoint: string, params?: Record<string, any>): Promise<ApiResponse<T>> {
    let url = endpoint;
    if (params) {
      const query = new URLSearchParams();
      Object.entries(params).forEach(([key, val]) => {
        if (val !== undefined && val !== null && val !== '') {
          query.append(key, String(val));
        }
      });
      const qs = query.toString();
      if (qs) url += `?${qs}`;
    }
    return this.request<T>(url, { method: 'GET' });
  }

  post<T>(endpoint: string, body?: any): Promise<ApiResponse<T>> {
    return this.request<T>(endpoint, {
      method: 'POST',
      body: body instanceof FormData ? body : JSON.stringify(body),
    });
  }

  patch<T>(endpoint: string, body?: any): Promise<ApiResponse<T>> {
    return this.request<T>(endpoint, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  delete<T>(endpoint: string): Promise<ApiResponse<T>> {
    return this.request<T>(endpoint, { method: 'DELETE' });
  }
}

export const api = new ApiClient();
