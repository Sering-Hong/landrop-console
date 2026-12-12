import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, X } from 'lucide-react';
import { getFileUrl, getThumbUrl } from '../api';
import type { Message } from '../types';
import { formatFileSize } from '../utils';

interface Props {
  images: Message[];
  activeId: string | null;
  onChange: (id: string | null) => void;
  onSave: (msg: Message) => void;
}

interface Transform {
  scale: number;
  x: number;
  y: number;
}

const IDENTITY: Transform = { scale: 1, x: 0, y: 0 };
const MAX_SCALE = 5;

/**
 * 原图灯箱：先显示缩略图，原图加载完成后替换；
 * 支持双指缩放、双击放大、放大后拖动、未放大时左右滑动切换 / 下滑关闭。
 */
export const LightboxModal: React.FC<Props> = ({ images, activeId, onChange, onSave }) => {
  const index = images.findIndex((m) => m.id === activeId);
  const current = index >= 0 ? images[index] : null;

  const [t, setT] = useState<Transform>(IDENTITY);
  const [originalLoaded, setOriginalLoaded] = useState(false);
  const [originalFailed, setOriginalFailed] = useState(false);
  const [thumbFailed, setThumbFailed] = useState(false);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });

  const tRef = useRef(t);
  tRef.current = t;

  const goPrev = useCallback(() => {
    if (index > 0) onChange(images[index - 1].id);
  }, [index, images, onChange]);
  const goNext = useCallback(() => {
    if (index >= 0 && index < images.length - 1) onChange(images[index + 1].id);
  }, [index, images, onChange]);

  useEffect(() => {
    setT(IDENTITY);
    setOriginalLoaded(false);
    setOriginalFailed(false);
    setThumbFailed(false);
    setDragOffset({ x: 0, y: 0 });
  }, [activeId]);

  useEffect(() => {
    if (!current) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onChange(null);
      if (e.key === 'ArrowLeft') goPrev();
      if (e.key === 'ArrowRight') goNext();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current, onChange, goPrev, goNext]);

  // 预加载相邻原图，左右切换更顺滑
  useEffect(() => {
    if (index < 0) return;
    const neighbors = [images[index - 1], images[index + 1]].filter(Boolean) as Message[];
    const imgs = neighbors.map((m) => {
      const img = new Image();
      img.decoding = 'async';
      img.src = getThumbUrl(m.id);
      return img;
    });
    return () => {
      imgs.forEach((img) => (img.src = ''));
    };
  }, [index, images]);

  // ---------------- 手势 ----------------
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{
    startDist: number;
    startScale: number;
    startX: number;
    startY: number;
    startTx: number;
    startTy: number;
    moved: boolean;
    pinching: boolean;
  } | null>(null);
  const lastTap = useRef(0);

  const clampScale = (s: number) => Math.min(MAX_SCALE, Math.max(1, s));

  const onPointerDown = (e: React.PointerEvent) => {
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = Array.from(pointers.current.values());
    if (pts.length === 2) {
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      gesture.current = {
        startDist: dist || 1,
        startScale: tRef.current.scale,
        startX: (pts[0].x + pts[1].x) / 2,
        startY: (pts[0].y + pts[1].y) / 2,
        startTx: tRef.current.x,
        startTy: tRef.current.y,
        moved: true,
        pinching: true,
      };
    } else if (pts.length === 1) {
      gesture.current = {
        startDist: 1,
        startScale: tRef.current.scale,
        startX: e.clientX,
        startY: e.clientY,
        startTx: tRef.current.x,
        startTy: tRef.current.y,
        moved: false,
        pinching: false,
      };
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId) || !gesture.current) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    const pts = Array.from(pointers.current.values());

    if (pts.length >= 2 && g.pinching) {
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const cx = (pts[0].x + pts[1].x) / 2;
      const cy = (pts[0].y + pts[1].y) / 2;
      const scale = clampScale((g.startScale * dist) / g.startDist);
      setT({
        scale,
        x: scale === 1 ? 0 : g.startTx + (cx - g.startX),
        y: scale === 1 ? 0 : g.startTy + (cy - g.startY),
      });
      return;
    }

    const dx = e.clientX - g.startX;
    const dy = e.clientY - g.startY;
    if (Math.abs(dx) > 6 || Math.abs(dy) > 6) g.moved = true;
    if (tRef.current.scale > 1) {
      setT((prev) => ({ ...prev, x: g.startTx + dx, y: g.startTy + dy }));
    } else if (!g.pinching) {
      setDragOffset({ x: dx, y: Math.max(0, dy) });
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const g = gesture.current;
    pointers.current.delete(e.pointerId);
    if (pointers.current.size > 0) {
      // 双指松开一指：转为单指拖动
      const remaining = Array.from(pointers.current.values())[0];
      if (g) {
        g.pinching = false;
        g.startX = remaining.x;
        g.startY = remaining.y;
        g.startTx = tRef.current.x;
        g.startTy = tRef.current.y;
      }
      return;
    }
    gesture.current = null;
    if (!g) return;

    if (g.pinching || tRef.current.scale > 1) {
      if (tRef.current.scale <= 1.02) setT(IDENTITY);
      if (!g.moved) handleTap(e);
      return;
    }

    const dx = e.clientX - g.startX;
    const dy = e.clientY - g.startY;
    setDragOffset({ x: 0, y: 0 });
    if (g.moved) {
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy)) {
        if (dx < 0) goNext();
        else goPrev();
      } else if (dy > 110 && Math.abs(dy) > Math.abs(dx)) {
        onChange(null);
      }
      return;
    }
    handleTap(e);
  };

  const handleTap = (e: React.PointerEvent) => {
    const now = Date.now();
    if (now - lastTap.current < 300) {
      lastTap.current = 0;
      if (tRef.current.scale > 1) {
        setT(IDENTITY);
      } else {
        // 以点击位置为中心放大
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const cx = e.clientX - (rect.left + rect.width / 2);
        const cy = e.clientY - (rect.top + rect.height / 2);
        const scale = 2.5;
        setT({ scale, x: -cx * (scale - 1), y: -cy * (scale - 1) });
      }
    } else {
      lastTap.current = now;
    }
  };

  const onWheel = (e: React.WheelEvent) => {
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    setT((prev) => {
      const scale = clampScale(prev.scale * factor);
      return scale === 1 ? IDENTITY : { ...prev, scale };
    });
  };

  if (!current) return null;

  const showThumb = !originalLoaded && !thumbFailed;
  const dismissProgress = Math.min(1, dragOffset.y / 300);

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col items-center justify-center select-none"
      style={{ backgroundColor: `rgba(0,0,0,${1 - dismissProgress * 0.6})` }}
    >
      <div className="absolute top-0 inset-x-0 z-10 px-3 pt-3 pb-6 flex items-center justify-between text-white bg-gradient-to-b from-black/60 to-transparent">
        <div className="text-xs sm:text-sm min-w-0 max-w-[60%]">
          <div className="font-medium truncate">{current.file_name}</div>
          <div className="text-white/60">
            {formatFileSize(current.file_size)} · {index + 1}/{images.length}
            {!originalLoaded && !originalFailed && ' · 正在加载原图...'}
            {originalFailed && ' · 原图无法预览'}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => onSave(current)}
            className="px-3 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-xs font-medium flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-4 h-4" />
            保存原图
          </button>
          <button
            onClick={() => onChange(null)}
            className="p-2 rounded-xl bg-white/15 hover:bg-white/25 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      <div
        className="relative w-full h-full flex items-center justify-center overflow-hidden"
        style={{ touchAction: 'none' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
      >
        <div
          className="relative flex items-center justify-center"
          style={{
            transform: `translate(${t.x + dragOffset.x}px, ${t.y + dragOffset.y}px) scale(${t.scale * (1 - dismissProgress * 0.25)})`,
            transition: pointers.current.size > 0 ? 'none' : 'transform 0.2s ease-out',
            willChange: 'transform',
          }}
        >
          {showThumb && (
            <img
              src={getThumbUrl(current.id)}
              alt=""
              draggable={false}
              onError={() => setThumbFailed(true)}
              className="w-screen h-[100dvh] object-contain"
            />
          )}
          {!originalFailed && (
            <img
              key={current.id}
              src={getFileUrl(current.id)}
              alt={current.file_name || ''}
              draggable={false}
              decoding="async"
              onLoad={() => setOriginalLoaded(true)}
              onError={() => setOriginalFailed(true)}
              className={`w-screen h-[100dvh] object-contain ${
                originalLoaded ? '' : 'absolute inset-0 opacity-0'
              }`}
            />
          )}
          {originalFailed && thumbFailed && (
            <div className="text-white/70 text-sm px-6 text-center">
              该图片格式（如 HEIC）无法在此预览，点右上角「保存原图」后用相册查看
            </div>
          )}
        </div>
      </div>

      {index > 0 && (
        <button
          onClick={goPrev}
          className="hidden sm:block absolute left-4 top-1/2 -translate-y-1/2 p-2.5 rounded-full bg-white/15 hover:bg-white/25 text-white cursor-pointer"
        >
          <ChevronLeft className="w-6 h-6" />
        </button>
      )}
      {index < images.length - 1 && (
        <button
          onClick={goNext}
          className="hidden sm:block absolute right-4 top-1/2 -translate-y-1/2 p-2.5 rounded-full bg-white/15 hover:bg-white/25 text-white cursor-pointer"
        >
          <ChevronRight className="w-6 h-6" />
        </button>
      )}
    </div>
  );
};
