import React, { useMemo, useState } from 'react';
import { Download, FileText, Film, Image as ImageIcon, X } from 'lucide-react';
import { getFileUrl } from '../api';
import type { Message } from '../types';
import { formatFileSize, formatShortTime } from '../utils';

interface Props {
  open: boolean;
  conversationName: string;
  messages: Message[];
  onClose: () => void;
  onPreviewImage: (msg: Message) => void;
}

export const MediaDrawer: React.FC<Props> = ({
  open,
  conversationName,
  messages,
  onClose,
  onPreviewImage,
}) => {
  const [tab, setTab] = useState<'image' | 'file' | 'video'>('image');

  const images = useMemo(() => messages.filter((m) => m.type === 'image'), [messages]);
  const videos = useMemo(() => messages.filter((m) => m.type === 'video'), [messages]);
  const files = useMemo(
    () => messages.filter((m) => m.type === 'file' || m.type === 'audio'),
    [messages]
  );

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/25 backdrop-blur-[1px]" onClick={onClose}>
      <div
        className="w-full max-w-sm h-full bg-white shadow-2xl border-l border-slate-200 flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="font-bold text-slate-900 text-sm">对话文件库</h3>
            <p className="text-[11px] text-slate-400 truncate max-w-[240px]">
              {conversationName}
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-xl hover:bg-slate-100 text-slate-500 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 标签页 */}
        <div className="px-3 py-2 border-b border-slate-100 grid grid-cols-3 gap-1.5">
          <button
            onClick={() => setTab('image')}
            className={`py-1.5 rounded-xl text-xs font-medium flex items-center justify-center gap-1 cursor-pointer transition ${
              tab === 'image'
                ? 'bg-emerald-50 text-emerald-700'
                : 'text-slate-500 hover:bg-slate-50'
            }`}
          >
            <ImageIcon className="w-3.5 h-3.5" />
            照片 ({images.length})
          </button>
          <button
            onClick={() => setTab('file')}
            className={`py-1.5 rounded-xl text-xs font-medium flex items-center justify-center gap-1 cursor-pointer transition ${
              tab === 'file'
                ? 'bg-emerald-50 text-emerald-700'
                : 'text-slate-500 hover:bg-slate-50'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            文件 ({files.length})
          </button>
          <button
            onClick={() => setTab('video')}
            className={`py-1.5 rounded-xl text-xs font-medium flex items-center justify-center gap-1 cursor-pointer transition ${
              tab === 'video'
                ? 'bg-emerald-50 text-emerald-700'
                : 'text-slate-500 hover:bg-slate-50'
            }`}
          >
            <Film className="w-3.5 h-3.5" />
            视频 ({videos.length})
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3">
          {tab === 'image' &&
            (images.length === 0 ? (
              <div className="text-center py-14 text-xs text-slate-400">暂无图片</div>
            ) : (
              <div className="grid grid-cols-3 gap-2">
                {images.map((m) => (
                  <div
                    key={m.id}
                    className="relative aspect-square rounded-xl overflow-hidden bg-slate-100 group cursor-pointer border border-slate-200/60"
                    onClick={() => onPreviewImage(m)}
                  >
                    <img
                      src={getFileUrl(m.id)}
                      alt={m.file_name || ''}
                      loading="lazy"
                      className="w-full h-full object-cover group-hover:scale-105 transition"
                    />
                  </div>
                ))}
              </div>
            ))}

          {tab === 'file' &&
            (files.length === 0 ? (
              <div className="text-center py-14 text-xs text-slate-400">暂无文档或文件</div>
            ) : (
              <div className="space-y-2">
                {files.map((m) => (
                  <div
                    key={m.id}
                    className="p-2.5 rounded-xl border border-slate-200/80 hover:border-emerald-300 flex items-center justify-between gap-2 transition"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-slate-800 truncate">
                        {m.file_name}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {formatFileSize(m.file_size)} · {formatShortTime(m.created_at)}
                      </div>
                    </div>
                    <a
                      href={getFileUrl(m.id, true)}
                      download={m.file_name || undefined}
                      className="p-1.5 rounded-lg bg-slate-100 hover:bg-emerald-50 text-slate-600 hover:text-emerald-600 shrink-0"
                    >
                      <Download className="w-4 h-4" />
                    </a>
                  </div>
                ))}
              </div>
            ))}

          {tab === 'video' &&
            (videos.length === 0 ? (
              <div className="text-center py-14 text-xs text-slate-400">暂无视频</div>
            ) : (
              <div className="space-y-3">
                {videos.map((m) => (
                  <div
                    key={m.id}
                    className="rounded-xl border border-slate-200 overflow-hidden"
                  >
                    <video
                      src={getFileUrl(m.id)}
                      controls
                      preload="metadata"
                      className="w-full max-h-44 bg-black"
                    />
                    <div className="p-2 flex items-center justify-between gap-2 text-xs">
                      <span className="truncate text-slate-700">{m.file_name}</span>
                      <a
                        href={getFileUrl(m.id, true)}
                        download={m.file_name || undefined}
                        className="text-emerald-600 hover:underline shrink-0"
                      >
                        下载
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            ))}
        </div>
      </div>
    </div>
  );
};
