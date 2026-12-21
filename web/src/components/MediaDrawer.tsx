import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckSquare,
  Download,
  ExternalLink,
  FileText,
  Film,
  FolderDown,
  Image as ImageIcon,
  Loader2,
  Play,
  RotateCcw,
  Square,
  X,
} from 'lucide-react';
import { api, getFileUrl, getThumbUrl } from '../api';
import { useDownloadManager } from '../downloadManager';
import type { DownloadTask, Message } from '../types';
import { formatDuration, formatFileSize, formatShortTime, formatSpeed } from '../utils';

type MediaTab = 'image' | 'file' | 'video';

interface Props {
  open: boolean;
  conversationId?: string;
  conversationName?: string;
  messages: Message[];
  onClose: () => void;
  onPreviewImage: (msg: Message, galleryImages?: Message[]) => void;
  onOpenSettings?: () => void;
  onToast?: (msg: string) => void;
}

const MAX_CACHE_KEYS = 24;

function matchesTab(m: Message, tab: MediaTab): boolean {
  if (tab === 'image') return m.type === 'image';
  if (tab === 'video') return m.type === 'video';
  return m.type === 'file' || m.type === 'audio';
}

function mergeMessagesDesc(primary: Message[], fallback: Message[]): Message[] {
  const byId = new Map<string, Message>();
  for (let i = 0; i < primary.length; i++) {
    byId.set(primary[i].id, primary[i]);
  }
  for (let i = 0; i < fallback.length; i++) {
    if (!byId.has(fallback[i].id)) {
      byId.set(fallback[i].id, fallback[i]);
    }
  }
  return Array.from(byId.values()).sort((a, b) => b.created_at - a.created_at);
}

interface ContentProps extends Omit<Props, 'open'> {
  cacheRef: React.MutableRefObject<Map<string, Message[]>>;
  cacheEpoch: number;
}

const MediaDrawerContent: React.FC<ContentProps> = ({
  conversationId,
  conversationName = '',
  messages,
  onClose,
  onPreviewImage,
  onOpenSettings,
  onToast,
  cacheRef,
  cacheEpoch,
}) => {
  const [tab, setTab] = useState<MediaTab>('image');
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [playingVideoId, setPlayingVideoId] = useState<string | null>(null);
  const [loadingTab, setLoadingTab] = useState<MediaTab | null>(null);
  const [cacheVersion, setCacheVersion] = useState(0);
  const [thumbFailedIds, setThumbFailedIds] = useState<Set<string>>(() => new Set());

  const {
    tasks,
    saveDir,
    downloadMessage,
    downloadBatch,
    cancelDownload,
    retryDownload,
    openDownloaded,
  } = useDownloadManager();

  // 切换对话或标签时重置视频播放状态
  useEffect(() => {
    setPlayingVideoId(null);
  }, [conversationId, tab]);

  // 切换对话时清空多选
  useEffect(() => {
    setSelectMode(false);
    setSelectedIds(new Set());
  }, [conversationId]);

  // 按当前对话与标签拉取全量媒体（支持缓存 + 离线/加载前自动回退到 messages prop）
  useEffect(() => {
    if (!conversationId) return;
    let cancelled = false;
    const cacheKey = `${conversationId}:${tab}`;

    const fetchTabMedia = async () => {
      setLoadingTab(tab);
      try {
        const res = await api.getMessages(conversationId, { type: tab, limit: 200 });
        let fetched = res.messages || [];

        // 文件标签页同时补充 audio 类型，与聊天记录分类保持一致
        if (tab === 'file') {
          try {
            const audioRes = await api.getMessages(conversationId, { type: 'audio', limit: 100 });
            if (audioRes.messages?.length) {
              fetched = mergeMessagesDesc(fetched, audioRes.messages);
            }
          } catch {
            // 忽略音频补充失败
          }
        }

        if (cancelled) return;

        const cache = cacheRef.current;
        if (cache.size >= MAX_CACHE_KEYS && !cache.has(cacheKey)) {
          const oldestKey = cache.keys().next().value;
          if (oldestKey) cache.delete(oldestKey);
        }
        cache.set(cacheKey, fetched);
        setCacheVersion((v) => v + 1);
      } catch {
        // 离线或请求失败时静默回退到传入的 messages prop
      } finally {
        if (!cancelled) {
          setLoadingTab((prev) => (prev === tab ? null : prev));
        }
      }
    };

    void fetchTabMedia();

    return () => {
      cancelled = true;
    };
  }, [conversationId, tab, cacheRef, cacheEpoch]);

  // 合并缓存与当前 props 中的最新消息
  const { images, files, videos } = useMemo(() => {
    const propForConv = conversationId
      ? messages.filter((m) => m.conversation_id === conversationId)
      : messages;

    const getMerged = (t: MediaTab): Message[] => {
      const propFiltered = propForConv.filter((m) => matchesTab(m, t));
      const cached = conversationId ? cacheRef.current.get(`${conversationId}:${t}`) : undefined;
      if (cached && cached.length > 0) {
        return mergeMessagesDesc(cached, propFiltered);
      }
      return mergeMessagesDesc(propFiltered, []);
    };

    return {
      images: getMerged('image'),
      files: getMerged('file'),
      videos: getMerged('video'),
    };
    // cacheVersion & cacheEpoch ensure memo recomputes when cacheRef updates/invalidates
  }, [conversationId, messages, cacheRef, cacheVersion, cacheEpoch]);

  const currentItems = tab === 'image' ? images : tab === 'file' ? files : videos;

  const selectedInCurrentTab = useMemo(() => {
    if (!selectMode || selectedIds.size === 0) return 0;
    let count = 0;
    for (let i = 0; i < currentItems.length; i++) {
      if (selectedIds.has(currentItems[i].id)) count++;
    }
    return count;
  }, [selectMode, selectedIds, currentItems]);

  const allCurrentSelected =
    currentItems.length > 0 && selectedInCurrentTab === currentItems.length;

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleToggleSelectAll = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allCurrentSelected) {
        for (const item of currentItems) next.delete(item.id);
      } else {
        for (const item of currentItems) next.add(item.id);
      }
      return next;
    });
  };

  const handleToggleSelectMode = () => {
    setSelectMode((prev) => {
      if (prev) setSelectedIds(new Set());
      return !prev;
    });
  };

  const handleBatchSave = () => {
    if (selectedIds.size === 0) return;
    const byId = new Map<string, Message>();
    for (const m of images) byId.set(m.id, m);
    for (const m of files) byId.set(m.id, m);
    for (const m of videos) byId.set(m.id, m);

    const targets: Message[] = [];
    selectedIds.forEach((id) => {
      const msg = byId.get(id);
      if (msg) targets.push(msg);
    });

    if (targets.length === 0) return;
    downloadBatch(targets, conversationName || undefined);
    onToast?.(`已加入下载队列 (${targets.length} 项)`);
    setSelectMode(false);
    setSelectedIds(new Set());
  };

  const handleSingleDownload = (m: Message) => {
    void downloadMessage(m, conversationName || undefined);
  };

  const handleOpenDownloaded = async (m: Message) => {
    const ok = await openDownloaded(m.id);
    if (!ok) {
      onToast?.('无法直接打开文件，请前往保存目录查看');
    }
  };

  const renderTaskControl = (m: Message, task: DownloadTask | undefined) => {
    if (!task) {
      return (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            handleSingleDownload(m);
          }}
          className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-emerald-50 text-slate-600 hover:text-emerald-600 text-xs font-medium inline-flex items-center gap-1 shrink-0 transition-colors cursor-pointer"
          title="保存到本地"
        >
          <Download className="w-3.5 h-3.5" />
          <span>下载</span>
        </button>
      );
    }

    if (task.status === 'queued' || task.status === 'downloading') {
      return (
        <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
          <span className="text-[11px] font-medium text-emerald-600 tabular-nums">
            {task.status === 'queued' ? '等待' : `${task.percent}%`}
          </span>
          <button
            type="button"
            onClick={() => void cancelDownload(m.id)}
            className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-rose-50 text-slate-600 hover:text-rose-600 text-[11px] font-medium transition-colors cursor-pointer"
          >
            取消
          </button>
        </div>
      );
    }

    if (task.status === 'completed') {
      return (
        <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            onClick={() => void handleOpenDownloaded(m)}
            className="px-2.5 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-medium inline-flex items-center gap-1 transition-colors cursor-pointer"
            title={task.displayPath || '打开文件'}
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>打开</span>
          </button>
        </div>
      );
    }

    // failed or cancelled
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void retryDownload(m.id);
        }}
        className="px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 text-xs font-medium inline-flex items-center gap-1 shrink-0 transition-colors cursor-pointer"
        title={task.error || '重新下载'}
      >
        <RotateCcw className="w-3.5 h-3.5" />
        <span>重试</span>
      </button>
    );
  };

  const renderProgressRow = (task: DownloadTask | undefined) => {
    if (!task) return null;
    if (task.status === 'queued' || task.status === 'downloading') {
      return (
        <div className="mt-2 space-y-1">
          <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
            <div
              className="h-full rounded-full bg-emerald-500 transition-[width] duration-150"
              style={{ width: `${Math.max(task.status === 'queued' ? 4 : 2, task.percent)}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-[10px] text-slate-400 tabular-nums">
            <span>
              {task.status === 'queued'
                ? '排队等待中...'
                : `${formatFileSize(task.loadedBytes)} / ${formatFileSize(task.totalBytes)}`}
            </span>
            <span>
              {task.status === 'downloading' && task.speedBytesPerSec > 0
                ? formatSpeed(task.speedBytesPerSec)
                : `${task.percent}%`}
            </span>
          </div>
        </div>
      );
    }
    if (task.status === 'failed') {
      return (
        <div className="mt-1.5 text-[10px] text-rose-500 truncate">
          {task.error || '下载失败，请点击重试'}
        </div>
      );
    }
    if (task.status === 'completed' && task.displayPath) {
      return (
        <div className="mt-1 text-[10px] text-emerald-600 truncate flex items-center gap-1">
          <Check className="w-3 h-3 shrink-0" />
          <span className="truncate">已保存 · {task.displayPath}</span>
        </div>
      );
    }
    return null;
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/35" onClick={onClose}>
      <div
        className="w-full max-w-sm h-full bg-white shadow-2xl border-l border-slate-200 flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部（适配顶部安全区） */}
        <div className="border-b border-slate-200 safe-top">
          <div className="px-4 pt-3.5 pb-2.5 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h3 className="font-bold text-slate-900 text-sm">对话文件库</h3>
                {loadingTab && (
                  <Loader2 className="w-3.5 h-3.5 text-emerald-500 animate-spin shrink-0" />
                )}
              </div>
              {conversationName && (
                <p className="text-[11px] text-slate-400 truncate max-w-[220px]">
                  {conversationName}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="min-w-[36px] min-h-[36px] flex items-center justify-center p-1.5 rounded-xl hover:bg-slate-100 text-slate-500 transition-colors cursor-pointer"
              title="关闭"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* 保存路径与批量选择操作条 */}
          <div className="px-3 pb-2.5 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => onOpenSettings?.()}
              disabled={!onOpenSettings}
              title={`保存至: ${saveDir.displayPath}`}
              className={`min-w-0 flex-1 px-2.5 py-1.5 rounded-lg bg-slate-100 text-slate-600 text-[11px] flex items-center gap-1.5 transition-colors ${
                onOpenSettings ? 'hover:bg-slate-200/70 cursor-pointer' : 'cursor-default'
              }`}
            >
              <FolderDown className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span className="truncate">保存至: {saveDir.displayPath}</span>
            </button>

            <button
              type="button"
              onClick={handleToggleSelectMode}
              className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium inline-flex items-center gap-1 shrink-0 transition-colors cursor-pointer ${
                selectMode
                  ? 'bg-emerald-500 text-white'
                  : 'bg-slate-100 hover:bg-slate-200/70 text-slate-700'
              }`}
            >
              <CheckSquare className="w-3.5 h-3.5" />
              <span>{selectMode ? '取消选择' : '批量选择'}</span>
            </button>
          </div>
        </div>

        {/* 标签页 */}
        <div className="px-3 py-2 border-b border-slate-100 grid grid-cols-3 gap-1.5">
          <button
            type="button"
            onClick={() => setTab('image')}
            className={`py-1.5 rounded-xl text-xs font-medium flex items-center justify-center gap-1 cursor-pointer transition-colors ${
              tab === 'image'
                ? 'bg-emerald-50 text-emerald-700'
                : 'text-slate-500 hover:bg-slate-50'
            }`}
          >
            <ImageIcon className="w-3.5 h-3.5" />
            照片 ({images.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('file')}
            className={`py-1.5 rounded-xl text-xs font-medium flex items-center justify-center gap-1 cursor-pointer transition-colors ${
              tab === 'file'
                ? 'bg-emerald-50 text-emerald-700'
                : 'text-slate-500 hover:bg-slate-50'
            }`}
          >
            <FileText className="w-3.5 h-3.5" />
            文件 ({files.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('video')}
            className={`py-1.5 rounded-xl text-xs font-medium flex items-center justify-center gap-1 cursor-pointer transition-colors ${
              tab === 'video'
                ? 'bg-emerald-50 text-emerald-700'
                : 'text-slate-500 hover:bg-slate-50'
            }`}
          >
            <Film className="w-3.5 h-3.5" />
            视频 ({videos.length})
          </button>
        </div>

        {/* 列表内容区 */}
        <div className={`flex-1 overflow-y-auto p-3 ${selectMode ? '' : 'safe-bottom'}`}>
          {tab === 'image' &&
            (images.length === 0 ? (
              <div className="text-center py-14 text-xs text-slate-400">
                {loadingTab === 'image' ? '正在加载图片...' : '暂无图片'}
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-2">
                {images.map((m) => {
                  const task = tasks[m.id];
                  const selected = selectedIds.has(m.id);
                  const isDownloading =
                    task?.status === 'queued' || task?.status === 'downloading';
                  const imgSrc = thumbFailedIds.has(m.id)
                    ? getFileUrl(m.id)
                    : getThumbUrl(m.id);

                  return (
                    <div
                      key={m.id}
                      className={`relative aspect-square rounded-xl overflow-hidden bg-slate-100 group cursor-pointer border transition-colors ${
                        selectMode && selected
                          ? 'border-emerald-500 ring-2 ring-emerald-500/40'
                          : 'border-slate-200/60'
                      }`}
                      onClick={() => {
                        if (selectMode) {
                          toggleSelect(m.id);
                        } else {
                          onPreviewImage(m, images);
                        }
                      }}
                    >
                      <img
                        src={imgSrc}
                        alt={m.file_name || ''}
                        loading="lazy"
                        decoding="async"
                        onError={() => {
                          if (!thumbFailedIds.has(m.id)) {
                            setThumbFailedIds((prev) => {
                              const next = new Set(prev);
                              next.add(m.id);
                              return next;
                            });
                          }
                        }}
                        className="w-full h-full object-cover"
                      />

                      {/* 多选模式勾选角标 */}
                      {selectMode ? (
                        <div
                          className={`absolute top-1.5 right-1.5 w-6 h-6 rounded-full flex items-center justify-center border-2 shadow-xs transition-colors ${
                            selected
                              ? 'bg-emerald-500 border-white text-white'
                              : 'bg-black/35 border-white/85 text-transparent'
                          }`}
                        >
                          <Check className="w-3.5 h-3.5 stroke-[3]" />
                        </div>
                      ) : (
                        /* 普通模式：快捷下载/进度/已保存角标 */
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!task) {
                              handleSingleDownload(m);
                            } else if (isDownloading) {
                              void cancelDownload(m.id);
                            } else if (task.status === 'completed') {
                              void handleOpenDownloaded(m);
                            } else {
                              void retryDownload(m.id);
                            }
                          }}
                          title={
                            !task
                              ? '保存图片'
                              : isDownloading
                                ? `下载中 ${task.percent}%（点击取消）`
                                : task.status === 'completed'
                                  ? '已保存（点击打开）'
                                  : task.status === 'cancelled'
                                    ? '已取消（点击重试）'
                                    : '下载失败（点击重试）'
                          }
                          className={`absolute bottom-1.5 right-1.5 min-w-[26px] h-[26px] px-1.5 rounded-full flex items-center justify-center text-[10px] font-semibold shadow-sm cursor-pointer transition-colors ${
                            task?.status === 'completed'
                              ? 'bg-emerald-500 text-white'
                              : task?.status === 'failed'
                                ? 'bg-rose-500 text-white'
                                : isDownloading
                                  ? 'bg-slate-900/85 text-white tabular-nums'
                                  : 'bg-black/55 hover:bg-black/75 text-white'
                          }`}
                        >
                          {!task ? (
                            <Download className="w-3.5 h-3.5" />
                          ) : isDownloading ? (
                            <span>{task.status === 'queued' ? '...' : `${task.percent}%`}</span>
                          ) : task.status === 'completed' ? (
                            <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                          ) : (
                            <RotateCcw className="w-3 h-3" />
                          )}
                        </button>
                      )}

                      {/* 图片下载底部细进度条 */}
                      {isDownloading && (
                        <div className="absolute inset-x-0 bottom-0 h-1 bg-black/30">
                          <div
                            className="h-full bg-emerald-400 transition-[width] duration-150"
                            style={{ width: `${Math.max(4, task.percent)}%` }}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}

          {tab === 'file' &&
            (files.length === 0 ? (
              <div className="text-center py-14 text-xs text-slate-400">
                {loadingTab === 'file' ? '正在加载文件...' : '暂无文档或文件'}
              </div>
            ) : (
              <div className="space-y-2">
                {files.map((m) => {
                  const task = tasks[m.id];
                  const selected = selectedIds.has(m.id);
                  return (
                    <div
                      key={m.id}
                      onClick={() => selectMode && toggleSelect(m.id)}
                      className={`p-2.5 rounded-xl border transition-colors ${
                        selectMode
                          ? selected
                            ? 'border-emerald-500 bg-emerald-50/40 cursor-pointer'
                            : 'border-slate-200/80 hover:border-emerald-300 cursor-pointer'
                          : 'border-slate-200/80 hover:border-emerald-300'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        {selectMode && (
                          <div
                            className={`w-5 h-5 rounded-md flex items-center justify-center border shrink-0 transition-colors ${
                              selected
                                ? 'bg-emerald-500 border-emerald-500 text-white'
                                : 'border-slate-300 bg-white'
                            }`}
                          >
                            {selected && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium text-slate-800 truncate">
                            {m.file_name || '未命名文件'}
                          </div>
                          <div className="text-[11px] text-slate-400 mt-0.5">
                            {formatFileSize(m.file_size)} · {formatShortTime(m.created_at)}
                          </div>
                        </div>
                        {!selectMode && renderTaskControl(m, task)}
                      </div>
                      {!selectMode && renderProgressRow(task)}
                    </div>
                  );
                })}
              </div>
            ))}

          {tab === 'video' &&
            (videos.length === 0 ? (
              <div className="text-center py-14 text-xs text-slate-400">
                {loadingTab === 'video' ? '正在加载视频...' : '暂无视频'}
              </div>
            ) : (
              <div className="space-y-3">
                {videos.map((m) => {
                  const task = tasks[m.id];
                  const selected = selectedIds.has(m.id);
                  const isPlaying = !selectMode && playingVideoId === m.id;
                  const hasThumb = Boolean(m.thumb_path) && !thumbFailedIds.has(m.id);

                  return (
                    <div
                      key={m.id}
                      onClick={() => selectMode && toggleSelect(m.id)}
                      className={`rounded-xl border overflow-hidden transition-colors ${
                        selectMode
                          ? selected
                            ? 'border-emerald-500 ring-2 ring-emerald-500/30 cursor-pointer'
                            : 'border-slate-200 cursor-pointer'
                          : 'border-slate-200'
                      }`}
                    >
                      <div className="relative w-full aspect-video bg-black overflow-hidden">
                        {isPlaying ? (
                          <video
                            src={getFileUrl(m.id)}
                            controls
                            autoPlay
                            playsInline
                            className="w-full h-full object-contain bg-black"
                          />
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (selectMode) {
                                toggleSelect(m.id);
                              } else {
                                setPlayingVideoId(m.id);
                              }
                            }}
                            className="relative w-full h-full block text-left cursor-pointer group"
                          >
                            {hasThumb ? (
                              <img
                                src={getThumbUrl(m.id)}
                                alt={m.file_name || '视频缩略图'}
                                loading="lazy"
                                decoding="async"
                                onError={() => {
                                  setThumbFailedIds((prev) => {
                                    const next = new Set(prev);
                                    next.add(m.id);
                                    return next;
                                  });
                                }}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <div className="w-full h-full bg-gradient-to-br from-slate-800 via-slate-900 to-emerald-950 flex items-center justify-center">
                                <Film className="w-8 h-8 text-white/25" />
                              </div>
                            )}

                            {/* 居中播放按钮 */}
                            <div className="absolute inset-0 flex items-center justify-center bg-black/20 group-hover:bg-black/30 transition-colors">
                              <div className="w-11 h-11 rounded-full bg-black/60 border border-white/30 flex items-center justify-center text-white shadow-md">
                                <Play className="w-5 h-5 fill-white ml-0.5" />
                              </div>
                            </div>

                            {/* 时长角标 */}
                            {m.media_duration && m.media_duration > 0 ? (
                              <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded-md bg-black/70 text-white text-[10px] font-medium tabular-nums">
                                {formatDuration(m.media_duration)}
                              </span>
                            ) : null}

                            {/* 多选模式勾选角标 */}
                            {selectMode && (
                              <div
                                className={`absolute top-2 right-2 w-6 h-6 rounded-full flex items-center justify-center border-2 shadow-xs transition-colors ${
                                  selected
                                    ? 'bg-emerald-500 border-white text-white'
                                    : 'bg-black/40 border-white/85 text-transparent'
                                }`}
                              >
                                <Check className="w-3.5 h-3.5 stroke-[3]" />
                              </div>
                            )}
                          </button>
                        )}
                      </div>

                      <div className="p-2.5 bg-white">
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-medium text-slate-800 truncate">
                              {m.file_name || '未命名视频'}
                            </div>
                            <div className="text-[11px] text-slate-400 mt-0.5">
                              {formatFileSize(m.file_size)} · {formatShortTime(m.created_at)}
                            </div>
                          </div>
                          {!selectMode && renderTaskControl(m, task)}
                        </div>
                        {!selectMode && renderProgressRow(task)}
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}
        </div>

        {/* 多选批量保存底部栏 */}
        {selectMode && (
          <div className="border-t border-slate-200 bg-white safe-bottom">
            <div className="px-3 py-2.5 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={handleToggleSelectAll}
                disabled={currentItems.length === 0}
                className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200/70 disabled:opacity-50 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                {allCurrentSelected ? (
                  <CheckSquare className="w-4 h-4 text-emerald-600" />
                ) : (
                  <Square className="w-4 h-4 text-slate-400" />
                )}
                <span>{allCurrentSelected ? '取消全选' : '全选'}</span>
              </button>

              <button
                type="button"
                onClick={handleBatchSave}
                disabled={selectedIds.size === 0}
                className="flex-1 py-2 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-600 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-xs transition-colors cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>批量保存 ({selectedIds.size})</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export const MediaDrawer: React.FC<Props> = ({ open, ...rest }) => {
  const cacheRef = useRef<Map<string, Message[]>>(new Map());
  const prevConvIdRef = useRef<string | undefined>(rest.conversationId);
  const prevMsgLenRef = useRef<number>(rest.messages.length);
  const [cacheEpoch, setCacheEpoch] = useState(0);

  useEffect(() => {
    const convChanged = prevConvIdRef.current !== rest.conversationId;
    const countShrank = !convChanged && rest.messages.length < prevMsgLenRef.current;

    if (convChanged) {
      const clearPrefix = (id?: string) => {
        if (!id) return;
        const prefix = `${id}:`;
        for (const key of Array.from(cacheRef.current.keys())) {
          if (key.startsWith(prefix)) cacheRef.current.delete(key);
        }
      };
      clearPrefix(prevConvIdRef.current);
      clearPrefix(rest.conversationId);
      setCacheEpoch((v) => v + 1);
    } else if (countShrank && rest.conversationId) {
      const prefix = `${rest.conversationId}:`;
      for (const key of Array.from(cacheRef.current.keys())) {
        if (key.startsWith(prefix)) cacheRef.current.delete(key);
      }
      setCacheEpoch((v) => v + 1);
    }

    prevConvIdRef.current = rest.conversationId;
    prevMsgLenRef.current = rest.messages.length;
  }, [rest.conversationId, rest.messages.length]);

  if (!open) return null;
  return <MediaDrawerContent {...rest} cacheRef={cacheRef} cacheEpoch={cacheEpoch} />;
};
