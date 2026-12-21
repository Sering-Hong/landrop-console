export interface MediaMetaItem {
  width: number;
  height: number;
  duration: number;
  hasThumb: boolean;
}

export interface ExtractedMediaResult {
  thumbs: (Blob | null)[];
  meta: MediaMetaItem[];
}

const MAX_THUMB_EDGE = 480;
const MAX_THUMB_BYTES = 450 * 1024;
const VIDEO_TIMEOUT_MS = 2500;
const MAX_CONCURRENCY = 3;

const EMPTY_META: MediaMetaItem = {
  width: 0,
  height: 0,
  duration: 0,
  hasThumb: false,
};

function computeThumbSize(width: number, height: number): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: 0, height: 0 };
  const maxEdge = Math.max(width, height);
  if (maxEdge <= MAX_THUMB_EDGE) {
    return { width: Math.round(width), height: Math.round(height) };
  }
  const scale = MAX_THUMB_EDGE / maxEdge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function toCanvasBlob(
  canvas: HTMLCanvasElement,
  mime: string,
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), mime, quality);
    } catch {
      resolve(null);
    }
  });
}

async function exportThumbnailBlob(
  canvas: HTMLCanvasElement,
  originalFileSize: number
): Promise<Blob | null> {
  // Prefer WebP; verify browser actually produced webp (some WebViews fall back to PNG)
  let blob = await toCanvasBlob(canvas, 'image/webp', 0.78);
  if (!blob || blob.type !== 'image/webp') {
    blob = await toCanvasBlob(canvas, 'image/jpeg', 0.8);
  }
  if (!blob || blob.size === 0) return null;

  // Retry at lower quality if close to or over the 450KB cap
  if (blob.size >= MAX_THUMB_BYTES) {
    const fallbackMime = blob.type === 'image/webp' ? 'image/webp' : 'image/jpeg';
    const retry = await toCanvasBlob(canvas, fallbackMime, 0.58);
    if (retry && retry.size > 0 && retry.size < blob.size) {
      blob = retry;
    }
  }

  if (blob.size >= MAX_THUMB_BYTES) return null;
  if (originalFileSize > 0 && blob.size >= originalFileSize) return null;
  return blob;
}

function loadImageElement(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Image decode failed'));
    };
    img.src = url;
  });
}

async function processImageFile(
  file: File
): Promise<{ thumb: Blob | null; meta: MediaMetaItem }> {
  const mime = (file.type || '').toLowerCase();
  if (mime === 'image/svg+xml') {
    return { thumb: null, meta: { ...EMPTY_META } };
  }

  const isGif = mime === 'image/gif' || file.name.toLowerCase().endsWith('.gif');
  let bitmap: ImageBitmap | null = null;
  let imgEl: HTMLImageElement | null = null;

  try {
    let width = 0;
    let height = 0;

    if (typeof createImageBitmap === 'function') {
      try {
        bitmap = await createImageBitmap(file);
        width = bitmap.width;
        height = bitmap.height;
      } catch {
        bitmap = null;
      }
    }

    if (!bitmap) {
      imgEl = await loadImageElement(file);
      width = imgEl.naturalWidth || imgEl.width || 0;
      height = imgEl.naturalHeight || imgEl.height || 0;
    }

    if (width <= 0 || height <= 0) {
      return { thumb: null, meta: { ...EMPTY_META } };
    }

    // Keep animated GIFs intact — record dimensions without generating static thumb
    if (isGif) {
      return {
        thumb: null,
        meta: { width, height, duration: 0, hasThumb: false },
      };
    }

    const target = computeThumbSize(width, height);
    const canvas = document.createElement('canvas');
    canvas.width = target.width;
    canvas.height = target.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return {
        thumb: null,
        meta: { width, height, duration: 0, hasThumb: false },
      };
    }

    ctx.drawImage(bitmap || imgEl!, 0, 0, target.width, target.height);
    const blob = await exportThumbnailBlob(canvas, file.size);

    // Release canvas backing buffer immediately
    canvas.width = 0;
    canvas.height = 0;

    return {
      thumb: blob,
      meta: {
        width,
        height,
        duration: 0,
        hasThumb: Boolean(blob),
      },
    };
  } catch {
    return { thumb: null, meta: { ...EMPTY_META } };
  } finally {
    if (bitmap) {
      try {
        bitmap.close();
      } catch {
        // ignore
      }
    }
  }
}

async function processVideoFile(
  file: File
): Promise<{ thumb: Blob | null; meta: MediaMetaItem }> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'metadata';

  let width = 0;
  let height = 0;
  let duration = 0;

  try {
    const blob = await new Promise<Blob | null>((resolve) => {
      let settled = false;
      const finish = (result: Blob | null) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        video.onloadedmetadata = null;
        video.onseeked = null;
        video.onloadeddata = null;
        video.onerror = null;
        resolve(result);
      };

      const captureFrame = async () => {
        if (settled) return;
        if (width <= 0 || height <= 0) {
          width = video.videoWidth || 0;
          height = video.videoHeight || 0;
        }
        if (width <= 0 || height <= 0) {
          finish(null);
          return;
        }
        const target = computeThumbSize(width, height);
        const canvas = document.createElement('canvas');
        canvas.width = target.width;
        canvas.height = target.height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          finish(null);
          return;
        }
        try {
          ctx.drawImage(video, 0, 0, target.width, target.height);
          const poster = await exportThumbnailBlob(canvas, file.size);
          canvas.width = 0;
          canvas.height = 0;
          finish(poster);
        } catch {
          canvas.width = 0;
          canvas.height = 0;
          finish(null);
        }
      };

      const timer = window.setTimeout(() => {
        finish(null);
      }, VIDEO_TIMEOUT_MS);

      video.onerror = () => finish(null);

      video.onloadedmetadata = () => {
        width = video.videoWidth || 0;
        height = video.videoHeight || 0;
        duration =
          Number.isFinite(video.duration) && video.duration > 0
            ? Math.round(video.duration * 10) / 10
            : 0;

        if (width <= 0 || height <= 0) {
          finish(null);
          return;
        }

        const seekTime = duration > 0 ? Math.min(0.5, duration / 4) : 0;
        if (seekTime > 0.01) {
          video.onseeked = () => {
            void captureFrame();
          };
          try {
            video.currentTime = seekTime;
          } catch {
            if (video.readyState >= 2) {
              void captureFrame();
            } else {
              video.onloadeddata = () => {
                void captureFrame();
              };
            }
          }
        } else if (video.readyState >= 2) {
          void captureFrame();
        } else {
          video.onloadeddata = () => {
            void captureFrame();
          };
        }
      };

      video.src = url;
      video.load();
    });

    return {
      thumb: blob,
      meta: {
        width,
        height,
        duration,
        hasThumb: Boolean(blob),
      },
    };
  } catch {
    return {
      thumb: null,
      meta: { width, height, duration, hasThumb: false },
    };
  } finally {
    try {
      video.pause();
      video.removeAttribute('src');
      video.load();
    } catch {
      // ignore
    }
    URL.revokeObjectURL(url);
  }
}

async function processSingleFile(
  file: File
): Promise<{ thumb: Blob | null; meta: MediaMetaItem }> {
  const mime = (file.type || '').toLowerCase();
  if (mime.startsWith('image/')) {
    return processImageFile(file);
  }
  if (mime.startsWith('video/')) {
    return processVideoFile(file);
  }
  return { thumb: null, meta: { ...EMPTY_META } };
}

export async function extractMediaThumbnails(files: File[]): Promise<ExtractedMediaResult> {
  const count = files.length;
  const thumbs: (Blob | null)[] = new Array(count).fill(null);
  const meta: MediaMetaItem[] = new Array(count);

  if (count === 0) {
    return { thumbs, meta };
  }

  let nextIdx = 0;
  const workerCount = Math.min(MAX_CONCURRENCY, count);

  const runWorker = async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= count) break;
      const res = await processSingleFile(files[idx]);
      thumbs[idx] = res.thumb;
      meta[idx] = res.meta;
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return { thumbs, meta };
}
