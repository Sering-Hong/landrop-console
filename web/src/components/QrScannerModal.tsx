import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  Flashlight,
  FlashlightOff,
  ImagePlus,
  Loader2,
  RefreshCw,
  Settings,
  X,
} from 'lucide-react';
import { isNativeAndroid, openAppSettings } from '../nativeBridge';

interface Props {
  open: boolean;
  onClose: () => void;
  onDetected: (text: string) => void;
}

interface DetectedBarcode {
  rawValue?: string;
}

interface BarcodeDetectorInstance {
  detect(source: ImageBitmapSource): Promise<DetectedBarcode[]>;
}

interface BarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): BarcodeDetectorInstance;
  getSupportedFormats?: () => Promise<string[]>;
}

async function createNativeQrDetector(): Promise<BarcodeDetectorInstance | null> {
  if (typeof window === 'undefined') return null;
  const Ctor = (window as unknown as { BarcodeDetector?: BarcodeDetectorConstructor })
    .BarcodeDetector;
  if (!Ctor) return null;
  try {
    if (typeof Ctor.getSupportedFormats === 'function') {
      const formats = await Ctor.getSupportedFormats();
      if (Array.isArray(formats) && !formats.includes('qr_code')) {
        return null;
      }
    }
    return new Ctor({ formats: ['qr_code'] });
  } catch {
    return null;
  }
}

function waitForVideoMetadata(video: HTMLVideoElement): Promise<void> {
  return new Promise((resolve) => {
    if (video.readyState >= HTMLMediaElement.HAVE_METADATA && video.videoWidth > 0) {
      resolve();
      return;
    }
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      video.removeEventListener('loadedmetadata', finish);
      video.removeEventListener('canplay', finish);
      window.clearTimeout(fallbackTimer);
      resolve();
    };
    video.addEventListener('loadedmetadata', finish, { once: true });
    video.addEventListener('canplay', finish, { once: true });
    const fallbackTimer = window.setTimeout(finish, 1200);
  });
}

type JsQrFn = typeof import('jsqr').default;
let jsQrPromise: Promise<JsQrFn> | null = null;

function loadJsQr(): Promise<JsQrFn> {
  if (!jsQrPromise) {
    jsQrPromise = import('jsqr').then((mod) => mod.default);
  }
  return jsQrPromise;
}

function decodeRegionWithJsQr(
  jsQR: JsQrFn,
  source: HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  maxDim: number
): string | null {
  if (sw <= 0 || sh <= 0) return null;
  const scale = Math.min(1, maxDim / Math.max(sw, sh));
  const outW = Math.max(1, Math.round(sw * scale));
  const outH = Math.max(1, Math.round(sh * scale));
  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, outW, outH);
  const imgData = ctx.getImageData(0, 0, outW, outH);
  const code = jsQR(imgData.data, outW, outH, {
    inversionAttempts: 'attemptBoth',
  });
  return code?.data?.trim() || null;
}

export const QrScannerModal: React.FC<Props> = ({ open, onClose, onDetected }) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const onDetectedRef = useRef(onDetected);
  onDetectedRef.current = onDetected;

  const streamRef = useRef<MediaStream | null>(null);
  const videoTrackRef = useRef<MediaStreamTrack | null>(null);
  const detectedRef = useRef(false);
  const processingImageRef = useRef(false);

  const [cameraError, setCameraError] = useState('');
  const [imageError, setImageError] = useState('');
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [starting, setStarting] = useState(true);
  const [processingImage, setProcessingImage] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  const stopActiveStream = useCallback(() => {
    const stream = streamRef.current;
    if (stream) {
      stream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      streamRef.current = null;
    }
    videoTrackRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const emitDetected = useCallback(
    (rawValue: string) => {
      const clean = rawValue.trim();
      if (!clean || detectedRef.current) return;
      detectedRef.current = true;
      stopActiveStream();
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        try {
          navigator.vibrate(60);
        } catch {
          // ignore
        }
      }
      onDetectedRef.current(clean);
    },
    [stopActiveStream]
  );

  // Desktop Escape key to close scanner modal
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  // Camera stream lifecycle depends ONLY on [open, retryTick] (never onDetected!)
  useEffect(() => {
    if (!open) {
      detectedRef.current = false;
      processingImageRef.current = false;
      setProcessingImage(false);
      setTorchOn(false);
      setTorchSupported(false);
      setCameraError('');
      setImageError('');
      setPermissionDenied(false);
      stopActiveStream();
      return;
    }

    detectedRef.current = false;
    let stopped = false;
    let timeoutId: number | null = null;
    let rafId: number | null = null;
    let frameCount = 0;

    const clearScheduled = () => {
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
        timeoutId = null;
      }
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const startCamera = async () => {
      setCameraError('');
      setImageError('');
      setPermissionDenied(false);
      setStarting(true);
      setTorchOn(false);
      setTorchSupported(false);

      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('当前环境不支持调用摄像头，请使用下方「从相册识别二维码」');
        }

        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });

        if (stopped) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        const videoTrack = stream.getVideoTracks()[0] || null;
        videoTrackRef.current = videoTrack;

        if (videoTrack) {
          try {
            const caps = videoTrack.getCapabilities?.() as
              | (MediaTrackCapabilities & { focusMode?: string[]; torch?: boolean })
              | undefined;
            if (caps?.focusMode?.includes('continuous')) {
              videoTrack
                .applyConstraints({
                  advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
                })
                .catch(() => {});
            }
            setTorchSupported(Boolean(caps?.torch));
          } catch {
            // Ignore unsupported capability queries
          }
        }

        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await waitForVideoMetadata(video);
          if (stopped) {
            stopActiveStream();
            return;
          }
          await video.play().catch(() => {});
        }

        if (stopped) {
          stopActiveStream();
          return;
        }

        setStarting(false);

        let nativeDetector = await createNativeQrDetector();
        let jsQrFn: JsQrFn | null = null;

        const scheduleNext = () => {
          if (stopped || detectedRef.current) return;
          timeoutId = window.setTimeout(() => {
            timeoutId = null;
            if (stopped || detectedRef.current) return;
            rafId = window.requestAnimationFrame(() => {
              rafId = null;
              void scanFrame();
            });
          }, 160);
        };

        const scanFrame = async () => {
          if (stopped || detectedRef.current) return;
          if (processingImageRef.current) {
            scheduleNext();
            return;
          }

          const v = videoRef.current;
          const c = canvasRef.current;

          if (v && v.readyState >= v.HAVE_CURRENT_DATA && v.videoWidth > 0 && v.videoHeight > 0) {
            // 1. Prefer hardware-accelerated native BarcodeDetector when available
            if (nativeDetector) {
              try {
                const barcodes = await nativeDetector.detect(v);
                if (stopped || detectedRef.current) return;
                const match = barcodes.find((b) => Boolean(b.rawValue?.trim()));
                if (match?.rawValue) {
                  emitDetected(match.rawValue);
                  return;
                }
              } catch {
                // Fall back to jsQR if WebView's BarcodeDetector fails on <video>
                nativeDetector = null;
              }
            }

            // 2. jsQR fallback: crop centered viewfinder square (~512px) with attemptBoth
            if (!nativeDetector && c) {
              if (!jsQrFn) {
                try {
                  jsQrFn = await loadJsQr();
                } catch {
                  scheduleNext();
                  return;
                }
                if (stopped || detectedRef.current) return;
              }
              frameCount += 1;
              const vw = v.videoWidth;
              const vh = v.videoHeight;
              const minSide = Math.min(vw, vh);
              // Primarily scan tight central square matching viewfinder; every 4th tick widen to full square
              const ratio = frameCount % 4 === 0 ? 1.0 : 0.78;
              const cropSize = Math.max(1, Math.round(minSide * ratio));
              const sx = Math.max(0, Math.round((vw - cropSize) / 2));
              const sy = Math.max(0, Math.round((vh - cropSize) / 2));
              const outSize = Math.min(cropSize, 512);

              if (c.width !== outSize || c.height !== outSize) {
                c.width = outSize;
                c.height = outSize;
              }
              const ctx = c.getContext('2d', { willReadFrequently: true });
              if (ctx) {
                ctx.drawImage(v, sx, sy, cropSize, cropSize, 0, 0, outSize, outSize);
                const imgData = ctx.getImageData(0, 0, outSize, outSize);
                const code = jsQrFn(imgData.data, outSize, outSize, {
                  inversionAttempts: 'attemptBoth',
                });
                if (code?.data?.trim()) {
                  emitDetected(code.data);
                  return;
                }
              }
            }
          }

          scheduleNext();
        };

        void scanFrame();
      } catch (err: unknown) {
        if (stopped) return;
        setStarting(false);
        const errName = err instanceof Error ? err.name : '';
        const errMsg = err instanceof Error ? err.message : '';
        const isDenied =
          errName === 'NotAllowedError' ||
          errName === 'PermissionDeniedError' ||
          /permission|denied/i.test(errMsg);
        setPermissionDenied(isDenied);
        setCameraError(
          isDenied
            ? '未获得相机权限，请在系统设置中开启 LanDrop 的相机权限后重试，或直接从相册选择二维码图片'
            : errMsg || '无法打开摄像头，请重试或从相册选择二维码图片'
        );
      }
    };

    void startCamera();

    return () => {
      stopped = true;
      clearScheduled();
      stopActiveStream();
    };
  }, [open, retryTick, emitDetected, stopActiveStream]);

  const handleToggleTorch = async () => {
    const track = videoTrackRef.current;
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  };

  const handleOpenSettings = async () => {
    await openAppSettings();
  };

  const handleRetryCamera = () => {
    setRetryTick((t) => t + 1);
  };

  const handleImagePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || detectedRef.current) return;

    processingImageRef.current = true;
    setProcessingImage(true);
    setImageError('');

    const url = URL.createObjectURL(file);
    const img = new Image();

    img.onload = async () => {
      try {
        let decoded: string | null = null;

        // Pass 1: native BarcodeDetector directly on image if supported
        const detector = await createNativeQrDetector();
        if (detector) {
          try {
            const barcodes = await detector.detect(img);
            decoded = barcodes.find((b) => Boolean(b.rawValue?.trim()))?.rawValue?.trim() || null;
          } catch {
            // Fall through to jsQR passes
          }
        }

        // Pass 2-4: lazily load jsQR only when BarcodeDetector didn't decode
        if (!decoded) {
          const jsQR = await loadJsQr();

          // Pass 2: jsQR on full image up to 1600px with attemptBoth
          decoded = decodeRegionWithJsQr(jsQR, img, 0, 0, img.width, img.height, 1600);

          // Pass 3: jsQR on centered square crop (helps tall phone screenshots like 1080x2400)
          if (!decoded) {
            const minSide = Math.min(img.width, img.height);
            const sx = Math.round((img.width - minSide) / 2);
            const sy = Math.round((img.height - minSide) / 2);
            decoded = decodeRegionWithJsQr(jsQR, img, sx, sy, minSide, minSide, 1200);
          }

          // Pass 4: jsQR on tighter central 65% crop for small QR inside full-screen screenshots
          if (!decoded) {
            const cropSize = Math.round(Math.min(img.width, img.height) * 0.65);
            const sx = Math.round((img.width - cropSize) / 2);
            const sy = Math.round((img.height - cropSize) / 2);
            decoded = decodeRegionWithJsQr(jsQR, img, sx, sy, cropSize, cropSize, 1024);
          }
        }

        if (decoded) {
          emitDetected(decoded);
        } else {
          setImageError('未在图片中识别到有效二维码，请换一张清晰截图或对准屏幕扫码');
        }
      } finally {
        URL.revokeObjectURL(url);
        processingImageRef.current = false;
        setProcessingImage(false);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(url);
      processingImageRef.current = false;
      setProcessingImage(false);
      setImageError('读取图片失败，请重试');
    };

    img.src = url;
  };

  if (!open) return null;

  const nativeAndroid = isNativeAndroid();

  return (
    <div
      data-qr-scanner="true"
      className="fixed inset-0 z-[60] bg-black flex flex-col"
    >
      {/* 顶栏 */}
      <div className="safe-top px-4 py-3 flex items-center justify-between text-white bg-black/70 backdrop-blur-xs z-10">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Camera className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>扫描电脑端 LanDrop 二维码</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭扫码"
          className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full bg-white/15 hover:bg-white/25 active:scale-95 text-white cursor-pointer transition"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* 摄像头取景区 */}
      <div className="relative flex-1 flex items-center justify-center overflow-hidden bg-black">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="w-full h-full object-cover"
        />
        <canvas ref={canvasRef} className="hidden" />

        {/* 取景框 */}
        {!cameraError && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6">
            <div className="w-60 h-60 sm:w-64 sm:h-64 rounded-3xl border-2 border-emerald-400 shadow-[0_0_0_9999px_rgba(0,0,0,0.48)] relative">
              <div className="absolute -top-0.5 -left-0.5 w-6 h-6 border-t-4 border-l-4 border-emerald-400 rounded-tl-2xl" />
              <div className="absolute -top-0.5 -right-0.5 w-6 h-6 border-t-4 border-r-4 border-emerald-400 rounded-tr-2xl" />
              <div className="absolute -bottom-0.5 -left-0.5 w-6 h-6 border-b-4 border-l-4 border-emerald-400 rounded-bl-2xl" />
              <div className="absolute -bottom-0.5 -right-0.5 w-6 h-6 border-b-4 border-r-4 border-emerald-400 rounded-br-2xl" />
            </div>
            <p className="text-xs text-white/90 mt-5 text-center leading-relaxed max-w-xs">
              {starting
                ? '正在打开摄像头...'
                : '将电脑左上角「设备」中的二维码放入框内即可自动识别'}
            </p>
          </div>
        )}

        {/* 手电筒开关（仅当摄像头支持 torch 时显示） */}
        {!cameraError && !starting && torchSupported && (
          <div className="absolute bottom-5 inset-x-0 flex justify-center z-10">
            <button
              type="button"
              onClick={handleToggleTorch}
              className={`min-h-[44px] px-4 py-2 rounded-full text-xs font-medium flex items-center gap-2 backdrop-blur-sm cursor-pointer transition active:scale-95 ${
                torchOn
                  ? 'bg-amber-400 text-slate-950 shadow-lg shadow-amber-400/30'
                  : 'bg-black/60 text-white border border-white/20 hover:bg-black/75'
              }`}
            >
              {torchOn ? (
                <FlashlightOff className="w-4 h-4" />
              ) : (
                <Flashlight className="w-4 h-4 text-amber-300" />
              )}
              {torchOn ? '关闭手电筒' : '打开手电筒'}
            </button>
          </div>
        )}

        {/* 摄像头权限 / 启动错误提示 */}
        {cameraError && (
          <div className="absolute inset-x-5 max-w-sm mx-auto bg-slate-900/95 border border-white/15 rounded-2xl p-5 text-center text-white space-y-4 z-10">
            <p className="text-xs text-rose-300 leading-relaxed">{cameraError}</p>
            <div className="flex flex-col gap-2.5">
              {permissionDenied && nativeAndroid && (
                <button
                  type="button"
                  onClick={handleOpenSettings}
                  className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 active:scale-[0.99] text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer transition"
                >
                  <Settings className="w-4 h-4" />
                  去系统设置开启相机权限
                </button>
              )}
              <button
                type="button"
                onClick={handleRetryCamera}
                className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-white/15 hover:bg-white/25 active:scale-[0.99] text-white text-xs font-medium flex items-center justify-center gap-2 cursor-pointer transition"
              >
                <RefreshCw className="w-4 h-4" />
                重新尝试
              </button>
            </div>
          </div>
        )}

        {/* 相册图片识别失败的浮层提示 */}
        {imageError && !cameraError && (
          <div className="absolute top-4 inset-x-4 max-w-md mx-auto bg-rose-950/95 border border-rose-500/40 rounded-2xl px-4 py-3 text-xs text-rose-100 flex items-center justify-between gap-3 z-20">
            <span className="leading-relaxed">{imageError}</span>
            <button
              type="button"
              onClick={() => setImageError('')}
              aria-label="关闭提示"
              className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-full bg-white/10 hover:bg-white/20 text-white shrink-0 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* 相册图片解析中遮罩 */}
        {processingImage && (
          <div className="absolute inset-0 bg-black/75 backdrop-blur-xs flex flex-col items-center justify-center gap-3 text-white z-30">
            <Loader2 className="w-7 h-7 text-emerald-400 animate-spin" />
            <span className="text-xs font-medium">正在识别图片中的二维码...</span>
          </div>
        )}
      </div>

      {/* 底部从相册选图 */}
      <div className="safe-bottom px-4 py-4 bg-black/85 flex items-center justify-center z-10">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={handleImagePick}
        />
        <button
          type="button"
          disabled={processingImage}
          onClick={() => fileInputRef.current?.click()}
          className="min-h-[44px] px-5 py-2.5 rounded-2xl bg-white/15 hover:bg-white/25 disabled:opacity-50 active:scale-[0.99] text-white text-xs font-medium flex items-center gap-2 cursor-pointer transition"
        >
          <ImagePlus className="w-4 h-4 text-emerald-400" />
          从相册选择二维码图片
        </button>
      </div>
    </div>
  );
};
