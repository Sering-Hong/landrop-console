import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type {
  DiscoveredServer,
  DownloadStatus,
  NetworkInfo,
  SaveDirectoryInfo,
} from './types';

export interface NativeDownloadOptions {
  downloadId: string;
  url: string;
  token?: string;
  fileName: string;
  mimeType?: string;
  expectedSize?: number;
  conversationName?: string;
  saveToGallery?: boolean;
}

export interface NativeDownloadResult {
  downloadId: string;
  status: 'completed' | 'cancelled' | 'failed';
  uri?: string;
  displayPath?: string;
  totalBytes?: number;
  loadedBytes?: number;
  error?: string;
}

export interface NativeDownloadProgressEvent {
  downloadId: string;
  status: DownloadStatus;
  loadedBytes: number;
  totalBytes: number;
  percent: number;
  speedBytesPerSec: number;
  uri?: string;
  displayPath?: string;
  error?: string;
}

export interface SaveOptionsUpdate {
  saveMediaToGallery?: boolean;
  subfolderByConversation?: boolean;
}

export interface DiscoverServersOptions {
  timeoutMs?: number;
  port?: number;
  discoveryPort?: number;
  includeSubnetScan?: boolean;
}

export interface LanDropNativePlugin {
  pickSaveDirectory(): Promise<SaveDirectoryInfo & { cancelled?: boolean }>;
  getSaveDirectory(): Promise<SaveDirectoryInfo>;
  resetSaveDirectory(): Promise<SaveDirectoryInfo>;
  setSaveOptions(options: SaveOptionsUpdate): Promise<SaveDirectoryInfo>;
  downloadFile(options: NativeDownloadOptions): Promise<NativeDownloadResult>;
  cancelDownload(options: { downloadId: string }): Promise<{ cancelled: boolean }>;
  openFile(options: { uri: string; mimeType?: string }): Promise<{ opened: boolean }>;
  openAppSettings(): Promise<{ opened?: boolean }>;
  discoverServers(options?: DiscoverServersOptions): Promise<{ servers: DiscoveredServer[] }>;
  getNetworkInfo(): Promise<NetworkInfo>;
  setSystemBars(options: {
    dark: boolean;
    statusBarColor?: string;
    navigationBarColor?: string;
  }): Promise<void>;
  moveToBackground(): Promise<void>;
  setTransferActive(options: { active: boolean }): Promise<void>;
  addListener(
    eventName: 'downloadProgress',
    listenerFunc: (event: NativeDownloadProgressEvent) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'networkChanged',
    listenerFunc: (event: NetworkInfo) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'appResumed',
    listenerFunc: (event: { timestamp?: number }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'backButton',
    listenerFunc: (event: { timestamp?: number; canGoBack?: boolean }) => void
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'serverDiscovered',
    listenerFunc: (event: DiscoveredServer) => void
  ): Promise<PluginListenerHandle>;
}

const LanDropNative = registerPlugin<LanDropNativePlugin>('LanDropNative');

export const DEFAULT_SAVE_DIRECTORY: SaveDirectoryInfo = {
  uri: null,
  displayPath: '浏览器默认下载目录',
  isCustom: false,
  valid: true,
  saveMediaToGallery: true,
  subfolderByConversation: false,
};

export const DEFAULT_ANDROID_SAVE_DIRECTORY: SaveDirectoryInfo = {
  uri: null,
  displayPath: 'Download/LanDrop',
  isCustom: false,
  valid: true,
  saveMediaToGallery: true,
  subfolderByConversation: false,
};

export function isNativeAndroid(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (
    window as unknown as {
      Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string };
    }
  ).Capacitor;
  if (cap?.isNativePlatform?.() === true) {
    const platform = cap.getPlatform?.();
    if (!platform || platform === 'android') return true;
  }
  const { hostname, port, protocol } = window.location;
  if (
    hostname === 'localhost' &&
    !port &&
    (protocol === 'http:' || protocol === 'https:') &&
    typeof navigator !== 'undefined' &&
    /Android/i.test(navigator.userAgent)
  ) {
    return true;
  }
  return false;
}

function normalizeSaveDirectory(
  raw: Partial<SaveDirectoryInfo> | null | undefined,
  fallback: SaveDirectoryInfo
): SaveDirectoryInfo {
  if (!raw) return { ...fallback };
  return {
    uri: raw.uri ?? null,
    displayPath: raw.displayPath || fallback.displayPath,
    isCustom: Boolean(raw.isCustom),
    valid: raw.valid !== undefined ? Boolean(raw.valid) : true,
    saveMediaToGallery:
      raw.saveMediaToGallery !== undefined
        ? Boolean(raw.saveMediaToGallery)
        : fallback.saveMediaToGallery,
    subfolderByConversation:
      raw.subfolderByConversation !== undefined
        ? Boolean(raw.subfolderByConversation)
        : fallback.subfolderByConversation,
  };
}

function normalizeDiscoveredServer(raw: Partial<DiscoveredServer>): DiscoveredServer | null {
  const port = Number(raw.port) || 17890;
  const ip = String(raw.ip || '').trim();
  const url = String(raw.url || (ip ? `http://${ip}:${port}` : '')).trim().replace(/\/+$/, '');
  if (!url) return null;
  return {
    url,
    ip: ip || url.replace(/^https?:\/\//i, '').split(':')[0] || '',
    port,
    serverId: raw.serverId || undefined,
    hostName: raw.hostName || ip || url,
    authMode: raw.authMode || undefined,
    addresses: Array.isArray(raw.addresses) ? raw.addresses.filter(Boolean) : undefined,
  };
}

export async function pickSaveDirectory(): Promise<(SaveDirectoryInfo & { cancelled?: boolean }) | null> {
  if (!isNativeAndroid()) return null;
  try {
    const res = await LanDropNative.pickSaveDirectory();
    return {
      ...normalizeSaveDirectory(res, DEFAULT_ANDROID_SAVE_DIRECTORY),
      cancelled: Boolean(res?.cancelled),
    };
  } catch {
    return null;
  }
}

export async function getSaveDirectory(): Promise<SaveDirectoryInfo> {
  if (!isNativeAndroid()) return { ...DEFAULT_SAVE_DIRECTORY };
  try {
    const res = await LanDropNative.getSaveDirectory();
    return normalizeSaveDirectory(res, DEFAULT_ANDROID_SAVE_DIRECTORY);
  } catch {
    return { ...DEFAULT_ANDROID_SAVE_DIRECTORY };
  }
}

export async function resetSaveDirectory(): Promise<SaveDirectoryInfo> {
  if (!isNativeAndroid()) return { ...DEFAULT_SAVE_DIRECTORY };
  try {
    const res = await LanDropNative.resetSaveDirectory();
    return normalizeSaveDirectory(res, DEFAULT_ANDROID_SAVE_DIRECTORY);
  } catch {
    return { ...DEFAULT_ANDROID_SAVE_DIRECTORY };
  }
}

export async function setSaveOptions(opts: SaveOptionsUpdate): Promise<SaveDirectoryInfo> {
  if (!isNativeAndroid()) {
    return {
      ...DEFAULT_SAVE_DIRECTORY,
      saveMediaToGallery: opts.saveMediaToGallery ?? DEFAULT_SAVE_DIRECTORY.saveMediaToGallery,
      subfolderByConversation:
        opts.subfolderByConversation ?? DEFAULT_SAVE_DIRECTORY.subfolderByConversation,
    };
  }
  try {
    const res = await LanDropNative.setSaveOptions(opts);
    return normalizeSaveDirectory(res, DEFAULT_ANDROID_SAVE_DIRECTORY);
  } catch {
    return { ...DEFAULT_ANDROID_SAVE_DIRECTORY };
  }
}

export async function nativeDownloadFile(
  opts: NativeDownloadOptions
): Promise<NativeDownloadResult> {
  if (!isNativeAndroid()) {
    return {
      downloadId: opts.downloadId,
      status: 'failed',
      error: '当前环境不支持原生下载',
    };
  }
  try {
    const res = await LanDropNative.downloadFile(opts);
    return {
      downloadId: res?.downloadId || opts.downloadId,
      status: res?.status || 'completed',
      uri: res?.uri,
      displayPath: res?.displayPath,
      totalBytes: res?.totalBytes,
      loadedBytes: res?.loadedBytes,
      error: res?.error,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : '原生下载失败';
    return {
      downloadId: opts.downloadId,
      status: 'failed',
      error: msg,
    };
  }
}

export async function nativeCancelDownload(downloadId: string): Promise<boolean> {
  if (!isNativeAndroid()) return false;
  try {
    const res = await LanDropNative.cancelDownload({ downloadId });
    return Boolean(res?.cancelled);
  } catch {
    return false;
  }
}

export async function nativeOpenFile(uri: string, mimeType?: string): Promise<boolean> {
  if (!isNativeAndroid() || !uri) return false;
  try {
    const res = await LanDropNative.openFile({ uri, mimeType });
    return Boolean(res?.opened);
  } catch {
    return false;
  }
}

export async function openAppSettings(): Promise<boolean> {
  if (!isNativeAndroid()) return false;
  try {
    const res = await LanDropNative.openAppSettings();
    return res?.opened !== false;
  } catch {
    return false;
  }
}

export async function discoverLanServers(
  opts?: DiscoverServersOptions
): Promise<DiscoveredServer[]> {
  if (!isNativeAndroid()) return [];
  try {
    const res = await LanDropNative.discoverServers(opts || {});
    const rawList = Array.isArray(res) ? res : res?.servers;
    if (!Array.isArray(rawList)) return [];
    const seen = new Set<string>();
    const out: DiscoveredServer[] = [];
    for (const item of rawList) {
      const normalized = normalizeDiscoveredServer(item);
      if (!normalized) continue;
      const key = normalized.serverId || normalized.url;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(normalized);
    }
    return out;
  } catch {
    return [];
  }
}

export async function getNativeNetworkInfo(): Promise<NetworkInfo> {
  const fallback: NetworkInfo = {
    connected: typeof navigator !== 'undefined' ? navigator.onLine : true,
    isWifi: false,
    isVpn: false,
    localIp: null,
    localIps: [],
  };
  if (!isNativeAndroid()) return fallback;
  try {
    const res = await LanDropNative.getNetworkInfo();
    return {
      connected: Boolean(res?.connected),
      isWifi: Boolean(res?.isWifi),
      isVpn: Boolean(res?.isVpn),
      localIp: res?.localIp ?? null,
      localIps: Array.isArray(res?.localIps) ? res.localIps : [],
    };
  } catch {
    return fallback;
  }
}

export async function syncSystemBars(
  dark: boolean,
  statusBarColor?: string,
  navigationBarColor?: string
): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    await LanDropNative.setSystemBars({
      dark,
      statusBarColor,
      navigationBarColor,
    });
  } catch {
    // Ignore when native method unavailable
  }
}

/** 上传期间保持屏幕与 Wi-Fi 唤醒：上传由 WebView 执行，熄屏后系统会冻结它 */
export async function setTransferActive(active: boolean): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    await LanDropNative.setTransferActive({ active });
  } catch {
    // Ignore when native method unavailable
  }
}

export async function moveToBackground(): Promise<void> {
  if (!isNativeAndroid()) return;
  try {
    await LanDropNative.moveToBackground();
  } catch {
    // Ignore when native method unavailable
  }
}

function addNativeListener<T>(
  eventName:
    | 'downloadProgress'
    | 'networkChanged'
    | 'appResumed'
    | 'backButton'
    | 'serverDiscovered',
  cb: (event: T) => void
): () => void {
  if (!isNativeAndroid()) return () => {};
  let disposed = false;
  let handle: PluginListenerHandle | null = null;
  try {
    Promise.resolve(
      (
        LanDropNative.addListener as (
          name: string,
          fn: (payload: T) => void
        ) => Promise<PluginListenerHandle>
      )(eventName, (payload: T) => {
        if (!disposed) {
          try {
            cb(payload);
          } catch {
            // Isolate listener errors
          }
        }
      })
    )
      .then((h) => {
        if (disposed) {
          h?.remove().catch(() => {});
        } else {
          handle = h;
        }
      })
      .catch(() => {});
  } catch {
    // Ignore missing plugin in browser dev mode
  }

  return () => {
    disposed = true;
    if (handle) {
      handle.remove().catch(() => {});
      handle = null;
    }
  };
}

export function onDownloadProgress(
  cb: (event: NativeDownloadProgressEvent) => void
): () => void {
  return addNativeListener<NativeDownloadProgressEvent>('downloadProgress', cb);
}

export function onNetworkChanged(cb: (info: NetworkInfo) => void): () => void {
  return addNativeListener<NetworkInfo>('networkChanged', cb);
}

export function onAppResumed(cb: (event: { timestamp?: number }) => void): () => void {
  return addNativeListener<{ timestamp?: number }>('appResumed', cb);
}

export function onBackButton(
  cb: (event: { timestamp?: number; canGoBack?: boolean }) => void
): () => void {
  return addNativeListener<{ timestamp?: number; canGoBack?: boolean }>('backButton', cb);
}

export function onServerDiscovered(cb: (server: DiscoveredServer) => void): () => void {
  return addNativeListener<DiscoveredServer>('serverDiscovered', (raw) => {
    const normalized = normalizeDiscoveredServer(raw);
    if (normalized) cb(normalized);
  });
}
