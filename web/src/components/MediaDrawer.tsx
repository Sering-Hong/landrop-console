import React, { useEffect, useMemo, useState } from 'react';
import { Download, FileText, Film, Image as ImageIcon, X } from 'lucide-react';
import { api, getFileUrl, getThumbUrl } from '../api';
import type { Message } from '../types';
import { formatFileSize, formatShortTime } from '../utils';

interface Props {
  open: boolean;
  conversationId: string | null;
  conversationName: string;
  messages: Message[];
  onClose: () => void;
  onPreviewImage: (msg: Message, gallery: Message[]) => void;
  onSave: (msg: Message) => void;
  onSaveAll: (msgs: Message[]) => void;
}

const DrawerThumb: React.FC<{ msg: Message }> = ({ msg }) => {
  const [stage, setStage] = useState<'thumb' | 'original' | 'failed'>('thumb');
  if (stage === 'failed') {
    return (
      <div className="w-full h-full flex items-center justify-center text-slate-400">
        <ImageIcon className="w-6 h-6" />
      </div>
    );
  }
  return (
    <img
      src={stage === 'thumb' ? getThumbUrl(msg.id) : getFileUrl(msg.id)}
      alt={msg.file_name || ''}
      loading="lazy"
      decoding="async"
      onError={() => setStage((s) => (s === 'thumb' ? 'original' : 'failed'))}
      className="w-full h-full object-cover group-hover:scale-105 transition"
    />
  );
};

export const MediaDrawer: React.FC<Props> = ({
  open,
  conversationId,
  conversationName,
  messages,
  onClose,
  onPreviewImage,
  onSave,
  onSaveAll,
}) => {
  const [tab, setTab] = useState<'image' | 'file' | 'video'>('image');
  const [allFiles, setAllFiles] = useState<Message[] | null>(null);

  // 打开时从服务器拉取本对话全部文件（聊天区只加载了最近 40 条）
  useEffect(() => {
    if (!open || !conversationId) return;
    let cancelled = false;
    setAllFiles(null);
    api
      .getMessages(conversationId, { type: 'files', limit: 500 })
      .then((res) => {
        if (!cancelled) setAllFiles(res.messages.slice().reverse());
      })
      .catch(() => {
        if (!cancelled) setAllFiles(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, conversationId, messages.length]);

  const source = allFiles || messages.slice().reverse();

  const images = useMemo(() => source.filter((m) => m.type === 'image'), [source]);
  const videos = useMemo(() => source.filter((m) => m.type === 'video'), [source]);
  const files = useMemo(
    () => source.filter((m) => m.type === 'file' || m.type === 'audio'),
    [source]
  );

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/35" onClick={onClose}>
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
          <div className="flex items-center gap-1">
            {tab !== 'file' && (tab === 'image' ? images : videos).length > 0 && (
              <button
                onClick={() => onSaveAll(tab === 'image' ? images : videos)}
                className="px-2.5 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-medium flex items-center gap-1 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                全部保存
              </button>
            )}
            <button
              onClick={onClose}
              className="p-1.5 rounded-xl hover:bg-slate-100 text-slate-500 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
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
                    onClick={() => onPreviewImage(m, images)}
                  >
                    <DrawerThumb msg={m} />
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
                    <button
                      onClick={() => onSave(m)}
                      className="p-1.5 rounded-lg bg-slate-100 hover:bg-emerald-50 text-slate-600 hover:text-emerald-600 shrink-0 cursor-pointer"
                    >
                      <Download className="w-4 h-4" />
                    </button>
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
                      poster={getThumbUrl(m.id)}
                      controls
                      playsInline
                      preload="none"
                      className="w-full max-h-44 bg-black"
                    />
                    <div className="p-2 flex items-center justify-between gap-2 text-xs">
                      <span className="truncate text-slate-700">{m.file_name}</span>
                      <button
                        onClick={() => onSave(m)}
                        className="text-emerald-600 hover:underline shrink-0 cursor-pointer"
                      >
                        保存
                      </button>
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
