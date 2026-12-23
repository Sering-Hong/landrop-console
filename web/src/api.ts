import { extractMediaThumbnails } from './mediaThumb';
import { isNativeAndroid } from './nativeBridge';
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
const DEVICE_NAME_KEY = 'landrop_device_name_v1';
const MAX_KNOWN_URLS = 5;

export interface SavedHost {
  url: string;
  serverId?: string;
  knownUrls?: string[];
  hostName: string;
  token: string;
  lastConnectedAt: number;
}

export interface ProbeHostResult {
  ok: true;
  url: string;
  serverId?: string;
  hostName: string;
  authMode: string;
  port: number;
  addresses?: string[];
}

export interface UploadProgressInfo {
  stage: 'preparing' | 'uploading' | 'retrying';
  percent: number;
  loadedBytes: number;
  totalBytes: number;
  speedBytesPerSec: number;
  fileIndex: number;
  attempt: number;
}

export interface UploadHandle {
  promise: Promise<{ messages: Message[] }>;
  abort: () => void;
}

export type UploadProgressCallback = (
  percent: number,
  speedBytesPerSec: number,
  info: UploadProgressInfo
) => void;

// ---------- In-Memory Cache (Zero localStorage / JSON.parse during render) ----------

let _cacheInitialized = false;
let _cachedServerBaseUrl = '';
let _cachedDeviceToken = '';
let _cachedSavedHosts: SavedHost[] = [];
let _cachedDeviceName = '';

function storageGet(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value);
    }
  } catch {
    // Ignore quota or storage restriction errors
  }
}

function storageRemove(key: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage restriction errors
  }
}

export function normalizeServerUrl(url: string): string {
  const clean = (url || '').trim().replace(/\/+$/, '');
  if (!clean) return '';
  return /^https?:\/\//i.test(clean) ? clean : `http://${clean}`;
}

function mergeKnownUrls(
  existing: string[] | undefined,
  ...candidates: (string | undefined | null)[]
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  const pushUrl = (raw?: string | null) => {
    if (!raw) return;
    const norm = normalizeServerUrl(raw);
    if (!norm || seen.has(norm)) return;
    seen.add(norm);
    result.push(norm);
  };
  for (const c of candidates) pushUrl(c);
  if (Array.isArray(existing)) {
    for (const u of existing) pushUrl(u);
  }
  return result.slice(0, MAX_KNOWN_URLS);
}

function sanitizeSavedHost(raw: unknown): SavedHost | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<SavedHost>;
  const normUrl = normalizeServerUrl(String(obj.url || ''));
  if (!normUrl) return null;
  return {
    url: normUrl,
    serverId: typeof obj.serverId === 'string' && obj.serverId.trim() ? obj.serverId.trim() : undefined,
    knownUrls: mergeKnownUrls(
      Array.isArray(obj.knownUrls) ? obj.knownUrls : undefined,
      normUrl
    ),
    hostName:
      typeof obj.hostName === 'string' && obj.hostName.trim()
        ? obj.hostName.trim()
        : normUrl.replace(/^https?:\/\//i, ''),
    token: typeof obj.token === 'string' ? obj.token : '',
    lastConnectedAt:
      typeof obj.lastConnectedAt === 'number' && Number.isFinite(obj.lastConnectedAt)
        ? obj.lastConnectedAt
        : Date.now(),
  };
}

function writeSavedHostsCache(hosts: SavedHost[]): void {
  _cachedSavedHosts = hosts;
  storageSet(SAVED_HOSTS_KEY, JSON.stringify(hosts));
}

function ensureCache(): void {
  if (_cacheInitialized) return;
  _cacheInitialized = true;

  _cachedServerBaseUrl = normalizeServerUrl(storageGet(SERVER_URL_KEY) || '');
  _cachedDeviceToken = storageGet(TOKEN_KEY) || '';
  _cachedDeviceName = storageGet(DEVICE_NAME_KEY) || '';

  const rawHosts = storageGet(SAVED_HOSTS_KEY);
  let loaded: SavedHost[] = [];
  if (rawHosts) {
    try {
      const parsed = JSON.parse(rawHosts);
      if (Array.isArray(parsed)) {
        loaded = parsed
          .map(sanitizeSavedHost)
          .filter((item): item is SavedHost => item !== null);
      }
    } catch {
      loaded = [];
    }
  }

  // Migrate legacy single-host configuration if needed
  if (loaded.length === 0 && _cachedServerBaseUrl && _cachedDeviceToken) {
    loaded = [
      {
        url: _cachedServerBaseUrl,
        knownUrls: [_cachedServerBaseUrl],
        hostName: _cachedServerBaseUrl.replace(/^https?:\/\//i, ''),
        token: _cachedDeviceToken,
        lastConnectedAt: Date.now(),
      },
    ];
    storageSet(SAVED_HOSTS_KEY, JSON.stringify(loaded));
  }

  _cachedSavedHosts = loaded;
}

export function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false;
  if (isNativeAndroid()) return true;
  const proto = window.location.protocol;
  return (
    proto === 'capacitor:' ||
    proto === 'file:' ||
    Boolean(
      (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.()
    )
  );
}

export function getSavedDeviceName(): string {
  ensureCache();
  return _cachedDeviceName;
}

export function setSavedDeviceName(name: string): void {
  ensureCache();
  const clean = (name || '').trim();
  _cachedDeviceName = clean;
  if (clean) {
    storageSet(DEVICE_NAME_KEY, clean);
  } else {
    storageRemove(DEVICE_NAME_KEY);
  }
}

export function getSavedHosts(): SavedHost[] {
  ensureCache();
  return _cachedSavedHosts.slice();
}

export function findSavedHostByServerId(serverId: string): SavedHost | undefined {
  ensureCache();
  const cleanId = (serverId || '').trim();
  if (!cleanId) return undefined;
  return _cachedSavedHosts.find((h) => h.serverId === cleanId);
}

export function upsertSavedHost(entry: {
  url: string;
  hostName?: string;
  token?: string;
  serverId?: string;
  knownUrls?: string[];
}): SavedHost | null;
export function upsertSavedHost(
  url: string,
  hostName?: string,
  token?: string,
  serverId?: string
): SavedHost | null;
export function upsertSavedHost(
  urlOrEntry:
    | string
    | {
        url: string;
        hostName?: string;
        token?: string;
        serverId?: string;
        knownUrls?: string[];
      },
  hostNameArg?: string,
  tokenArg?: string,
  serverIdArg?: string
): SavedHost | null {
  ensureCache();

  const opts =
    typeof urlOrEntry === 'string'
      ? {
          url: urlOrEntry,
          hostName: hostNameArg,
          token: tokenArg,
          serverId: serverIdArg,
          knownUrls: undefined as string[] | undefined,
        }
      : urlOrEntry;

  const normUrl = normalizeServerUrl(opts.url);
  if (!normUrl) return null;

  const cleanServerId = opts.serverId?.trim() || undefined;
  const hosts = _cachedSavedHosts.slice();
  const now = Date.now();

  // Match by serverId FIRST (if provided); only fall back to URL matching for legacy entries without serverId
  let matchIdx = -1;
  if (cleanServerId) {
    matchIdx = hosts.findIndex((h) => h.serverId && h.serverId === cleanServerId);
    if (matchIdx < 0) {
      matchIdx = hosts.findIndex(
        (h) => !h.serverId && (h.url === normUrl || Boolean(h.knownUrls?.includes(normUrl)))
      );
    }
  } else {
    matchIdx = hosts.findIndex(
      (h) => h.url === normUrl || Boolean(h.knownUrls?.includes(normUrl))
    );
  }

  let updatedHost: SavedHost;
  if (matchIdx >= 0) {
    const primary = hosts[matchIdx];
    const resolvedServerId = cleanServerId || primary.serverId;

    // Collect and merge only true duplicates (never merge a host with a different serverId)
    const mergedKnown: string[] = [];
    let preservedToken = primary.token;
    let preservedHostName = primary.hostName;

    const remaining: SavedHost[] = [];
    for (let i = 0; i < hosts.length; i++) {
      const h = hosts[i];
      const isDup =
        i === matchIdx ||
        (Boolean(resolvedServerId) && h.serverId === resolvedServerId) ||
        (!h.serverId && h.url === normUrl);

      if (isDup) {
        mergedKnown.push(h.url);
        if (h.knownUrls) mergedKnown.push(...h.knownUrls);
        if (!preservedToken && h.token) preservedToken = h.token;
        if (!preservedHostName && h.hostName) preservedHostName = h.hostName;
      } else if (
        resolvedServerId &&
        h.serverId &&
        h.serverId !== resolvedServerId &&
        h.knownUrls?.includes(normUrl)
      ) {
        remaining.push({
          ...h,
          knownUrls: h.knownUrls.filter((u) => u !== normUrl),
        });
      } else {
        remaining.push(h);
      }
    }

    const nextToken =
      opts.token !== undefined && opts.token !== ''
        ? opts.token
        : opts.token === ''
          ? ''
          : preservedToken;

    updatedHost = {
      url: normUrl,
      serverId: resolvedServerId,
      knownUrls: mergeKnownUrls(
        [...mergedKnown, ...(opts.knownUrls || [])],
        normUrl
      ),
      hostName: opts.hostName?.trim() || preservedHostName || normUrl.replace(/^https?:\/\//i, ''),
      token: nextToken,
      lastConnectedAt: now,
    };

    remaining.unshift(updatedHost);
    remaining.sort((a, b) => b.lastConnectedAt - a.lastConnectedAt);
    writeSavedHostsCache(remaining);
  } else {
    updatedHost = {
      url: normUrl,
      serverId: cleanServerId,
      knownUrls: mergeKnownUrls(opts.knownUrls, normUrl),
      hostName: opts.hostName?.trim() || normUrl.replace(/^https?:\/\//i, ''),
      token: opts.token || '',
      lastConnectedAt: now,
    };
    const nextHosts = cleanServerId
      ? hosts.map((h) =>
          h.serverId && h.serverId !== cleanServerId && h.knownUrls?.includes(normUrl)
            ? { ...h, knownUrls: h.knownUrls.filter((u) => u !== normUrl) }
            : h
        )
      : hosts;
    nextHosts.unshift(updatedHost);
    nextHosts.sort((a, b) => b.lastConnectedAt - a.lastConnectedAt);
    writeSavedHostsCache(nextHosts);
  }

  if (_cachedServerBaseUrl === updatedHost.url && updatedHost.token) {
    _cachedDeviceToken = updatedHost.token;
    storageSet(TOKEN_KEY, updatedHost.token);
  }

  return updatedHost;
}

export function migrateHostUrl(
  serverId: string,
  newUrl: string,
  hostName?: string
): SavedHost | null {
  ensureCache();
  const normUrl = normalizeServerUrl(newUrl);
  const cleanId = (serverId || '').trim();
  if (!normUrl || !cleanId) return null;

  const existing = findSavedHostByServerId(cleanId);
  const migrated = upsertSavedHost({
    url: normUrl,
    hostName: hostName || existing?.hostName,
    token: existing?.token || undefined,
    serverId: cleanId,
    knownUrls: existing ? [existing.url, ...(existing.knownUrls || [])] : undefined,
  });

  if (!migrated) return null;

  _cachedServerBaseUrl = migrated.url;
  storageSet(SERVER_URL_KEY, migrated.url);

  if (migrated.token) {
    _cachedDeviceToken = migrated.token;
    storageSet(TOKEN_KEY, migrated.token);
  } else {
    _cachedDeviceToken = '';
    storageRemove(TOKEN_KEY);
  }

  return migrated;
}

export function removeSavedHost(url: string): void {
  ensureCache();
  const normUrl = normalizeServerUrl(url);
  const next = _cachedSavedHosts.filter(
    (h) => h.url !== normUrl && !h.knownUrls?.includes(normUrl)
  );
  writeSavedHostsCache(next);

  if (_cachedServerBaseUrl === normUrl) {
    if (next.length > 0) {
      switchActiveHost(next[0].url);
    } else {
      _cachedServerBaseUrl = '';
      _cachedDeviceToken = '';
      storageRemove(SERVER_URL_KEY);
      storageRemove(TOKEN_KEY);
    }
  }
}

export function switchActiveHost(url: string): void {
  ensureCache();
  const normUrl = normalizeServerUrl(url);
  if (!normUrl) return;
  const host = _cachedSavedHosts.find(
    (h) => h.url === normUrl || Boolean(h.knownUrls?.includes(normUrl))
  );
  _cachedServerBaseUrl = normUrl;
  storageSet(SERVER_URL_KEY, normUrl);

  if (host?.token) {
    _cachedDeviceToken = host.token;
    storageSet(TOKEN_KEY, host.token);
  } else {
    _cachedDeviceToken = '';
    storageRemove(TOKEN_KEY);
  }
}

export async function probeHost(
  url: string,
  timeoutMs = 1500
): Promise<ProbeHostResult | null> {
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
      let addresses: string[] | undefined;
      if (Array.isArray(data.addresses)) {
        addresses = data.addresses
          .map((item: unknown) => {
            if (typeof item === 'string') return item.trim();
            if (item && typeof item === 'object' && 'address' in item) {
              return String((item as { address?: unknown }).address || '').trim();
            }
            return '';
          })
          .filter(Boolean);
      }
      return {
        ok: true,
        url: normUrl,
        serverId: typeof data.serverId === 'string' && data.serverId ? data.serverId : undefined,
        hostName: data.hostName || normUrl,
        authMode: data.authMode || 'trusted',
        port: Number(data.port) || 17890,
        addresses,
      };
    }
    return null;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function probeHostsParallel(
  urls: string[],
  timeoutMs = 1800
): Promise<Array<{ url: string; result: ProbeHostResult | null }>> {
  const uniqueUrls: string[] = [];
  const seen = new Set<string>();
  for (const raw of urls) {
    const norm = normalizeServerUrl(raw);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    uniqueUrls.push(norm);
  }
  if (uniqueUrls.length === 0) return [];

  return Promise.all(
    uniqueUrls.map(async (url) => ({
      url,
      result: await probeHost(url, timeoutMs),
    }))
  );
}

export async function probeCandidateAddresses(
  addresses: string[],
  port: number,
  timeoutMs = 1500
): Promise<ProbeHostResult[]> {
  const targetPort = Number(port) || 17890;
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const rawIp of addresses) {
    const ip = (rawIp || '').trim();
    if (!ip || seen.has(ip)) continue;
    seen.add(ip);
    urls.push(`http://${ip}:${targetPort}`);
  }
  if (urls.length === 0) return [];

  const results = await probeHostsParallel(urls, timeoutMs);
  return results
    .map((item) => item.result)
    .filter((r): r is ProbeHostResult => r !== null);
}

export function getServerBaseUrl(): string {
  ensureCache();
  return _cachedServerBaseUrl;
}

export function setServerBaseUrl(url: string): void {
  ensureCache();
  const norm = normalizeServerUrl(url);
  _cachedServerBaseUrl = norm;
  if (norm) {
    storageSet(SERVER_URL_KEY, norm);
    const saved = _cachedSavedHosts.find(
      (h) => h.url === norm || Boolean(h.knownUrls?.includes(norm))
    );
    if (saved?.token) {
      _cachedDeviceToken = saved.token;
      storageSet(TOKEN_KEY, saved.token);
    } else {
      _cachedDeviceToken = '';
      storageRemove(TOKEN_KEY);
    }
  } else {
    storageRemove(SERVER_URL_KEY);
  }
}

export function buildApiUrl(path: string): string {
  ensureCache();
  if (_cachedServerBaseUrl) return `${_cachedServerBaseUrl}${path}`;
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
  ensureCache();
  if (_cachedServerBaseUrl) {
    const matched = _cachedSavedHosts.find(
      (h) => h.url === _cachedServerBaseUrl || Boolean(h.knownUrls?.includes(_cachedServerBaseUrl))
    );
    if (matched) {
      return matched.token || '';
    }
    if (_cachedDeviceToken && _cachedSavedHosts.some((h) => h.token === _cachedDeviceToken)) {
      return '';
    }
  }
  return _cachedDeviceToken;
}

export function setDeviceToken(token: string, hostName?: string, serverId?: string): void {
  ensureCache();
  const currentUrl = _cachedServerBaseUrl;
  _cachedDeviceToken = token || '';

  if (token) {
    storageSet(TOKEN_KEY, token);
    if (currentUrl) {
      upsertSavedHost({ url: currentUrl, token, hostName, serverId });
    }
  } else {
    storageRemove(TOKEN_KEY);
    if (currentUrl) {
      const hosts = _cachedSavedHosts.slice();
      const idx = hosts.findIndex(
        (h) => h.url === currentUrl || Boolean(h.knownUrls?.includes(currentUrl))
      );
      if (idx >= 0) {
        hosts[idx] = { ...hosts[idx], token: '' };
        writeSavedHostsCache(hosts);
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
  } catch (err: unknown) {
    if (err instanceof Error && err.name === 'AbortError') {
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
    } catch {
      // ignore non-json error body
    }
    const err = new Error(errMsg) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  return res.json() as Promise<T>;
}

// Pure in-memory URL builders (zero localStorage / JSON.parse calls!)
export function getFileUrl(messageId: string, download = false): string {
  const token = getDeviceToken();
  const base = _cachedServerBaseUrl;
  let qs = '';
  if (download && token) {
    qs = `?download=1&token=${encodeURIComponent(token)}`;
  } else if (download) {
    qs = '?download=1';
  } else if (token) {
    qs = `?token=${encodeURIComponent(token)}`;
  }
  return `${base}/api/files/${messageId}${qs}`;
}

export function getThumbUrl(messageId: string): string {
  const token = getDeviceToken();
  const base = _cachedServerBaseUrl;
  const qs = token ? `?token=${encodeURIComponent(token)}` : '';
  return `${base}/api/files/${messageId}/thumb${qs}`;
}

function createAbortError(): Error & { aborted: boolean } {
  const err = new Error('已取消上传') as Error & { aborted: boolean };
  err.aborted = true;
  return err;
}

// 手机 Wi-Fi 抖动、切换热点通常几秒到二十几秒恢复，重试总时长覆盖这个窗口
const UPLOAD_RETRY_DELAYS_MS = [1500, 3000, 5000, 8000, 8000];
const UPLOAD_STALL_TIMEOUT_MS = 60_000;
const UPLOAD_SPEED_WINDOW_MS = 1000;
const UPLOAD_PROGRESS_THROTTLE_MS = 100;

/** 缩略图字段名：v1.2 起为 thumbs，v1.1 为 thumb；更早的电脑端不接收缩略图 */
const THUMB_FIELDS = ['thumbs', 'thumb', null] as const;
const _thumbFieldByServer = new Map<string, number>();

/** 同一文件重发时沿用同一个 ID，电脑端据此识别“其实上次已收到”，避免重复 */
const _uploadIds = new WeakMap<File, Map<string, string>>();

function getUploadId(file: File, conversationId: string): string {
  let byConv = _uploadIds.get(file);
  if (!byConv) {
    byConv = new Map();
    _uploadIds.set(file, byConv);
  }
  let id = byConv.get(conversationId);
  if (!id) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    id = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    byConv.set(conversationId, id);
  }
  return id;
}

interface UploadFailure extends Error {
  status: number;
  code?: string;
}

function uploadFailure(message: string, status = 0, code?: string): UploadFailure {
  return Object.assign(new Error(message), { status, code });
}

function isRetryableUploadFailure(status: number): boolean {
  if (status === 507) return false; // 电脑磁盘已满，重试无意义
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

async function isFileReadable(file: File): Promise<boolean> {
  if (file.size === 0) return true;
  try {
    await file.slice(0, 1).arrayBuffer();
    return true;
  } catch {
    return false;
  }
}

function uploadFilesWithHandleImpl(
  conversationId: string,
  files: File[],
  caption: string,
  onProgress?: UploadProgressCallback
): UploadHandle {
  const controller = new AbortController();
  const { signal } = controller;
  const totalBytes = files.reduce((sum, f) => sum + (f.size || 0), 0);

  const throwIfAborted = () => {
    if (signal.aborted) throw createAbortError();
  };

  const wait = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        window.clearTimeout(timer);
        reject(createAbortError());
      };
      const timer = window.setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });

  let samples: Array<{ t: number; loaded: number }> = [];
  let lastEmitAt = 0;

  const emit = (
    stage: UploadProgressInfo['stage'],
    loadedBytes: number,
    fileIndex: number,
    attempt: number,
    force = false
  ) => {
    if (!onProgress) return;
    const now = Date.now();
    samples.push({ t: now, loaded: loadedBytes });
    while (samples.length > 2 && samples[1].t < now - UPLOAD_SPEED_WINDOW_MS) samples.shift();
    if (!force && now - lastEmitAt < UPLOAD_PROGRESS_THROTTLE_MS) return;
    lastEmitAt = now;
    const oldest = samples[0];
    const dtSec = Math.max((now - oldest.t) / 1000, 0.05);
    const speedBytesPerSec =
      stage === 'uploading' ? Math.max(0, (loadedBytes - oldest.loaded) / dtSec) : 0;
    const percent = totalBytes > 0 ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100)) : 0;
    onProgress(percent, speedBytesPerSec, {
      stage,
      percent,
      loadedBytes,
      totalBytes,
      speedBytesPerSec,
      fileIndex,
      attempt,
    });
  };

  const sendOnce = (
    file: File,
    thumb: Blob | null,
    meta: unknown,
    onLoaded: (loaded: number) => void
  ) =>
    new Promise<{ messages: Message[] }>((resolve, reject) => {
      const serverKey = getServerBaseUrl();
      const thumbField = THUMB_FIELDS[_thumbFieldByServer.get(serverKey) ?? 0];

      const formData = new FormData();
      formData.append('files', file, file.name || 'file');
      if (thumb && thumbField) {
        formData.append(thumbField, thumb, `thumb_0.${thumb.type === 'image/webp' ? 'webp' : 'jpg'}`);
      }
      formData.append('meta', JSON.stringify([meta]));
      if (caption.trim()) formData.append('caption', caption.trim());

      const xhr = new XMLHttpRequest();
      // 每次尝试都重新取地址：重试期间手机可能已自动切换到电脑的新 IP
      xhr.open(
        'POST',
        buildApiUrl(
          `/api/conversations/${conversationId}/messages/upload?clientId=${getUploadId(file, conversationId)}`
        )
      );
      const token = getDeviceToken();
      if (token) xhr.setRequestHeader('X-Device-Token', token);

      let stallTimer = 0;
      let stalled = false;
      const armStallTimer = () => {
        window.clearTimeout(stallTimer);
        stallTimer = window.setTimeout(() => {
          stalled = true;
          xhr.abort();
        }, UPLOAD_STALL_TIMEOUT_MS);
      };
      const onAbort = () => xhr.abort();
      signal.addEventListener('abort', onAbort, { once: true });
      xhr.onloadend = () => {
        window.clearTimeout(stallTimer);
        signal.removeEventListener('abort', onAbort);
      };

      xhr.upload.onprogress = (e) => {
        armStallTimer();
        onLoaded(Math.min(e.loaded, file.size));
      };
      xhr.onload = () => {
        const issuedToken = xhr.getResponseHeader('X-Issued-Device-Token');
        if (issuedToken) setDeviceToken(issuedToken);

        let body: { messages?: Message[]; message?: string; error?: string } | null = null;
        try {
          body = JSON.parse(xhr.responseText);
        } catch {
          // 非 JSON 响应，按状态码处理
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          if (Array.isArray(body?.messages)) resolve({ messages: body.messages });
          else reject(uploadFailure('解析服务器响应失败'));
          return;
        }
        reject(
          uploadFailure(
            body?.message || body?.error || `上传失败 (${xhr.status})`,
            xhr.status,
            body?.error
          )
        );
      };
      xhr.onerror = () => reject(uploadFailure('网络异常，上传中断，请确认手机和电脑在同一 Wi-Fi'));
      xhr.onabort = () =>
        reject(stalled ? uploadFailure('上传长时间无响应，请检查 Wi-Fi 连接') : createAbortError());

      armStallTimer();
      xhr.send(formData);
    });

  const sendFile = async (file: File, fileIndex: number, doneBytes: number) => {
    emit('preparing', doneBytes, fileIndex, 0, true);
    let thumb: Blob | null = null;
    let meta: unknown = { width: 0, height: 0, duration: 0, hasThumb: false };
    try {
      const extracted = await extractMediaThumbnails([file]);
      thumb = extracted.thumbs[0] ?? null;
      meta = extracted.meta[0] ?? meta;
    } catch {
      // 缩略图生成失败不影响发送原文件
    }

    for (let attempt = 0; ; ) {
      throwIfAborted();
      samples = [];
      emit('uploading', doneBytes, fileIndex, attempt, true);
      try {
        return await sendOnce(file, thumb, meta, (loaded) =>
          emit('uploading', doneBytes + loaded, fileIndex, attempt)
        );
      } catch (err) {
        throwIfAborted();
        const failure = err as UploadFailure;

        // 旧版电脑端不认识缩略图字段时会整单拒绝：换成它认识的字段重发，并记住结果
        const serverKey = getServerBaseUrl();
        const fieldIdx = _thumbFieldByServer.get(serverKey) ?? 0;
        if (failure.code === 'LIMIT_UNEXPECTED_FILE' && thumb && THUMB_FIELDS[fieldIdx]) {
          _thumbFieldByServer.set(serverKey, fieldIdx + 1);
          continue;
        }

        if (!isRetryableUploadFailure(failure.status) || attempt >= UPLOAD_RETRY_DELAYS_MS.length) {
          throw failure;
        }
        // 相册授权过期等导致文件读不出来时，浏览器同样只报“网络错误”，重试没有意义
        if (!(await isFileReadable(file))) {
          throw uploadFailure(`「${file.name}」已无法读取，请重新选择该文件`, 400);
        }
        throwIfAborted();
        emit('retrying', doneBytes, fileIndex, attempt + 1, true);
        await wait(UPLOAD_RETRY_DELAYS_MS[attempt]);
        attempt += 1;
      }
    }
  };

  // 每个文件单独一个请求：中途断线只需重发当前这一个，已发完的不受影响
  const run = async () => {
    const messages: Message[] = [];
    const uploadedFiles: File[] = [];
    let doneBytes = 0;
    try {
      for (let i = 0; i < files.length; i++) {
        throwIfAborted();
        const res = await sendFile(files[i], i, doneBytes);
        messages.push(...res.messages);
        uploadedFiles.push(files[i]);
        _uploadIds.get(files[i])?.delete(conversationId);
        doneBytes += files[i].size || 0;
      }
      return { messages };
    } catch (err) {
      throw Object.assign(err as Error, { uploadedFiles, uploadedMessages: messages });
    }
  };

  return { promise: run(), abort: () => controller.abort() };
}

export const api = {
  getAuthStatus: () => request<AuthStatus>('/api/auth/status'),

  pairDevice: (pairCode: string, deviceName: string) =>
    request<{ authenticated: boolean; token: string; device: DeviceInfo; serverId?: string }>(
      '/api/auth/pair',
      {
        method: 'POST',
        body: JSON.stringify({ pairCode, deviceName }),
      }
    ),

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
    params?: { type?: string; q?: string; limit?: number; before?: number; beforeId?: string }
  ) => {
    const sp = new URLSearchParams();
    if (params?.type) sp.set('type', params.type);
    if (params?.q) sp.set('q', params.q);
    if (params?.limit) sp.set('limit', String(params.limit));
    if (params?.before) sp.set('before', String(params.before));
    if (params?.beforeId) sp.set('beforeId', params.beforeId);
    const qs = sp.toString();
    return request<{ messages: Message[]; hasMore?: boolean }>(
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

  uploadFilesWithHandle: uploadFilesWithHandleImpl,

  uploadFiles: (
    conversationId: string,
    files: File[],
    caption: string,
    onProgress?: (percent: number, speedBytesPerSec: number) => void
  ): Promise<{ messages: Message[] }> => {
    const handle = uploadFilesWithHandleImpl(
      conversationId,
      files,
      caption,
      onProgress
        ? (percent, speed) => {
            onProgress(percent, speed);
          }
        : undefined
    );
    return handle.promise;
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
