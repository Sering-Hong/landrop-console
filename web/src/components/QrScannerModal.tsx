import React, { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { Camera, ImagePlus, X } from 'lucide-react';

interface Props {
  open: boolean;
  onClose: () => void;
  onDetected: (text: string) => void;
}

export const QrScannerModal: React.FC<Props> = ({ open, onClose, onDetected }) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(true);

  useEffect(() => {
    if (!open) return;
    let stream: MediaStream | null = null;
    let timer: number | null = null;
    let stopped = false;

    const startCamera = async () => {
      setError('');
      setStarting(true);
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('当前环境不支持调用摄像头，请使用下方「从相册识别二维码」');
        }
        stream = await navigator.mediaDevices.getUserMedia({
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
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play();
        }
        setStarting(false);

        const scanFrame = () => {
          if (stopped) return;
          const v = videoRef.current;
          const c = canvasRef.current;
          if (v && c && v.readyState === v.HAVE_ENOUGH_DATA && v.videoWidth > 0) {
            const targetW = Math.min(v.videoWidth, 640);
            const targetH = Math.round((v.videoHeight / v.videoWidth) * targetW);
            c.width = targetW;
            c.height = targetH;
            const ctx = c.getContext('2d', { willReadFrequently: true });
            if (ctx) {
              ctx.drawImage(v, 0, 0, targetW, targetH);
              const imgData = ctx.getImageData(0, 0, targetW, targetH);
              const code = jsQR(imgData.data, targetW, targetH, {
                inversionAttempts: 'dontInvert',
              });
              if (code?.data) {
                stopped = true;
                if (navigator.vibrate) navigator.vibrate(60);
                onDetected(code.data.trim());
                return;
              }
            }
          }
          timer = window.setTimeout(scanFrame, 180);
        };
        scanFrame();
      } catch (err: any) {
        setStarting(false);
        setError(
          err?.name === 'NotAllowedError'
            ? '未获得相机权限，请在手机系统设置中允许相机权限，或直接从相册选择二维码图片'
            : err?.message || '无法打开摄像头，请尝试从相册选择二维码图片'
        );
      }
    };

    startCamera();

    return () => {
      stopped = true;
      if (timer) window.clearTimeout(timer);
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
    };
  }, [open, onDetected]);

  const handleImagePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        const maxDim = 1024;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        c.width = Math.round(img.width * scale);
        c.height = Math.round(img.height * scale);
        const ctx = c.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, c.width, c.height);
          const data = ctx.getImageData(0, 0, c.width, c.height);
          const code = jsQR(data.data, c.width, c.height);
          if (code?.data) {
            onDetected(code.data.trim());
          } else {
            setError('未在图片中识别到有效二维码，请换一张清晰截图');
          }
        }
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      setError('读取图片失败');
    };
    img.src = url;
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[70] bg-black flex flex-col">
      {/* 顶栏 */}
      <div className="px-4 py-3.5 flex items-center justify-between text-white bg-black/60 z-10">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Camera className="w-4 h-4 text-emerald-400" />
          扫描电脑端 LanDrop 二维码
        </div>
        <button
          onClick={onClose}
          className="p-2 rounded-full bg-white/15 hover:bg-white/25 text-white cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* 摄像头取景区 */}
      <div className="relative flex-1 flex items-center justify-center overflow-hidden bg-black">
        <video
          ref={videoRef}
          playsInline
          muted
          className="w-full h-full object-cover"
        />
        <canvas ref={canvasRef} className="hidden" />

        {/* 取景框 */}
        {!error && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
            <div className="w-60 h-60 rounded-3xl border-2 border-emerald-400 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)] relative">
              <div className="absolute -top-0.5 -left-0.5 w-6 h-6 border-t-4 border-l-4 border-emerald-400 rounded-tl-2xl" />
              <div className="absolute -top-0.5 -right-0.5 w-6 h-6 border-t-4 border-r-4 border-emerald-400 rounded-tr-2xl" />
              <div className="absolute -bottom-0.5 -left-0.5 w-6 h-6 border-b-4 border-l-4 border-emerald-400 rounded-bl-2xl" />
              <div className="absolute -bottom-0.5 -right-0.5 w-6 h-6 border-b-4 border-r-4 border-emerald-400 rounded-br-2xl" />
            </div>
            <p className="text-xs text-white/85 mt-5 px-4 text-center">
              {starting
                ? '正在打开摄像头...'
                : '将电脑左上角「设备」中的二维码放入框内即可自动连接'}
            </p>
          </div>
        )}

        {error && (
          <div className="absolute inset-x-6 bg-slate-900/90 border border-white/15 rounded-2xl p-5 text-center text-white space-y-3">
            <p className="text-xs text-rose-300 leading-relaxed">{error}</p>
          </div>
        )}
      </div>

      {/* 底部从相册选图 */}
      <div className="px-4 py-4 bg-black/80 flex items-center justify-center safe-bottom">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={handleImagePick}
        />
        <button
          onClick={() => fileInputRef.current?.click()}
          className="px-5 py-2.5 rounded-2xl bg-white/15 hover:bg-white/25 text-white text-xs font-medium flex items-center gap-2 cursor-pointer"
        >
          <ImagePlus className="w-4 h-4 text-emerald-400" />
          从相册选择二维码图片
        </button>
      </div>
    </div>
  );
};
