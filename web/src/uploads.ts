import { useCallback, useEffect, useRef, useState } from 'react';
import { api, getDeviceToken, getUploadUrl, parseUploadResponse, UploadError } from './api';
import { hasNativeBridge, LanDropNative, nativePreviewUrl, type NativeFile } from './native';
import type { Message } from './types';

/** 待发送 / 正在发送的文件：浏览器 File 或安卓原生 content:// URI 二选一 */
export interface UploadSource {
  name: string;
  size: number;
  mime: string;
  file?: File;
  native?: NativeFile;
}

export interface StagedItem extends UploadSource {
  key: string;
  previewUrl: string | null;
}

export type UploadStatus = 'queued' | 'uploading' | 'done' | 'error' | 'cancelled';

export interface UploadItem extends UploadSource {
  id: string;
  clientId: string;
  conversationId: string;
  caption: string;
  status: UploadStatus;
  loaded: number;
  attempts: number;
  error?: string;
}

const MAX_AUTO_RETRY = 2;
const THUMB_EDGE = 480;

export function randomId(prefix = ''): string {
  const rand =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}${rand}`.slice(0, 48);
}

export function sourceFromFile(file: File): UploadSource {
  return { name: file.name || 'file', size: file.size, mime: file.type || '', file };
}

export function sourceFromNative(nf: NativeFile): UploadSource {
  return { name: nf.name, size: nf.size, mime: nf.mimeType || '', native: nf };
}

export function toStaged(src: UploadSource): StagedItem {
  const isImage = src.mime.startsWith('image/') || /\.(jpe?g|png|gif|webp|bmp|avif)$/i.test(src.name);
  let previewUrl: string | null = null;
  if (isImage) {
    if (src.file) previewUrl = URL.createObjectURL(src.file);
    else if (src.native) previewUrl = nativePreviewUrl(src.native.uri);
  }
  return { ...src, key: randomId('s_'), previewUrl };
}

export function releaseStaged(item: StagedItem) {
  if (item.previewUrl && item.previewUrl.startsWith('blob:')) {
    URL.revokeObjectURL(item.previewUrl);
  }
}

// ---------------------------------------------------------------------------
// 浏览器端缩略图：电脑 / 手机浏览器发送的图片也附带 480px JPEG 缩略图，
// 列表滚动时不再解码几十 MB 的原图。失败（如 HEIC）则不附带，服务端回退原图。
// ---------------------------------------------------------------------------

function canvasToJpeg(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.8);
    } catch {
      resolve(null);
    }
  });
}

function drawScaled(source: CanvasImageSource, w: number, h: number): Promise<Blob | null> {
  if (!w || !h) return Promise.resolve(null);
  const scale = Math.min(1, THUMB_EDGE / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.resolve(null);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvasToJpeg(canvas);
}

async function imageThumb(file: File): Promise<Blob | null> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file);
      try {
        return await drawScaled(bmp, bmp.width, bmp.height);
      } finally {
        bmp.close();
      }
    } catch (_) {}
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return await drawScaled(img, img.naturalWidth, img.naturalHeight);
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function videoThumb(file: File): Promise<Blob | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    let settled = false;
    const done = (b: Blob | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve(b);
    };
    const timer = window.setTimeout(() => done(null), 5000);
    video.muted = true;
    video.preload = 'metadata';
    video.playsInline = true;
    video.onloadeddata = () => {
      video.currentTime = Math.min(1, (video.duration || 2) / 2);
    };
    video.onseeked = () => {
      drawScaled(video, video.videoWidth, video.videoHeight).then(done, () => done(null));
    };
    video.onerror = () => done(null);
    video.src = url;
  });
}

async function makeWebThumb(file: File): Promise<Blob | null> {
  const type = file.type || '';
  try {
    if (type.startsWith('image/') && !/heic|heif/i.test(type)) return await imageThumb(file);
    if (type.startsWith('video/')) return await videoThumb(file);
    // 部分安卓相册给出的文件没有 MIME：小于 50MB 时尝试按图片解码，不是图片会直接失败返回 null
    if (!type && file.size < 50 * 1024 * 1024) return await imageThumb(file);
  } catch (_) {}
  return null;
}

// ---------------------------------------------------------------------------
// 上传队列：逐个文件发送（保持顺序），网络错误自动重试，失败项可手动重试/移除。
// ---------------------------------------------------------------------------

export interface UploadQueueApi {
  items: UploadItem[];
  speed: number;
  enqueue: (conversationId: string, sources: UploadSource[], caption?: string) => void;
  retry: (id: string) => void;
  cancel: (id: string) => void;
  remove: (id: string) => void;
  clearFinished: () => void;
}

export function useUploadQueue(options: {
  onUploaded: (messages: Message[]) => void;
  onBatchFinished: (summary: { done: number; failed: number }) => void;
}): UploadQueueApi {
  const [items, setItems] = useState<UploadItem[]>([]);
  const [speed, setSpeed] = useState(0);
  const itemsRef = useRef<UploadItem[]>([]);
  const runningRef = useRef(false);
  const abortRef = useRef<{ id: string; abort: () => void } | null>(null);
  const optsRef = useRef(options);
  optsRef.current = options;
  const batchRef = useRef({ done: 0, failed: 0 });

  // 速率：最近几秒的滑动窗口
  const samplesRef = useRef<{ t: number; bytes: number }[]>([]);
  const totalSentRef = useRef(0);

  const commit = useCallback((updater: (prev: UploadItem[]) => UploadItem[]) => {
    itemsRef.current = updater(itemsRef.current);
    setItems(itemsRef.current);
  }, []);

  const patch = useCallback(
    (id: string, changes: Partial<UploadItem>) => {
      commit((prev) => prev.map((it) => (it.id === id ? { ...it, ...changes } : it)));
    },
    [commit]
  );

  const recordBytes = useCallback((delta: number) => {
    if (delta <= 0) return;
    totalSentRef.current += delta;
    const now = Date.now();
    const samples = samplesRef.current;
    samples.push({ t: now, bytes: totalSentRef.current });
    while (samples.length > 2 && now - samples[0].t > 3000) samples.shift();
    const first = samples[0];
    const dt = (now - first.t) / 1000;
    if (dt > 0.3) setSpeed((totalSentRef.current - first.bytes) / dt);
  }, []);

  const uploadItem = useCallback(
    async (item: UploadItem): Promise<Message[]> => {
      let lastLoaded = 0;
      const onProgress = (loaded: number) => {
        recordBytes(loaded - lastLoaded);
        lastLoaded = loaded;
        patch(item.id, { loaded });
      };

      if (item.native && hasNativeBridge()) {
        const uploadId = item.clientId;
        const handle = await LanDropNative.addListener('uploadProgress', (ev) => {
          if (ev.uploadId === uploadId) onProgress(ev.loaded);
        });
        abortRef.current = {
          id: item.id,
          abort: () => {
            LanDropNative.cancelUpload({ uploadId }).catch(() => {});
          },
        };
        try {
          const res = await LanDropNative.upload({
            uploadId,
            url: getUploadUrl(item.conversationId, item.clientId),
            token: getDeviceToken(),
            uri: item.native.uri,
            name: item.name,
            mimeType: item.mime || 'application/octet-stream',
            size: item.size,
            caption: item.caption,
            thumbnail: true,
          });
          return parseUploadResponse(res.status, res.body).messages;
        } catch (err: any) {
          if (err instanceof UploadError) throw err;
          if (err?.code === 'CANCELLED') throw new UploadError('已取消', -1, false);
          throw new UploadError(err?.message || '网络异常，上传中断', 0, true);
        } finally {
          handle.remove();
        }
      }

      if (!item.file) throw new UploadError('文件已失效，请重新选择', 400, false);
      const thumb = await makeWebThumb(item.file);
      const controller = new AbortController();
      abortRef.current = { id: item.id, abort: () => controller.abort() };
      const res = await api.uploadOne(item.conversationId, item.file, {
        clientId: item.clientId,
        caption: item.caption,
        thumb,
        onProgress: (loaded) => onProgress(loaded),
        signal: controller.signal,
      });
      return res.messages;
    },
    [patch, recordBytes]
  );

  const pump = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    try {
      for (;;) {
        const next = itemsRef.current.find((it) => it.status === 'queued');
        if (!next) break;
        patch(next.id, { status: 'uploading', loaded: 0, error: undefined, attempts: next.attempts + 1 });
        try {
          const messages = await uploadItem(next);
          patch(next.id, { status: 'done', loaded: next.size });
          batchRef.current.done += 1;
          optsRef.current.onUploaded(messages);
        } catch (err: any) {
          const current = itemsRef.current.find((it) => it.id === next.id);
          if (!current || current.status === 'cancelled') {
            continue;
          }
          const ue = err instanceof UploadError ? err : new UploadError(err?.message || '上传失败', 0, true);
          if (ue.status === -1) {
            patch(next.id, { status: 'cancelled' });
            continue;
          }
          if (ue.retryable && current.attempts <= MAX_AUTO_RETRY) {
            // 指数退避后自动重试（同一个 clientId，服务端已收下时不会重复）
            patch(next.id, { status: 'queued', error: `${ue.message}，正在重试...` });
            await new Promise((r) => window.setTimeout(r, 1500 * current.attempts));
            continue;
          }
          patch(next.id, { status: 'error', error: ue.message });
          batchRef.current.failed += 1;
        } finally {
          abortRef.current = null;
        }
      }
    } finally {
      runningRef.current = false;
      setSpeed(0);
      samplesRef.current = [];
      const summary = batchRef.current;
      if (summary.done + summary.failed > 0) {
        batchRef.current = { done: 0, failed: 0 };
        optsRef.current.onBatchFinished(summary);
      }
      // 成功项短暂保留后自动移出列表
      window.setTimeout(() => {
        commit((prev) => prev.filter((it) => it.status !== 'done' && it.status !== 'cancelled'));
      }, 1200);
    }
  }, [commit, patch, uploadItem]);

  const enqueue = useCallback(
    (conversationId: string, sources: UploadSource[], caption = '') => {
      if (sources.length === 0) return;
      const newItems: UploadItem[] = sources.map((src, idx) => ({
        ...src,
        id: randomId('u_'),
        clientId: randomId('c'),
        conversationId,
        // 附言只随第一个文件发送，避免每张图片下面重复一遍
        caption: idx === 0 ? caption : '',
        status: 'queued',
        loaded: 0,
        attempts: 0,
      }));
      commit((prev) => [...prev, ...newItems]);
      pump();
    },
    [commit, pump]
  );

  const retry = useCallback(
    (id: string) => {
      patch(id, { status: 'queued', attempts: 0, error: undefined, loaded: 0 });
      pump();
    },
    [patch, pump]
  );

  const cancel = useCallback(
    (id: string) => {
      const it = itemsRef.current.find((x) => x.id === id);
      if (!it) return;
      if (it.status === 'uploading' && abortRef.current?.id === id) {
        patch(id, { status: 'cancelled' });
        abortRef.current.abort();
      } else if (it.status === 'queued' || it.status === 'error') {
        commit((prev) => prev.filter((x) => x.id !== id));
      }
    },
    [commit, patch]
  );

  const remove = useCallback(
    (id: string) => {
      commit((prev) => prev.filter((x) => x.id !== id || x.status === 'uploading'));
    },
    [commit]
  );

  const clearFinished = useCallback(() => {
    commit((prev) => prev.filter((x) => x.status === 'queued' || x.status === 'uploading'));
  }, [commit]);

  // 页面关闭前提醒还有未完成的上传（浏览器 / 桌面端）
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (itemsRef.current.some((it) => it.status === 'uploading' || it.status === 'queued')) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, []);

  return { items, speed, enqueue, retry, cancel, remove, clearFinished };
}
