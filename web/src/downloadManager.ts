import { useSyncExternalStore } from 'react';
import { buildApiUrl, getDeviceToken, getFileUrl } from './api';
import {
  DEFAULT_ANDROID_SAVE_DIRECTORY,
  DEFAULT_SAVE_DIRECTORY,
  getSaveDirectory,
  isNativeAndroid,
  nativeCancelDownload,
  nativeDownloadFile,
  nativeOpenFile,
  onDownloadProgress,
  pickSaveDirectory,
  resetSaveDirectory,
  setSaveOptions,
  type NativeDownloadProgressEvent,
  type SaveOptionsUpdate,
} from './nativeBridge';
import type { DownloadTask, Message, SaveDirectoryInfo } from './types';

// Minimal typings for browser File System Access API (no extra @types package required)
interface FsaWritableStream {
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}

interface FsaFileHandle {
  createWritable(): Promise<FsaWritableStream>;
}

interface FsaDirectoryHandle {
  name: string;
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean }
  ): Promise<FsaDirectoryHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FsaFileHandle>;
}

type WindowWithDirectoryPicker = Window & {
  showDirectoryPicker?: (options?: {
    mode?: 'read' | 'readwrite';
  }) => Promise<FsaDirectoryHandle>;
};

export interface DownloadManagerSnapshot {
  tasks: Record<string, DownloadTask>;
  activeCount: number;
  totalProgress: number;
  saveDir: SaveDirectoryInfo;
}

interface QueuedDownloadItem {
  downloadId: string;
  message: Message;
  conversationName?: string;
}

const WEB_SAVE_OPTS_KEY = 'landrop_web_save_opts_v1';
const LARGE_WEB_FILE_THRESHOLD = 300 * 1024 * 1024; // 300 MB
const SPEED_WINDOW_MS = 500;
const PROGRESS_THROTTLE_MS = 100;

function sanitizeFileName(name: string): string {
  const cleaned = (name || 'file').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  return cleaned || 'file';
}

function loadWebSaveOptions(): { saveMediaToGallery: boolean; subfolderByConversation: boolean } {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(WEB_SAVE_OPTS_KEY) : null;
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        saveMediaToGallery: parsed.saveMediaToGallery !== false,
        subfolderByConversation: Boolean(parsed.subfolderByConversation),
      };
    }
  } catch {
    // ignore
  }
  return { saveMediaToGallery: true, subfolderByConversation: false };
}

function persistWebSaveOptions(opts: {
  saveMediaToGallery: boolean;
  subfolderByConversation: boolean;
}): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(WEB_SAVE_OPTS_KEY, JSON.stringify(opts));
    }
  } catch {
    // ignore
  }
}

function triggerBrowserAnchorDownload(href: string, fileName: string): void {
  const a = document.createElement('a');
  a.href = href;
  a.download = fileName;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

class DownloadManager {
  private tasks: Record<string, DownloadTask> = {};
  private saveDir: SaveDirectoryInfo;
  private snapshot: DownloadManagerSnapshot;

  private listeners = new Set<() => void>();
  private queue: QueuedDownloadItem[] = [];
  private activeDownloadIds = new Set<string>();
  private downloadIdToMessageId = new Map<string, string>();
  private messageSourceMap = new Map<string, { message: Message; conversationName?: string }>();
  private webAbortControllers = new Map<string, AbortController>();
  private lastEmitTimeByTask = new Map<string, number>();

  private webDirHandle: FsaDirectoryHandle | null = null;
  private nativeInitialized = false;
  private initialSaveDirPromise: Promise<SaveDirectoryInfo> | null = null;
  private nativeUnsubscribe: (() => void) | null = null;
  private idCounter = 0;

  constructor() {
    if (isNativeAndroid()) {
      this.saveDir = { ...DEFAULT_ANDROID_SAVE_DIRECTORY };
    } else {
      const webOpts = loadWebSaveOptions();
      this.saveDir = {
        ...DEFAULT_SAVE_DIRECTORY,
        ...webOpts,
      };
    }
    this.snapshot = this.buildSnapshot();
  }

  private ensureNativeInit(): void {
    if (!isNativeAndroid() || this.nativeInitialized) return;
    this.nativeInitialized = true;
    this.bindNativeProgressListener();
    this.initialSaveDirPromise = this.refreshSaveDir().catch(() => ({ ...this.saveDir }));
  }

  private bindNativeProgressListener(): void {
    if (!isNativeAndroid()) return;
    if (this.nativeUnsubscribe) {
      this.nativeUnsubscribe();
      this.nativeUnsubscribe = null;
    }
    this.nativeUnsubscribe = onDownloadProgress((event) => {
      this.handleNativeProgress(event);
    });
  }

  private getConcurrencyLimit(): number {
    return isNativeAndroid() ? 3 : 2;
  }

  private buildSnapshot(): DownloadManagerSnapshot {
    let activeCount = 0;
    let totalBytesSum = 0;
    let loadedBytesSum = 0;
    let percentFallbackSum = 0;

    const allTasks = Object.values(this.tasks);
    for (let i = 0; i < allTasks.length; i++) {
      const t = allTasks[i];
      if (t.status === 'queued' || t.status === 'downloading') {
        activeCount++;
        if (t.totalBytes > 0) {
          totalBytesSum += t.totalBytes;
          loadedBytesSum += Math.min(t.loadedBytes, t.totalBytes);
        } else {
          percentFallbackSum += t.percent;
        }
      }
    }

    let totalProgress = 0;
    if (activeCount > 0) {
      if (totalBytesSum > 0) {
        totalProgress = Math.min(100, Math.round((loadedBytesSum / totalBytesSum) * 100));
      } else {
        totalProgress = Math.min(100, Math.round(percentFallbackSum / activeCount));
      }
    }

    return {
      tasks: { ...this.tasks },
      activeCount,
      totalProgress,
      saveDir: { ...this.saveDir },
    };
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.ensureNativeInit();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): DownloadManagerSnapshot => {
    this.ensureNativeInit();
    return this.snapshot;
  };

  private resolveMessageId(idOrMessageId: string): string | null {
    if (this.tasks[idOrMessageId]) return idOrMessageId;
    const mapped = this.downloadIdToMessageId.get(idOrMessageId);
    if (mapped && this.tasks[mapped]) return mapped;
    return null;
  }

  private handleNativeProgress(event: NativeDownloadProgressEvent): void {
    const messageId = this.downloadIdToMessageId.get(event.downloadId);
    if (!messageId) return;
    const prev = this.tasks[messageId];
    if (!prev || prev.id !== event.downloadId) return;
    if (
      prev.status === 'completed' ||
      prev.status === 'failed' ||
      prev.status === 'cancelled'
    ) {
      return;
    }

    const now = Date.now();
    const isTerminal =
      event.status === 'completed' ||
      event.status === 'failed' ||
      event.status === 'cancelled';

    if (!isTerminal && event.status === prev.status) {
      const last = this.lastEmitTimeByTask.get(event.downloadId) || 0;
      if (now - last < PROGRESS_THROTTLE_MS && event.percent < 100) {
        return;
      }
    }
    this.lastEmitTimeByTask.set(event.downloadId, now);

    const totalBytes = event.totalBytes > 0 ? event.totalBytes : prev.totalBytes;
    const loadedBytes = Math.max(0, event.loadedBytes ?? prev.loadedBytes);
    const percent =
      event.status === 'completed'
        ? 100
        : Number.isFinite(event.percent)
          ? Math.min(100, Math.max(0, Math.round(event.percent)))
          : totalBytes > 0
            ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100))
            : prev.percent;

    this.tasks[messageId] = {
      ...prev,
      status: event.status,
      loadedBytes,
      totalBytes,
      percent,
      speedBytesPerSec: isTerminal ? 0 : Math.max(0, event.speedBytesPerSec || 0),
      uri: event.uri ?? prev.uri,
      displayPath: event.displayPath ?? prev.displayPath,
      error: event.error ?? (event.status === 'failed' ? prev.error : undefined),
      updatedAt: now,
    };

    this.emit();
  }

  downloadMessage = async (msg: Message, conversationName?: string): Promise<void> => {
    this.ensureNativeInit();
    if (!msg?.id) return;

    const existing = this.tasks[msg.id];
    if (existing && (existing.status === 'queued' || existing.status === 'downloading')) {
      return;
    }
    if (existing) {
      this.downloadIdToMessageId.delete(existing.id);
      this.lastEmitTimeByTask.delete(existing.id);
    }

    const downloadId = `dl_${msg.id}_${Date.now()}_${++this.idCounter}`;
    const now = Date.now();
    const fileName = msg.file_name || `file_${msg.id}`;
    const mimeType = msg.mime_type || 'application/octet-stream';

    this.downloadIdToMessageId.set(downloadId, msg.id);
    this.messageSourceMap.set(msg.id, { message: msg, conversationName });

    this.tasks[msg.id] = {
      id: downloadId,
      messageId: msg.id,
      fileName,
      mimeType,
      conversationName,
      totalBytes: msg.file_size || 0,
      loadedBytes: 0,
      percent: 0,
      speedBytesPerSec: 0,
      status: 'queued',
      startedAt: now,
      updatedAt: now,
    };

    this.queue.push({ downloadId, message: msg, conversationName });
    this.emit();
    this.pumpQueue();
  };

  downloadBatch = (messages: Message[], conversationName?: string): void => {
    this.ensureNativeInit();
    if (!Array.isArray(messages) || messages.length === 0) return;

    let added = false;
    const now = Date.now();

    for (const msg of messages) {
      if (!msg?.id || msg.type === 'text') continue;
      const existing = this.tasks[msg.id];
      if (existing && (existing.status === 'queued' || existing.status === 'downloading')) {
        continue;
      }
      if (existing) {
        this.downloadIdToMessageId.delete(existing.id);
        this.lastEmitTimeByTask.delete(existing.id);
      }

      const downloadId = `dl_${msg.id}_${now}_${++this.idCounter}`;
      const fileName = msg.file_name || `file_${msg.id}`;
      const mimeType = msg.mime_type || 'application/octet-stream';

      this.downloadIdToMessageId.set(downloadId, msg.id);
      this.messageSourceMap.set(msg.id, { message: msg, conversationName });

      this.tasks[msg.id] = {
        id: downloadId,
        messageId: msg.id,
        fileName,
        mimeType,
        conversationName,
        totalBytes: msg.file_size || 0,
        loadedBytes: 0,
        percent: 0,
        speedBytesPerSec: 0,
        status: 'queued',
        startedAt: now,
        updatedAt: now,
      };

      this.queue.push({ downloadId, message: msg, conversationName });
      added = true;
    }

    if (added) {
      this.emit();
      this.pumpQueue();
    }
  };

  private pumpQueue(): void {
    const limit = this.getConcurrencyLimit();
    while (this.activeDownloadIds.size < limit && this.queue.length > 0) {
      const next = this.queue.shift()!;
      const task = this.tasks[next.message.id];
      if (!task || task.id !== next.downloadId || task.status !== 'queued') {
        continue;
      }
      this.activeDownloadIds.add(next.downloadId);
      void this.executeDownload(next);
    }
  }

  private async executeDownload(item: QueuedDownloadItem): Promise<void> {
    const { downloadId, message } = item;
    const messageId = message.id;

    const current = this.tasks[messageId];
    if (!current || current.id !== downloadId || current.status === 'cancelled') {
      this.activeDownloadIds.delete(downloadId);
      this.pumpQueue();
      return;
    }

    this.tasks[messageId] = {
      ...current,
      status: 'downloading',
      updatedAt: Date.now(),
    };
    this.emit();

    try {
      if (isNativeAndroid()) {
        await this.executeNativeDownload(item);
      } else {
        await this.executeWebDownload(item);
      }
    } finally {
      this.activeDownloadIds.delete(downloadId);
      this.webAbortControllers.delete(downloadId);
      this.lastEmitTimeByTask.delete(downloadId);
      this.pumpQueue();
    }
  }

  private async executeNativeDownload(item: QueuedDownloadItem): Promise<void> {
    const { downloadId, message, conversationName } = item;
    const messageId = message.id;
    const fileName = message.file_name || `file_${messageId}`;
    const mimeType = message.mime_type || 'application/octet-stream';

    if (this.initialSaveDirPromise) {
      await this.initialSaveDirPromise;
    }

    const preCheck = this.tasks[messageId];
    if (!preCheck || preCheck.id !== downloadId || preCheck.status === 'cancelled') {
      return;
    }

    // Pass token via dedicated field (native plugin attaches X-Device-Token header, not URL query)
    const result = await nativeDownloadFile({
      downloadId,
      url: buildApiUrl(`/api/files/${messageId}?download=1`),
      token: getDeviceToken() || undefined,
      fileName,
      mimeType,
      expectedSize: message.file_size || undefined,
      conversationName,
      saveToGallery: this.saveDir.saveMediaToGallery,
    });

    const latest = this.tasks[messageId];
    if (!latest || latest.id !== downloadId) return;

    const now = Date.now();
    if (result.status === 'completed') {
      const total = result.totalBytes || latest.totalBytes;
      this.tasks[messageId] = {
        ...latest,
        status: 'completed',
        totalBytes: total,
        loadedBytes: result.loadedBytes || total,
        percent: 100,
        speedBytesPerSec: 0,
        uri: result.uri ?? latest.uri,
        displayPath: result.displayPath ?? latest.displayPath,
        error: undefined,
        updatedAt: now,
      };
    } else if (result.status === 'cancelled' || latest.status === 'cancelled') {
      this.tasks[messageId] = {
        ...latest,
        status: 'cancelled',
        speedBytesPerSec: 0,
        updatedAt: now,
      };
    } else {
      this.tasks[messageId] = {
        ...latest,
        status: 'failed',
        speedBytesPerSec: 0,
        error: result.error || latest.error || '下载失败',
        updatedAt: now,
      };
    }
    this.emit();
  }

  private async openWebWritable(
    fileName: string,
    conversationName?: string
  ): Promise<{ writable: FsaWritableStream; displayPath: string } | null> {
    if (!this.webDirHandle) return null;
    try {
      let targetDir = this.webDirHandle;
      let pathPrefix = this.webDirHandle.name;

      if (this.saveDir.subfolderByConversation && conversationName) {
        const subName = sanitizeFileName(conversationName);
        targetDir = await this.webDirHandle.getDirectoryHandle(subName, { create: true });
        pathPrefix = `${pathPrefix}/${subName}`;
      }

      const safeName = sanitizeFileName(fileName);
      const fileHandle = await targetDir.getFileHandle(safeName, { create: true });
      const writable = await fileHandle.createWritable();
      return {
        writable,
        displayPath: `${pathPrefix}/${safeName}`,
      };
    } catch {
      return null;
    }
  }

  private async executeWebDownload(item: QueuedDownloadItem): Promise<void> {
    const { downloadId, message, conversationName } = item;
    const messageId = message.id;
    const fileName = message.file_name || `file_${messageId}`;
    const mimeType = message.mime_type || 'application/octet-stream';

    // Large file without File System Access directory handle: delegate to browser download manager to avoid RAM OOM
    if ((message.file_size || 0) > LARGE_WEB_FILE_THRESHOLD && !this.webDirHandle) {
      triggerBrowserAnchorDownload(getFileUrl(messageId, true), fileName);
      const latest = this.tasks[messageId];
      if (latest && latest.id === downloadId) {
        this.tasks[messageId] = {
          ...latest,
          status: 'completed',
          loadedBytes: latest.totalBytes,
          percent: 100,
          speedBytesPerSec: 0,
          displayPath: '已交由浏览器下载',
          updatedAt: Date.now(),
        };
        this.emit();
      }
      return;
    }

    const controller = new AbortController();
    this.webAbortControllers.set(downloadId, controller);

    let writable: FsaWritableStream | null = null;
    let writablePath: string | undefined;

    try {
      const token = getDeviceToken();
      const headers: Record<string, string> = {};
      if (token) headers['X-Device-Token'] = token;

      const res = await fetch(buildApiUrl(`/api/files/${messageId}?download=1`), {
        headers,
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new Error(`下载失败 (${res.status})`);
      }

      const contentLengthHeader = res.headers.get('Content-Length');
      const headerSize = contentLengthHeader ? Number(contentLengthHeader) : 0;
      const totalBytes = headerSize > 0 ? headerSize : message.file_size || 0;

      const fsaTarget = await this.openWebWritable(fileName, conversationName);
      if (fsaTarget) {
        writable = fsaTarget.writable;
        writablePath = fsaTarget.displayPath;
      }

      const chunks: Uint8Array[] = [];
      let loadedBytes = 0;

      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const samples: Array<{ t: number; loaded: number }> = [{ t: Date.now(), loaded: 0 }];
        let lastEmit = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;

          if (writable) {
            await writable.write(value);
          } else {
            chunks.push(value);
          }

          loadedBytes += value.byteLength;
          const now = Date.now();
          samples.push({ t: now, loaded: loadedBytes });
          const cutoff = now - SPEED_WINDOW_MS;
          while (samples.length > 2 && samples[1].t < cutoff) {
            samples.shift();
          }

          if (now - lastEmit >= PROGRESS_THROTTLE_MS) {
            lastEmit = now;
            const oldest = samples[0];
            const dtSec = Math.max((now - oldest.t) / 1000, 0.05);
            const speedBytesPerSec = Math.max(0, (loadedBytes - oldest.loaded) / dtSec);
            const percent =
              totalBytes > 0 ? Math.min(99, Math.round((loadedBytes / totalBytes) * 100)) : 0;

            const current = this.tasks[messageId];
            if (current && current.id === downloadId && current.status === 'downloading') {
              this.tasks[messageId] = {
                ...current,
                loadedBytes,
                totalBytes: Math.max(totalBytes, loadedBytes),
                percent,
                speedBytesPerSec,
                updatedAt: now,
              };
              this.emit();
            }
          }
        }
      } else {
        const blob = await res.blob();
        const buf = new Uint8Array(await blob.arrayBuffer());
        loadedBytes = buf.byteLength;
        if (writable) {
          await writable.write(buf);
        } else {
          chunks.push(buf);
        }
      }

      if (writable) {
        await writable.close();
        writable = null;
      } else {
        const blob = new Blob(chunks as BlobPart[], { type: mimeType });
        const blobUrl = URL.createObjectURL(blob);
        triggerBrowserAnchorDownload(blobUrl, fileName);
        window.setTimeout(() => {
          URL.revokeObjectURL(blobUrl);
        }, 15_000);
      }

      const finalTotal = Math.max(totalBytes, loadedBytes);
      const latest = this.tasks[messageId];
      if (latest && latest.id === downloadId) {
        this.tasks[messageId] = {
          ...latest,
          status: 'completed',
          loadedBytes: finalTotal,
          totalBytes: finalTotal,
          percent: 100,
          speedBytesPerSec: 0,
          displayPath: writablePath || this.saveDir.displayPath,
          error: undefined,
          updatedAt: Date.now(),
        };
        this.emit();
      }
    } catch (err: unknown) {
      if (writable) {
        try {
          if (writable.abort) {
            await writable.abort();
          } else {
            await writable.close();
          }
        } catch {
          // ignore
        }
      }

      const latest = this.tasks[messageId];
      if (!latest || latest.id !== downloadId) return;

      const isAborted =
        (err instanceof Error && err.name === 'AbortError') || latest.status === 'cancelled';

      if (isAborted) {
        this.tasks[messageId] = {
          ...latest,
          status: 'cancelled',
          speedBytesPerSec: 0,
          updatedAt: Date.now(),
        };
      } else {
        const errMsg = err instanceof Error ? err.message : '下载失败';
        this.tasks[messageId] = {
          ...latest,
          status: 'failed',
          speedBytesPerSec: 0,
          error: errMsg,
          updatedAt: Date.now(),
        };
      }
      this.emit();
    }
  }

  cancelDownload = async (idOrMessageId: string): Promise<void> => {
    const messageId = this.resolveMessageId(idOrMessageId);
    if (!messageId) return;
    const task = this.tasks[messageId];
    if (!task) return;

    if (task.status !== 'queued' && task.status !== 'downloading') return;

    // Remove from pending queue if still queued
    this.queue = this.queue.filter((q) => q.downloadId !== task.id);

    this.tasks[messageId] = {
      ...task,
      status: 'cancelled',
      speedBytesPerSec: 0,
      updatedAt: Date.now(),
    };
    this.emit();

    if (isNativeAndroid()) {
      await nativeCancelDownload(task.id);
    } else {
      const controller = this.webAbortControllers.get(task.id);
      if (controller) {
        controller.abort();
        this.webAbortControllers.delete(task.id);
      }
    }
  };

  retryDownload = async (idOrMessageId: string): Promise<void> => {
    const messageId = this.resolveMessageId(idOrMessageId);
    if (!messageId) return;
    const source = this.messageSourceMap.get(messageId);
    if (!source) return;
    await this.downloadMessage(source.message, source.conversationName);
  };

  openDownloaded = async (idOrMessageId: string): Promise<boolean> => {
    const messageId = this.resolveMessageId(idOrMessageId);
    if (!messageId) return false;
    const task = this.tasks[messageId];
    if (!task || task.status !== 'completed') return false;

    if (isNativeAndroid()) {
      if (!task.uri) return false;
      return nativeOpenFile(task.uri, task.mimeType);
    }

    // On web, open file preview URL in a new tab if user clicks open
    try {
      window.open(getFileUrl(messageId, false), '_blank', 'noopener');
      return true;
    } catch {
      return false;
    }
  };

  clearCompleted = (): void => {
    let changed = false;
    const next: Record<string, DownloadTask> = {};
    for (const [msgId, task] of Object.entries(this.tasks)) {
      if (task.status === 'completed' || task.status === 'cancelled' || task.status === 'failed') {
        this.downloadIdToMessageId.delete(task.id);
        this.lastEmitTimeByTask.delete(task.id);
        changed = true;
      } else {
        next[msgId] = task;
      }
    }
    for (const [dlId, mappedMsgId] of this.downloadIdToMessageId.entries()) {
      if (next[mappedMsgId]?.id !== dlId) {
        this.downloadIdToMessageId.delete(dlId);
        this.lastEmitTimeByTask.delete(dlId);
      }
    }
    if (changed) {
      this.tasks = next;
      this.emit();
    }
  };

  refreshSaveDir = async (): Promise<SaveDirectoryInfo> => {
    if (isNativeAndroid()) {
      const info = await getSaveDirectory();
      this.saveDir = info;
      this.emit();
      return info;
    }
    return { ...this.saveDir };
  };

  pickSaveDir = async (): Promise<SaveDirectoryInfo> => {
    if (isNativeAndroid()) {
      const picked = await pickSaveDirectory();
      if (picked && !picked.cancelled) {
        const { cancelled: _cancelled, ...info } = picked;
        this.saveDir = info;
        this.emit();
      }
      return { ...this.saveDir };
    }

    // Desktop browser File System Access API support
    const win = window as WindowWithDirectoryPicker;
    if (typeof win.showDirectoryPicker === 'function') {
      try {
        const handle = await win.showDirectoryPicker({ mode: 'readwrite' });
        this.webDirHandle = handle;
        this.saveDir = {
          ...this.saveDir,
          uri: `fsa://${handle.name}`,
          displayPath: handle.name,
          isCustom: true,
          valid: true,
        };
        this.emit();
      } catch {
        // User cancelled directory picker or permission denied
      }
    }
    return { ...this.saveDir };
  };

  resetSaveDir = async (): Promise<SaveDirectoryInfo> => {
    if (isNativeAndroid()) {
      const info = await resetSaveDirectory();
      this.saveDir = info;
      this.emit();
      return info;
    }

    this.webDirHandle = null;
    this.saveDir = {
      ...DEFAULT_SAVE_DIRECTORY,
      saveMediaToGallery: this.saveDir.saveMediaToGallery,
      subfolderByConversation: this.saveDir.subfolderByConversation,
    };
    this.emit();
    return { ...this.saveDir };
  };

  updateSaveOptions = async (opts: SaveOptionsUpdate): Promise<SaveDirectoryInfo> => {
    if (isNativeAndroid()) {
      const info = await setSaveOptions(opts);
      this.saveDir = info;
      this.emit();
      return info;
    }

    const nextOpts = {
      saveMediaToGallery: opts.saveMediaToGallery ?? this.saveDir.saveMediaToGallery,
      subfolderByConversation:
        opts.subfolderByConversation ?? this.saveDir.subfolderByConversation,
    };
    persistWebSaveOptions(nextOpts);
    this.saveDir = {
      ...this.saveDir,
      ...nextOpts,
    };
    this.emit();
    return { ...this.saveDir };
  };
}

export const downloadManager = new DownloadManager();

const getActiveDownloadCountSnapshot = (): number => downloadManager.getSnapshot().activeCount;

export function useActiveDownloadCount(): number {
  return useSyncExternalStore(
    downloadManager.subscribe,
    getActiveDownloadCountSnapshot,
    getActiveDownloadCountSnapshot
  );
}

export function useDownloadManager() {
  const snapshot = useSyncExternalStore(
    downloadManager.subscribe,
    downloadManager.getSnapshot,
    downloadManager.getSnapshot
  );

  return {
    tasks: snapshot.tasks,
    activeCount: snapshot.activeCount,
    totalProgress: snapshot.totalProgress,
    saveDir: snapshot.saveDir,
    downloadMessage: downloadManager.downloadMessage,
    downloadBatch: downloadManager.downloadBatch,
    cancelDownload: downloadManager.cancelDownload,
    retryDownload: downloadManager.retryDownload,
    openDownloaded: downloadManager.openDownloaded,
    clearCompleted: downloadManager.clearCompleted,
    refreshSaveDir: downloadManager.refreshSaveDir,
    pickSaveDir: downloadManager.pickSaveDir,
    resetSaveDir: downloadManager.resetSaveDir,
    updateSaveOptions: downloadManager.updateSaveOptions,
  };
}
