import type {
  AuthStatus,
  Category,
  Conversation,
  DeviceInfo,
  Message,
  SearchResult,
  ServerInfo,
  ServerStats,
} from './types';

const TOKEN_KEY = 'landrop_device_token';
const SERVER_URL_KEY = 'landrop_server_url';
const SAVED_HOSTS_KEY = 'landrop_saved_hosts_v1';

export interface SavedHost {
  url: string;
  hostName: string;
  token: string;
  lastConnectedAt: number;
}

export function normalizeServerUrl(url: string): string {
  const clean = url.trim().replace(/\/+$/, '');
  if (!clean) return '';
  return /^https?:\/\//i.test(clean) ? clean : `http://${clean}`;
}

export function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  const proto = window.location.protocol;
  const host = window.location.hostname;
  return (
    proto === 'capacitor:' ||
    proto === 'file:' ||
    Boolean((window as any).Capacitor?.isNativePlatform?.()) ||
    (host === 'localhost' && window.location.port === '' && proto === 'https:')
  );
}

export function getSavedHosts(): SavedHost[] {
  try {
    const raw = localStorage.getItem(SAVED_HOSTS_KEY);
    if (raw) {
      const list = JSON.parse(raw);
      if (Array.isArray(list)) return list;
    }
  } catch (_) {}

  // 自动迁移旧版单主机配置
  const legacyUrl = normalizeServerUrl(localStorage.getItem(SERVER_URL_KEY) || '');
  const legacyToken = localStorage.getItem(TOKEN_KEY) || '';
  if (legacyUrl && legacyToken) {
    const migrated: SavedHost[] = [
      {
        url: legacyUrl,
        hostName: legacyUrl.replace(/^https?:\/\//, ''),
        token: legacyToken,
        lastConnectedAt: Date.now(),
      },
    ];
    localStorage.setItem(SAVED_HOSTS_KEY, JSON.stringify(migrated));
    return migrated;
  }
  return [];
}

function writeSavedHosts(hosts: SavedHost[]) {
  localStorage.setItem(SAVED_HOSTS_KEY, JSON.stringify(hosts));
}

export function upsertSavedHost(entry: {
  url: string;
  hostName?: string;
  token?: string;
}) {
  const normUrl = normalizeServerUrl(entry.url);
  if (!normUrl) return;
  const hosts = getSavedHosts();
  const idx = hosts.findIndex((h) => h.url === normUrl);
  const now = Date.now();
  if (idx >= 0) {
    hosts[idx] = {
      ...hosts[idx],
      hostName: entry.hostName || hosts[idx].hostName,
      token: entry.token !== undefined ? entry.token : hosts[idx].token,
      lastConnectedAt: now,
    };
  } else {
    hosts.unshift({
      url: normUrl,
      hostName: entry.hostName || normUrl.replace(/^https?:\/\//, ''),
      token: entry.token || '',
      lastConnectedAt: now,
    });
  }
  hosts.sort((a, b) => b.lastConnectedAt - a.lastConnectedAt);
  writeSavedHosts(hosts);
}

export function removeSavedHost(url: string) {
  const normUrl = normalizeServerUrl(url);
  const next = getSavedHosts().filter((h) => h.url !== normUrl);
  writeSavedHosts(next);
  if (getServerBaseUrl() === normUrl) {
    if (next.length > 0) {
      switchActiveHost(next[0].url);
    } else {
      localStorage.removeItem(SERVER_URL_KEY);
      localStorage.removeItem(TOKEN_KEY);
    }
  }
}

export function switchActiveHost(url: string) {
  const normUrl = normalizeServerUrl(url);
  if (!normUrl) return;
  const host = getSavedHosts().find((h) => h.url === normUrl);
  localStorage.setItem(SERVER_URL_KEY, normUrl);
  if (host?.token) {
    localStorage.setItem(TOKEN_KEY, host.token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

export async function probeHost(
  url: string,
  timeoutMs = 1800
): Promise<{ hostName: string; authMode: string; port: number } | null> {
  const normUrl = normalizeServerUrl(url);
  if (!normUrl) return null;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${normUrl}/api/ping`, {
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.app === 'landrop-console') {
      return {
        hostName: data.hostName || normUrl,
        authMode: data.authMode || 'trusted',
        port: data.port || 17890,
      };
    }
    return null;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

export function getServerBaseUrl(): string {
  return normalizeServerUrl(localStorage.getItem(SERVER_URL_KEY) || '');
}

export function setServerBaseUrl(url: string) {
  const norm = normalizeServerUrl(url);
  if (norm) {
    localStorage.setItem(SERVER_URL_KEY, norm);
    // 若该主机已保存过 token，自动恢复它的 token，避免与另一台电脑冲突
    const saved = getSavedHosts().find((h) => h.url === norm);
    if (saved?.token) {
      localStorage.setItem(TOKEN_KEY, saved.token);
    }
  } else {
    localStorage.removeItem(SERVER_URL_KEY);
  }
}

export function buildApiUrl(path: string): string {
  const base = getServerBaseUrl();
  if (base) return `${base}${path}`;
  return path;
}

export function buildWsUrl(): string {
  const token = getDeviceToken();
  const qs = token ? `?token=${encodeURIComponent(token)}` : '';
  const base = getServerBaseUrl();
  if (base) {
    const wsBase = base.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
    return `${wsBase}/ws${qs}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws${qs}`;
}

export function getDeviceToken(): string {
  const currentUrl = getServerBaseUrl();
  if (currentUrl) {
    const saved = getSavedHosts().find((h) => h.url === currentUrl);
    if (saved?.token) return saved.token;
  }
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function setDeviceToken(token: string, hostName?: string) {
  const currentUrl = getServerBaseUrl();
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
    if (currentUrl) {
      upsertSavedHost({ url: currentUrl, token, hostName });
    }
  } else {
    localStorage.removeItem(TOKEN_KEY);
    if (currentUrl) {
      const hosts = getSavedHosts();
      const idx = hosts.findIndex((h) => h.url === currentUrl);
      if (idx >= 0) {
        hosts[idx].token = '';
        writeSavedHosts(hosts);
      }
    }
  }
}

async function request<T>(
  url: string,
  options: RequestInit = {},
  timeoutMs = 8000
): Promise<T> {
  const token = getDeviceToken();
  const headers = new Headers(options.headers || {});
  if (token) {
    headers.set('X-Device-Token', token);
  }
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  let res: Response;
  try {
    res = await fetch(buildApiUrl(url), {
      ...options,
      headers,
      signal: controller.signal,
    });
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new Error('请求超时，请检查手机与电脑的 Wi-Fi 连接');
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }

  const issuedToken = res.headers.get('X-Issued-Device-Token');
  if (issuedToken) {
    setDeviceToken(issuedToken);
  }

  if (!res.ok) {
    let errMsg = `请求失败 (${res.status})`;
    try {
      const data = await res.json();
      errMsg = data.message || data.error || errMsg;
    } catch (_) {}
    const err = new Error(errMsg) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  return res.json() as Promise<T>;
}

export function getFileUrl(messageId: string, download = false): string {
  const token = getDeviceToken();
  const params = new URLSearchParams();
  if (download) params.set('download', '1');
  if (token) params.set('token', token);
  const qs = params.toString();
  return buildApiUrl(`/api/files/${messageId}${qs ? `?${qs}` : ''}`);
}

export const api = {
  getAuthStatus: () => request<AuthStatus>('/api/auth/status'),

  pairDevice: (pairCode: string, deviceName: string) =>
    request<{ authenticated: boolean; token: string; device: DeviceInfo }>('/api/auth/pair', {
      method: 'POST',
      body: JSON.stringify({ pairCode, deviceName }),
    }),

  getServerInfo: (ip?: string) =>
    request<ServerInfo>(`/api/server-info${ip ? `?ip=${encodeURIComponent(ip)}` : ''}`),

  getStats: () => request<ServerStats>('/api/stats'),

  updateSettings: (payload: {
    hostName?: string;
    authMode?: 'trusted' | 'open';
    regeneratePairCode?: boolean;
  }) =>
    request('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  getDevices: () => request<{ devices: DeviceInfo[]; currentDeviceId: string }>('/api/devices'),

  renameDevice: (id: string, name: string) =>
    request<DeviceInfo>(`/api/devices/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    }),

  revokeDevice: (id: string) =>
    request<{ ok: boolean }>(`/api/devices/${id}`, {
      method: 'DELETE',
    }),

  getCategories: () => request<{ categories: Category[] }>('/api/categories'),

  createCategory: (name: string, color: string) =>
    request<Category>('/api/categories', {
      method: 'POST',
      body: JSON.stringify({ name, color }),
    }),

  updateCategory: (id: string, payload: { name?: string; color?: string }) =>
    request<Category>(`/api/categories/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteCategory: (id: string) =>
    request<{ ok: boolean }>(`/api/categories/${id}`, {
      method: 'DELETE',
    }),

  getConversations: () => request<{ conversations: Conversation[] }>('/api/conversations'),

  createConversation: (payload: {
    name: string;
    icon?: string;
    categoryId?: string | null;
    description?: string;
    pinned?: boolean;
  }) =>
    request<Conversation>('/api/conversations', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateConversation: (
    id: string,
    payload: {
      name?: string;
      icon?: string;
      categoryId?: string | null;
      description?: string;
      pinned?: boolean;
    }
  ) =>
    request<Conversation>(`/api/conversations/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteConversation: (id: string) =>
    request<{ ok: boolean }>(`/api/conversations/${id}`, {
      method: 'DELETE',
    }),

  clearConversation: (id: string) =>
    request<{ ok: boolean }>(`/api/conversations/${id}/clear`, {
      method: 'POST',
    }),

  openConversationFolder: (id: string) =>
    request<{ ok: boolean; dir: string; message?: string }>(
      `/api/conversations/${id}/open-folder`,
      { method: 'POST' }
    ),

  getMessages: (
    conversationId: string,
    params?: { type?: string; q?: string; limit?: number; before?: number }
  ) => {
    const sp = new URLSearchParams();
    if (params?.type) sp.set('type', params.type);
    if (params?.q) sp.set('q', params.q);
    if (params?.limit) sp.set('limit', String(params.limit));
    if (params?.before) sp.set('before', String(params.before));
    const qs = sp.toString();
    return request<{ messages: Message[] }>(
      `/api/conversations/${conversationId}/messages${qs ? `?${qs}` : ''}`
    );
  },

  searchMessages: (q: string) =>
    request<{ results: SearchResult[] }>(`/api/search?q=${encodeURIComponent(q)}`),

  sendTextMessage: (conversationId: string, content: string) =>
    request<{ message: Message }>(`/api/conversations/${conversationId}/messages/text`, {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),

  uploadFiles: (
    conversationId: string,
    files: File[],
    caption: string,
    onProgress?: (percent: number, speedBytesPerSec: number) => void
  ): Promise<{ messages: Message[] }> => {
    return new Promise((resolve, reject) => {
      const formData = new FormData();
      for (const file of files) {
        formData.append('files', file);
      }
      if (caption.trim()) {
        formData.append('caption', caption.trim());
      }

      const xhr = new XMLHttpRequest();
      xhr.open('POST', buildApiUrl(`/api/conversations/${conversationId}/messages/upload`));
      const token = getDeviceToken();
      if (token) {
        xhr.setRequestHeader('X-Device-Token', token);
      }

      const startTime = Date.now();
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onProgress) {
          const percent = Math.round((e.loaded / e.total) * 100);
          const elapsed = Math.max((Date.now() - startTime) / 1000, 0.1);
          onProgress(percent, e.loaded / elapsed);
        }
      };

      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            resolve(JSON.parse(xhr.responseText));
          } catch {
            reject(new Error('解析服务器响应失败'));
          }
        } else {
          let errMsg = `上传失败 (${xhr.status})`;
          try {
            const parsed = JSON.parse(xhr.responseText);
            errMsg = parsed.error || parsed.message || errMsg;
          } catch (_) {}
          reject(new Error(errMsg));
        }
      };

      xhr.onerror = () => reject(new Error('网络异常，上传中断'));
      xhr.send(formData);
    });
  },

  forwardMessage: (messageId: string, targetConversationId: string) =>
    request<{ message: Message }>(`/api/messages/${messageId}/forward`, {
      method: 'POST',
      body: JSON.stringify({ targetConversationId }),
    }),

  deleteMessage: (messageId: string) =>
    request<{ ok: boolean }>(`/api/messages/${messageId}`, {
      method: 'DELETE',
    }),
};
