import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUpDown,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileArchive,
  FileCode,
  FileSpreadsheet,
  FileText,
  Film,
  FolderOpen,
  Forward,
  Image as ImageIcon,
  Laptop,
  LayoutGrid,
  Loader2,
  MoreVertical,
  Music,
  Paperclip,
  Pencil,
  Play,
  RotateCw,
  Send,
  Settings,
  Smartphone,
  Tablet,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { getFileUrl, getThumbUrl } from '../api';
import { useDownloadManager } from '../downloadManager';
import type {
  Conversation,
  DeviceInfo,
  DownloadTask,
  Message,
  UploadTask,
} from '../types';
import {
  computeAspectRatio,
  copyToClipboard,
  formatDuration,
  formatFileSize,
  formatShortTime,
  formatSpeed,
  isMobile,
} from '../utils';

export interface LegacyUploadingState {
  percent: number;
  speed: number;
  count: number;
}

export interface ChatAreaProps {
  conversation: Conversation | null;
  messages: Message[];
  loadingMessages?: boolean;
  hasMore?: boolean;
  hasMoreMessages?: boolean;
  loadingMore?: boolean;
  currentDevice?: DeviceInfo;
  canOpenFolder?: boolean;
  uploading?: boolean | LegacyUploadingState | null;
  uploadTask?: UploadTask | null;
  wsConnected?: boolean;
  suppressSafeTop?: boolean;
  onBackMobile: () => void;
  onLoadMore: () => void | Promise<void>;
  onSendText: (text: string) => Promise<void>;
  onUploadFiles: (files: File[], caption: string) => Promise<void>;
  onCancelUpload?: () => void;
  onDeleteMessage: (msg: Message) => void;
  onForwardMessage: (msg: Message) => void;
  onPreviewImage?: (msg: Message) => void;
  onOpenLightbox?: (msg: Message) => void;
  onOpenMediaDrawer: () => void;
  onEditConversation: () => void;
  onOpenFolder?: () => void;
  onClearConversation?: () => void;
  onClearMessages?: () => void;
  onNotify?: (text: string) => void;
  onToast?: (text: string) => void;
  onOpenTransfers?: () => void;
  onOpenSettings?: () => void;
  onReconnect?: () => void;
}

function getFileIcon(fileName: string | null) {
  const ext = (fileName || '').split('.').pop()?.toLowerCase() || '';
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) {
    return <FileArchive className="w-6 h-6 text-amber-500" />;
  }
  if (['xls', 'xlsx', 'csv'].includes(ext)) {
    return <FileSpreadsheet className="w-6 h-6 text-emerald-600" />;
  }
  if (['js', 'ts', 'tsx', 'py', 'json', 'html', 'css', 'md', 'sh', 'go', 'rs'].includes(ext)) {
    return <FileCode className="w-6 h-6 text-indigo-500" />;
  }
  if (['mp4', 'mov', 'mkv', 'webm'].includes(ext)) {
    return <Film className="w-6 h-6 text-purple-500" />;
  }
  if (['mp3', 'wav', 'flac', 'm4a'].includes(ext)) {
    return <Music className="w-6 h-6 text-pink-500" />;
  }
  return <FileText className="w-6 h-6 text-blue-500" />;
}

function DeviceBadgeIcon({ type }: { type?: string }) {
  if (type === 'phone') return <Smartphone className="w-3 h-3" />;
  if (type === 'tablet') return <Tablet className="w-3 h-3" />;
  return <Laptop className="w-3 h-3" />;
}

function renderTextWithLinks(text: string) {
  const parts = text.split(/(https?:\/\/[^\s]+)/g);
  return parts.map((part, idx) => {
    if (/^https?:\/\//i.test(part)) {
      return (
        <a
          key={idx}
          href={part}
          target="_blank"
          rel="noopener noreferrer"
          className="underline decoration-emerald-500/60 hover:decoration-emerald-600 text-emerald-700 break-all"
        >
          {part}
        </a>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

interface MediaDownloadActionProps {
  msg: Message;
  task?: DownloadTask;
  onDownload: (msg: Message) => void;
  onCancelDownload: (taskId: string) => void;
  onRetryDownload: (taskId: string) => void;
  onOpenDownloaded: (taskId: string) => void;
}

const MediaDownloadButton: React.FC<MediaDownloadActionProps> = ({
  msg,
  task,
  onDownload,
  onCancelDownload,
  onRetryDownload,
  onOpenDownloaded,
}) => {
  if (!task) {
    return (
      <button
        type="button"
        onClick={() => onDownload(msg)}
        className="min-h-[36px] px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 active:bg-emerald-200/70 text-emerald-700 text-xs font-medium inline-flex items-center gap-1.5 shrink-0 transition cursor-pointer"
        title="保存文件"
      >
        <Download className="w-3.5 h-3.5" />
        <span>保存</span>
      </button>
    );
  }

  if (task.status === 'queued' || task.status === 'downloading') {
    return (
      <button
        type="button"
        onClick={() => onCancelDownload(task.id)}
        className="min-w-[36px] min-h-[36px] px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-rose-50 active:bg-rose-100 text-slate-500 hover:text-rose-600 text-xs font-medium inline-flex items-center justify-center gap-1 shrink-0 transition cursor-pointer"
        title="取消下载"
        aria-label="取消下载"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    );
  }

  if (task.status === 'completed') {
    return (
      <button
        type="button"
        onClick={() => onOpenDownloaded(task.id)}
        className="min-h-[36px] px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 active:scale-[0.98] text-white text-xs font-medium inline-flex items-center gap-1.5 shrink-0 transition cursor-pointer"
        title={task.displayPath ? `已保存至 ${task.displayPath}` : '打开文件'}
      >
        <ExternalLink className="w-3.5 h-3.5" />
        <span>打开</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onRetryDownload(task.id)}
      className="min-h-[36px] px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 active:bg-amber-200/70 text-amber-700 text-xs font-medium inline-flex items-center gap-1.5 shrink-0 transition cursor-pointer"
      title="重试下载"
    >
      <RotateCw className="w-3.5 h-3.5" />
      <span>重试</span>
    </button>
  );
};

const MediaDownloadMeta: React.FC<{ task?: DownloadTask }> = ({ task }) => {
  if (!task) return null;

  if (task.status === 'queued' || task.status === 'downloading') {
    const scale = Math.max(
      task.status === 'queued' ? 0.06 : 0.02,
      Math.min(1, (task.percent || 0) / 100)
    );
    return (
      <div className="mt-2 space-y-1">
        <div className="flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
          <span className="font-medium text-emerald-700">
            {task.status === 'queued' ? '等待队列...' : `下载中 ${task.percent}%`}
          </span>
          <span>
            {task.speedBytesPerSec > 0
              ? formatSpeed(task.speedBytesPerSec)
              : task.totalBytes > 0
                ? `${formatFileSize(task.loadedBytes)} / ${formatFileSize(task.totalBytes)}`
                : ''}
          </span>
        </div>
        <div className="h-1.5 w-full bg-slate-200/80 rounded-full overflow-hidden">
          <div
            className="h-full w-full bg-emerald-500 rounded-full origin-left transition-transform duration-150 will-change-transform"
            style={{ transform: `scaleX(${scale})` }}
          />
        </div>
      </div>
    );
  }

  if (task.status === 'completed') {
    return (
      <div
        className="mt-1.5 flex items-center gap-1 text-[11px] text-emerald-600 min-w-0"
        title={task.displayPath || '已保存'}
      >
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        <span className="truncate">
          {task.displayPath ? `已保存 · ${task.displayPath}` : '已保存'}
        </span>
      </div>
    );
  }

  if (task.status === 'failed' || task.status === 'cancelled') {
    return (
      <div
        className={`mt-1.5 text-[11px] truncate ${
          task.status === 'cancelled' ? 'text-slate-400' : 'text-rose-500'
        }`}
        title={task.error}
      >
        {task.status === 'cancelled' ? '已取消下载' : task.error || '下载失败，请重试'}
      </div>
    );
  }

  return null;
};

interface MessageItemProps {
  msg: Message;
  isMine: boolean;
  showTimeDivider: boolean;
  showSenderHeader: boolean;
  copied: boolean;
  downloadTask?: DownloadTask;
  onCopyText: (msg: Message) => void;
  onForward: (msg: Message) => void;
  onDelete: (msg: Message) => void;
  onPreviewImage: (msg: Message) => void;
  onDownload: (msg: Message) => void;
  onCancelDownload: (taskId: string) => void;
  onRetryDownload: (taskId: string) => void;
  onOpenDownloaded: (taskId: string) => void;
}

const MessageItem = React.memo<MessageItemProps>(
  ({
    msg,
    isMine,
    showTimeDivider,
    showSenderHeader,
    copied,
    downloadTask,
    onCopyText,
    onForward,
    onDelete,
    onPreviewImage,
    onDownload,
    onCancelDownload,
    onRetryDownload,
    onOpenDownloaded,
  }) => {
    const [playingVideo, setPlayingVideo] = useState(false);
    const [thumbFallback, setThumbFallback] = useState(false);
    const [videoThumbError, setVideoThumbError] = useState(false);

    // Compute in-memory URLs cleanly once per render (zero localStorage reads)
    const thumbUrl =
      msg.type === 'image' || (msg.type === 'video' && msg.thumb_path)
        ? getThumbUrl(msg.id)
        : '';
    const fileUrl =
      msg.type === 'video' || msg.type === 'audio' || (msg.type === 'image' && thumbFallback)
        ? getFileUrl(msg.id)
        : '';

    const imageAspectRatio =
      msg.type === 'image'
        ? computeAspectRatio(msg.media_width, msg.media_height, 4 / 3)
        : 4 / 3;
    const videoAspectRatio =
      msg.type === 'video'
        ? computeAspectRatio(msg.media_width, msg.media_height, 16 / 9)
        : 16 / 9;

    return (
      <div className={`msg-item-cv ${showTimeDivider || showSenderHeader ? 'mt-4 first:mt-0' : 'mt-1.5'}`}>
        {showTimeDivider && (
          <div className="flex justify-center mb-3">
            <span className="text-[11px] text-slate-400 bg-slate-200/60 px-2.5 py-0.5 rounded-full">
              {formatShortTime(msg.created_at)}
            </span>
          </div>
        )}

        <div className={`group flex flex-col ${isMine ? 'items-end' : 'items-start'}`}>
          {showSenderHeader && (
            <div
              className={`flex items-center gap-1.5 text-[11px] text-slate-400 mb-1 px-1 ${
                isMine ? 'flex-row-reverse' : ''
              }`}
            >
              <DeviceBadgeIcon type={msg.sender_type} />
              <span>{msg.sender_name}</span>
            </div>
          )}

          <div
            className={`flex flex-col gap-1 max-w-[92%] sm:max-w-[78%] ${
              isMine ? 'items-end' : 'items-start'
            }`}
          >
            <div
              className={`max-w-full rounded-2xl shadow-xs overflow-hidden ${
                msg.type === 'text'
                  ? isMine
                    ? 'bg-[#d9f7e6] text-slate-900 rounded-tr-sm border border-emerald-200/80 px-3.5 py-2.5'
                    : 'bg-white text-slate-800 rounded-tl-sm border border-slate-200/80 px-3.5 py-2.5'
                  : 'bg-white border border-slate-200/80'
              }`}
            >
              {msg.type === 'text' && (
                <div className="text-sm leading-relaxed whitespace-pre-wrap break-words">
                  {renderTextWithLinks(msg.content)}
                </div>
              )}

              {msg.type === 'image' && (
                <div className="w-[min(78vw,320px)]">
                  <div
                    className="w-full max-h-72 bg-slate-100 overflow-hidden relative"
                    style={{ aspectRatio: String(imageAspectRatio) }}
                  >
                    <img
                      src={thumbFallback ? fileUrl : thumbUrl}
                      alt={msg.file_name || '图片'}
                      loading="lazy"
                      decoding="async"
                      onError={() => {
                        if (!thumbFallback) setThumbFallback(true);
                      }}
                      onClick={() => onPreviewImage(msg)}
                      className="w-full h-full object-cover cursor-zoom-in block"
                    />
                  </div>
                  <div className="px-3 py-2 bg-white">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-slate-700 truncate">
                          {msg.file_name}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          原图 · {formatFileSize(msg.file_size)}
                        </div>
                      </div>
                      <MediaDownloadButton
                        msg={msg}
                        task={downloadTask}
                        onDownload={onDownload}
                        onCancelDownload={onCancelDownload}
                        onRetryDownload={onRetryDownload}
                        onOpenDownloaded={onOpenDownloaded}
                      />
                    </div>
                    <MediaDownloadMeta task={downloadTask} />
                  </div>
                  {msg.content && (
                    <div className="px-3 pb-2.5 text-xs text-slate-600 border-t border-slate-100 pt-2 whitespace-pre-wrap break-words">
                      {msg.content}
                    </div>
                  )}
                </div>
              )}

              {msg.type === 'video' && (
                <div className="w-[min(80vw,360px)]">
                  <div
                    className="w-full max-h-72 bg-slate-900 overflow-hidden relative"
                    style={{ aspectRatio: String(videoAspectRatio) }}
                  >
                    {playingVideo ? (
                      <video
                        src={fileUrl}
                        controls
                        autoPlay
                        playsInline
                        preload="metadata"
                        className="w-full h-full bg-black object-contain block"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => setPlayingVideo(true)}
                        aria-label="播放视频"
                        className="w-full h-full relative block text-left cursor-pointer group/play"
                      >
                        {msg.thumb_path && !videoThumbError ? (
                          <img
                            src={thumbUrl}
                            alt={msg.file_name || '视频'}
                            loading="lazy"
                            decoding="async"
                            onError={() => setVideoThumbError(true)}
                            className="w-full h-full object-cover block"
                          />
                        ) : (
                          <div className="w-full h-full bg-gradient-to-br from-slate-800 to-slate-900 flex items-center justify-center">
                            <Film className="w-10 h-10 text-slate-600" />
                          </div>
                        )}
                        <div className="absolute inset-0 bg-black/20 group-hover/play:bg-black/30 transition flex items-center justify-center">
                          <span className="w-13 h-13 rounded-full bg-black/60 border border-white/30 text-white flex items-center justify-center shadow-lg group-active/play:scale-95 transition">
                            <Play className="w-6 h-6 fill-current ml-0.5" />
                          </span>
                        </div>
                        {typeof msg.media_duration === 'number' && msg.media_duration > 0 && (
                          <span className="absolute right-2 bottom-2 px-2 py-0.5 rounded-md bg-black/70 text-white text-[11px] font-medium tabular-nums">
                            {formatDuration(msg.media_duration)}
                          </span>
                        )}
                      </button>
                    )}
                  </div>
                  <div className="px-3 py-2 bg-white">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-slate-700 truncate">
                          {msg.file_name}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          视频 · {formatFileSize(msg.file_size)}
                          {typeof msg.media_duration === 'number' && msg.media_duration > 0
                            ? ` · ${formatDuration(msg.media_duration)}`
                            : ''}
                        </div>
                      </div>
                      <MediaDownloadButton
                        msg={msg}
                        task={downloadTask}
                        onDownload={onDownload}
                        onCancelDownload={onCancelDownload}
                        onRetryDownload={onRetryDownload}
                        onOpenDownloaded={onOpenDownloaded}
                      />
                    </div>
                    <MediaDownloadMeta task={downloadTask} />
                  </div>
                  {msg.content && (
                    <div className="px-3 pb-2.5 text-xs text-slate-600 border-t border-slate-100 pt-2 whitespace-pre-wrap break-words">
                      {msg.content}
                    </div>
                  )}
                </div>
              )}

              {msg.type === 'audio' && (
                <div className="p-3 w-[min(78vw,310px)]">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-slate-700 truncate">
                        {msg.file_name}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        音频 · {formatFileSize(msg.file_size)}
                      </div>
                    </div>
                    <MediaDownloadButton
                      msg={msg}
                      task={downloadTask}
                      onDownload={onDownload}
                      onCancelDownload={onCancelDownload}
                      onRetryDownload={onRetryDownload}
                      onOpenDownloaded={onOpenDownloaded}
                    />
                  </div>
                  <audio src={fileUrl} controls preload="none" className="w-full h-9" />
                  <MediaDownloadMeta task={downloadTask} />
                </div>
              )}

              {msg.type === 'file' && (
                <div className="p-3 w-[min(78vw,310px)]">
                  <div className="flex items-center gap-2.5">
                    <div className="w-10 h-10 rounded-xl bg-slate-50 border border-slate-200/70 flex items-center justify-center shrink-0">
                      {getFileIcon(msg.file_name)}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-xs sm:text-sm font-medium text-slate-800 truncate">
                        {msg.file_name}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {formatFileSize(msg.file_size)}
                      </div>
                    </div>
                    <MediaDownloadButton
                      msg={msg}
                      task={downloadTask}
                      onDownload={onDownload}
                      onCancelDownload={onCancelDownload}
                      onRetryDownload={onRetryDownload}
                      onOpenDownloaded={onOpenDownloaded}
                    />
                  </div>
                  <MediaDownloadMeta task={downloadTask} />
                  {msg.content && (
                    <div className="mt-2 pt-2 border-t border-slate-100 text-xs text-slate-600 whitespace-pre-wrap break-words">
                      {msg.content}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center gap-1.5 text-[11px] text-slate-400 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 px-0.5">
              {msg.type === 'text' && (
                <button
                  type="button"
                  onClick={() => onCopyText(msg)}
                  className="min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white/80 hover:bg-white active:bg-slate-100 border border-slate-200/70 text-slate-600 hover:text-emerald-600 cursor-pointer"
                >
                  {copied ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>{copied ? '已复制' : '复制'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => onForward(msg)}
                className="min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white/80 hover:bg-white active:bg-slate-100 border border-slate-200/70 text-slate-600 hover:text-blue-600 cursor-pointer"
              >
                <Forward className="w-3.5 h-3.5" />
                <span>转发</span>
              </button>
              <button
                type="button"
                onClick={() => onDelete(msg)}
                className="ml-1.5 min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white/80 hover:bg-rose-50 active:bg-rose-100 border border-slate-200/70 text-slate-400 hover:text-rose-600 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>删除</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }
);

MessageItem.displayName = 'MessageItem';

interface NormalizedUploadState {
  status: 'preparing' | 'uploading';
  fileCount: number;
  currentFileName?: string;
  percent: number;
  speedBytesPerSec: number;
}

export const ChatArea: React.FC<ChatAreaProps> = ({
  conversation,
  messages,
  loadingMessages = false,
  hasMore,
  hasMoreMessages,
  loadingMore = false,
  currentDevice,
  canOpenFolder = false,
  uploading,
  uploadTask,
  suppressSafeTop = false,
  onBackMobile,
  onLoadMore,
  onSendText,
  onUploadFiles,
  onCancelUpload,
  onDeleteMessage,
  onForwardMessage,
  onPreviewImage,
  onOpenLightbox,
  onOpenMediaDrawer,
  onEditConversation,
  onOpenFolder,
  onClearConversation,
  onClearMessages,
  onNotify,
  onToast,
  onOpenTransfers,
  onOpenSettings,
}) => {
  const {
    tasks: downloadTasks,
    activeCount: activeDownloadCount,
    totalProgress: downloadTotalProgress,
    downloadMessage,
    cancelDownload,
    retryDownload,
    openDownloaded,
  } = useDownloadManager();

  const [input, setInput] = useState('');
  const [stagedFiles, setStagedFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [unseenCount, setUnseenCount] = useState(0);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const listRef = useRef<HTMLDivElement>(null);
  const listEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mobileMenuRef = useRef<HTMLDivElement>(null);
  const dragCounter = useRef(0);
  const composingRef = useRef(false);

  // Scroll & anchor refs
  const isNearBottomRef = useRef(true);
  const justSentRef = useRef(false);
  const pendingConvScrollRef = useRef(false);
  const prevConvIdRef = useRef<string | null>(null);
  const prevLastMsgIdRef = useRef<string | null>(null);
  const prevLastMsgTimeRef = useRef<number>(0);
  const prevMsgCountRef = useRef<number>(0);
  const scrollAnchorRef = useRef<{
    scrollHeight: number;
    scrollTop: number;
    firstMsgId: string | null;
  } | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const textareaRafRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  // Cached object URLs per File instance (avoids revoking/recreating on every add/remove)
  const previewUrlMapRef = useRef<Map<File, string>>(new Map());
  const [previewUrlMap, setPreviewUrlMap] = useState<Map<File, string>>(() => new Map());

  const inputRef = useRef(input);
  inputRef.current = input;

  // Stable refs for callbacks passed into React.memo(MessageItem)
  const convNameRef = useRef<string | undefined>(conversation?.name);
  convNameRef.current = conversation?.name;

  const notifyRef = useRef(onToast || onNotify);
  notifyRef.current = onToast || onNotify;

  const notify = useCallback((text: string) => {
    notifyRef.current?.(text);
  }, []);

  const forwardRef = useRef(onForwardMessage);
  forwardRef.current = onForwardMessage;
  const handleForwardMessage = useCallback((msg: Message) => {
    forwardRef.current(msg);
  }, []);

  const deleteRef = useRef(onDeleteMessage);
  deleteRef.current = onDeleteMessage;
  const handleDeleteMessage = useCallback((msg: Message) => {
    deleteRef.current(msg);
  }, []);

  const previewRef = useRef(onOpenLightbox || onPreviewImage);
  previewRef.current = onOpenLightbox || onPreviewImage;
  const handlePreviewImage = useCallback((msg: Message) => {
    previewRef.current?.(msg);
  }, []);

  const handleCopyText = useCallback(
    async (msg: Message) => {
      const ok = await copyToClipboard(msg.content || msg.file_name || '');
      if (ok) {
        setCopiedId(msg.id);
        notify('已复制到剪贴板');
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null;
          setCopiedId((cur) => (cur === msg.id ? null : cur));
        }, 1500);
      }
    },
    [notify]
  );

  const handleDownloadMessage = useCallback(
    (msg: Message) => {
      void downloadMessage(msg, convNameRef.current);
    },
    [downloadMessage]
  );

  const handleCancelDownload = useCallback(
    (taskId: string) => {
      void cancelDownload(taskId);
    },
    [cancelDownload]
  );

  const handleRetryDownload = useCallback(
    (taskId: string) => {
      void retryDownload(taskId);
    },
    [retryDownload]
  );

  const handleOpenDownloaded = useCallback(
    async (taskId: string) => {
      const ok = await openDownloaded(taskId);
      if (!ok) {
        notify('无法直接打开文件，请前往保存目录查看');
      }
    },
    [openDownloaded, notify]
  );

  const effectiveHasMore = hasMore ?? hasMoreMessages ?? false;
  const handleClear = onClearMessages || onClearConversation;

  // Normalize upload state across uploadTask (new) and uploading (legacy)
  const activeUpload: NormalizedUploadState | null = useMemo(() => {
    if (uploadTask && (uploadTask.status === 'preparing' || uploadTask.status === 'uploading')) {
      return {
        status: uploadTask.status,
        fileCount: uploadTask.fileCount,
        currentFileName: uploadTask.currentFileName,
        percent: uploadTask.percent,
        speedBytesPerSec: uploadTask.speedBytesPerSec,
      };
    }
    if (uploading && typeof uploading === 'object') {
      return {
        status: 'uploading',
        fileCount: uploading.count,
        percent: uploading.percent,
        speedBytesPerSec: uploading.speed,
      };
    }
    return null;
  }, [uploadTask, uploading]);

  const isUploadInProgress = Boolean(activeUpload || uploading === true);

  // Aggregate active download speed for unified transfer bar
  const activeDownloadSpeed = useMemo(() => {
    if (activeDownloadCount === 0) return 0;
    let speed = 0;
    for (const task of Object.values(downloadTasks)) {
      if (task.status === 'downloading' && task.speedBytesPerSec > 0) {
        speed += task.speedBytesPerSec;
      }
    }
    return speed;
  }, [activeDownloadCount, downloadTasks]);

  // Cleanup timers and object URLs on unmount
  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
      }
      if (textareaRafRef.current !== null) {
        window.cancelAnimationFrame(textareaRafRef.current);
      }
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      for (const url of previewUrlMapRef.current.values()) {
        URL.revokeObjectURL(url);
      }
      previewUrlMapRef.current.clear();
    };
  }, []);

  // Close mobile overflow menu on outside click
  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      if (mobileMenuRef.current && !mobileMenuRef.current.contains(e.target as Node)) {
        setMobileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('touchstart', onPointerDown, { passive: true });
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('touchstart', onPointerDown);
    };
  }, [mobileMenuOpen]);

  // Clear unconsumed scroll anchor if loadMore finishes with no prepended items
  useEffect(() => {
    if (!loadingMore && scrollAnchorRef.current) {
      const currentFirst = messages[0]?.id ?? null;
      if (currentFirst === scrollAnchorRef.current.firstMsgId) {
        scrollAnchorRef.current = null;
      }
    }
  }, [loadingMore, messages]);

  // Scroll anchor preservation + smart auto-scroll
  useLayoutEffect(() => {
    const el = listRef.current;
    const convId = conversation?.id || null;
    const firstMsg = messages.length > 0 ? messages[0] : null;
    const lastMsg = messages.length > 0 ? messages[messages.length - 1] : null;
    const lastId = lastMsg ? lastMsg.id : null;

    // 1. Conversation switched
    if (convId !== prevConvIdRef.current) {
      prevConvIdRef.current = convId;
      scrollAnchorRef.current = null;
      pendingConvScrollRef.current = true;
      isNearBottomRef.current = true;
      setShowScrollBottom(false);
      setUnseenCount(0);
      setMobileMenuOpen(false);

      if (el && lastMsg && lastMsg.conversation_id === convId) {
        el.scrollTop = el.scrollHeight;
        pendingConvScrollRef.current = false;
      }
      prevLastMsgIdRef.current = lastId;
      prevLastMsgTimeRef.current = lastMsg?.created_at || 0;
      prevMsgCountRef.current = messages.length;
      return;
    }

    // 2. Older messages prepended via "加载更早的消息": restore exact visual anchor
    if (scrollAnchorRef.current && firstMsg && firstMsg.id !== scrollAnchorRef.current.firstMsgId) {
      if (el) {
        const delta = el.scrollHeight - scrollAnchorRef.current.scrollHeight;
        if (delta > 0) {
          el.scrollTop = scrollAnchorRef.current.scrollTop + delta;
        }
      }
      scrollAnchorRef.current = null;
      prevMsgCountRef.current = messages.length;
      return;
    }

    // 3. Initial messages arrived after switching conversation
    if (pendingConvScrollRef.current && lastMsg && (!convId || lastMsg.conversation_id === convId)) {
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
      pendingConvScrollRef.current = false;
      isNearBottomRef.current = true;
      prevLastMsgIdRef.current = lastId;
      prevLastMsgTimeRef.current = lastMsg.created_at;
      prevMsgCountRef.current = messages.length;
      return;
    }

    // 4. New message appended at bottom (ignore deletions where count shrank)
    const isAppendedNew =
      Boolean(lastId) &&
      lastId !== prevLastMsgIdRef.current &&
      messages.length >= prevMsgCountRef.current &&
      (lastMsg?.created_at || 0) >= prevLastMsgTimeRef.current;

    if (isAppendedNew && lastMsg) {
      const isMineSent =
        justSentRef.current ||
        Boolean(currentDevice && lastMsg.sender_device_id === currentDevice.id);
      if (isNearBottomRef.current || isMineSent) {
        justSentRef.current = false;
        listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
        setUnseenCount(0);
      } else {
        setUnseenCount((c) => c + 1);
        setShowScrollBottom(true);
      }
    }

    prevLastMsgIdRef.current = lastId;
    prevLastMsgTimeRef.current = lastMsg?.created_at || 0;
    prevMsgCountRef.current = messages.length;
  }, [messages, conversation?.id, currentDevice]);

  // Keep latest message visible when Android soft keyboard opens while near bottom
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    let rafId: number | null = null;
    const handleViewportResize = () => {
      if (!isNearBottomRef.current) return;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        const el = listRef.current;
        if (el && isNearBottomRef.current) {
          el.scrollTop = el.scrollHeight;
        }
      });
    };
    vv.addEventListener('resize', handleViewportResize);
    return () => {
      vv.removeEventListener('resize', handleViewportResize);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, []);

  // Avoid sync reflow on every keystroke: resize textarea inside rAF
  useEffect(() => {
    if (textareaRafRef.current !== null) {
      window.cancelAnimationFrame(textareaRafRef.current);
    }
    textareaRafRef.current = window.requestAnimationFrame(() => {
      textareaRafRef.current = null;
      const el = textareaRef.current;
      if (!el) return;
      el.style.height = 'auto';
      el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
    });
    return () => {
      if (textareaRafRef.current !== null) {
        window.cancelAnimationFrame(textareaRafRef.current);
        textareaRafRef.current = null;
      }
    };
  }, [input]);

  // rAF-throttled scroll listener
  const handleListScroll = useCallback(() => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const el = listRef.current;
      if (!el) return;
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      const nearBottom = distanceFromBottom <= 140;
      isNearBottomRef.current = nearBottom;
      if (nearBottom) {
        setUnseenCount((c) => (c === 0 ? 0 : 0));
      }
      const shouldShow = distanceFromBottom > 240;
      setShowScrollBottom((prev) => (prev === shouldShow ? prev : shouldShow));
    });
  }, []);

  const handleScrollToBottom = useCallback(() => {
    isNearBottomRef.current = true;
    setUnseenCount(0);
    setShowScrollBottom(false);
    listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  const handleLoadMoreClick = useCallback(() => {
    const el = listRef.current;
    if (el) {
      scrollAnchorRef.current = {
        scrollHeight: el.scrollHeight,
        scrollTop: el.scrollTop,
        firstMsgId: messages[0]?.id ?? null,
      };
    }
    void onLoadMore();
  }, [onLoadMore, messages]);

  // Per-File cached preview URLs synced in useEffect (React 19 pure; revokes ONLY removed File objects)
  useEffect(() => {
    const map = previewUrlMapRef.current;
    const currentSet = new Set(stagedFiles);
    let changed = false;

    for (const [file, url] of map.entries()) {
      if (!currentSet.has(file)) {
        URL.revokeObjectURL(url);
        map.delete(file);
        changed = true;
      }
    }

    for (const file of stagedFiles) {
      if (file.type.startsWith('image/') && !map.has(file)) {
        map.set(file, URL.createObjectURL(file));
        changed = true;
      }
    }

    if (changed) {
      setPreviewUrlMap(new Map(map));
    }
  }, [stagedFiles]);

  const stagedPreviews = useMemo(
    () =>
      stagedFiles.map((file) => ({
        file,
        url: previewUrlMap.get(file) ?? null,
      })),
    [stagedFiles, previewUrlMap]
  );

  const stagedTotalBytes = useMemo(
    () => stagedFiles.reduce((sum, f) => sum + (f.size || 0), 0),
    [stagedFiles]
  );

  const stagePickedFiles = useCallback(
    (files: File[]) => {
      if (files.length === 0) return;
      if (isUploadInProgress) {
        notify('当前有文件正在上传，请等待完成或取消后再操作');
        return;
      }
      setStagedFiles((prev) => [...prev, ...files]);
    },
    [isUploadInProgress, notify]
  );

  // Zero data loss: keep input & stagedFiles intact if send/upload fails
  const handleSend = useCallback(async () => {
    if (!conversation || sending) return;
    const rawInput = input;
    const text = rawInput.trim();
    const filesToSend = stagedFiles;
    if (!text && filesToSend.length === 0) return;

    if (filesToSend.length > 0 && isUploadInProgress) {
      notify('正在上传其他文件，请等待完成或取消后再发送');
      return;
    }

    setSending(true);
    justSentRef.current = true;
    try {
      if (filesToSend.length > 0) {
        await onUploadFiles(filesToSend, text);
        const sentSet = new Set(filesToSend);
        setStagedFiles((prev) => prev.filter((f) => !sentSet.has(f)));
        if (inputRef.current === rawInput) {
          setInput('');
        }
      } else if (text) {
        await onSendText(text);
        if (inputRef.current === rawInput) {
          setInput('');
        }
        if (!isMobile()) {
          textareaRef.current?.focus();
        }
      }
    } catch (err: unknown) {
      justSentRef.current = false;
      const e = err as { message?: string; aborted?: boolean; uploadedFiles?: File[] } | null;
      // 已发送成功的移出待发列表，再点发送时只补发剩下的
      if (e?.uploadedFiles?.length) {
        const sent = new Set(e.uploadedFiles);
        setStagedFiles((prev) => prev.filter((f) => !sent.has(f)));
      }
      const isAbort = Boolean(e?.aborted || (e?.message && /取消|abort/i.test(e.message)));
      if (!isAbort) {
        notify(e?.message || '发送失败，内容已保留可重试');
      }
    } finally {
      setSending(false);
    }
  }, [conversation, sending, input, stagedFiles, isUploadInProgress, onUploadFiles, onSendText, notify]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) {
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  // Ctrl+V paste screenshots or files
  const handlePaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const pastedFiles: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) {
          const namedFile =
            f.name === 'image.png' || !f.name
              ? new File(
                  [f],
                  `截图-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}.png`,
                  { type: f.type || 'image/png' }
                )
              : f;
          pastedFiles.push(namedFile);
        }
      }
    }
    if (pastedFiles.length > 0) {
      e.preventDefault();
      setStagedFiles((prev) => [...prev, ...pastedFiles]);
    }
  };

  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounter.current += 1;
    if (e.dataTransfer.types.includes('Files')) {
      setDragging(true);
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounter.current -= 1;
    if (dragCounter.current <= 0) {
      dragCounter.current = 0;
      setDragging(false);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    dragCounter.current = 0;
    setDragging(false);
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length === 0 || !conversation) return;

    if (isUploadInProgress || sending || stagedFiles.length > 0) {
      setStagedFiles((prev) => [...prev, ...files]);
      notify(`已将 ${files.length} 个文件加入待发送列表`);
      return;
    }

    setSending(true);
    justSentRef.current = true;
    try {
      await onUploadFiles(files, '');
    } catch (err: unknown) {
      justSentRef.current = false;
      const eObj = err as { message?: string; aborted?: boolean; uploadedFiles?: File[] } | null;
      const isAbort = Boolean(eObj?.aborted || (eObj?.message && /取消|abort/i.test(eObj.message)));
      const sent = new Set(eObj?.uploadedFiles || []);
      setStagedFiles((prev) => [...prev, ...files.filter((f) => !sent.has(f))]);
      if (!isAbort) {
        notify(eObj?.message || '拖拽上传失败，文件已暂存可重试');
      }
    } finally {
      setSending(false);
    }
  };

  if (!conversation) {
    return (
      <div className="h-full flex flex-col items-center justify-center bg-slate-50/70 text-slate-400 p-6">
        <div className="text-4xl mb-3">⚡</div>
        <div className="text-sm font-medium text-slate-600">请选择或新建一个传输对话</div>
        <p className="text-xs text-slate-400 mt-1 text-center">
          支持手机与电脑同 Wi-Fi 无损传照片、大文件与文字
        </p>
      </div>
    );
  }

  const totalActiveTransfers = (isUploadInProgress ? 1 : 0) + activeDownloadCount;

  return (
    <div
      className="relative h-full flex flex-col bg-[#f4f5f7]"
      onDragEnter={handleDragEnter}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* 全区域拖拽上传遮罩 */}
      {dragging && (
        <div className="absolute inset-3 z-40 rounded-3xl bg-emerald-500/10 backdrop-blur-xs border-2 border-dashed border-emerald-500 flex flex-col items-center justify-center pointer-events-none">
          <div className="w-16 h-16 rounded-2xl bg-emerald-500 text-white flex items-center justify-center shadow-lg mb-3">
            <UploadCloud className="w-8 h-8" />
          </div>
          <div className="text-base font-bold text-emerald-900">
            松开鼠标，立即发送到「{conversation.name}」
          </div>
          <div className="text-xs text-emerald-700 mt-1">
            支持多图原图、视频及任意格式大文件，局域网满速直传
          </div>
        </div>
      )}

      {/* 顶部对话标题栏 */}
      <header
        className={`${suppressSafeTop ? '' : 'safe-top '}px-3 sm:px-5 py-2.5 sm:py-3 bg-white border-b border-slate-200/80 flex items-center justify-between gap-2 sm:gap-3 shrink-0`}
      >
        <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onBackMobile}
            aria-label="返回对话列表"
            className="md:hidden min-w-[36px] min-h-[36px] flex items-center justify-center -ml-1 rounded-xl hover:bg-slate-100 active:bg-slate-200/70 text-slate-600 cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>

          <div className="w-9 h-9 rounded-xl bg-slate-100 flex items-center justify-center text-lg shrink-0">
            {conversation.icon || '💬'}
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-1.5 sm:gap-2">
              <h2 className="font-bold text-slate-900 text-sm sm:text-base truncate">
                {conversation.name}
              </h2>
              {conversation.category_name && (
                <span
                  className="text-[10px] px-1.5 py-0.5 rounded-md font-medium shrink-0"
                  style={{
                    backgroundColor: `${conversation.category_color || '#10b981'}18`,
                    color: conversation.category_color || '#059669',
                  }}
                >
                  {conversation.category_name}
                </span>
              )}
            </div>
            {conversation.description && (
              <p className="text-[11px] text-slate-400 truncate hidden sm:block">
                {conversation.description}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {onOpenTransfers && (
            <button
              type="button"
              onClick={onOpenTransfers}
              title="传输任务列表"
              className="relative min-w-[36px] min-h-[36px] flex items-center justify-center gap-1.5 px-2 sm:px-2.5 py-1.5 rounded-xl hover:bg-slate-100 active:bg-slate-200/70 text-slate-600 hover:text-slate-900 text-xs font-medium transition cursor-pointer"
            >
              <ArrowUpDown className="w-4 h-4" />
              <span className="hidden lg:inline">传输</span>
              {totalActiveTransfers > 0 && (
                <span className="min-w-[16px] h-4 px-1 rounded-full bg-emerald-500 text-white text-[10px] font-bold flex items-center justify-center">
                  {totalActiveTransfers}
                </span>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={onOpenMediaDrawer}
            title="查看本对话的所有照片和文件"
            className="min-w-[36px] min-h-[36px] flex items-center justify-center gap-1.5 px-2 sm:px-2.5 py-1.5 rounded-xl hover:bg-slate-100 active:bg-slate-200/70 text-slate-600 hover:text-slate-900 text-xs font-medium transition cursor-pointer"
          >
            <LayoutGrid className="w-4 h-4" />
            <span className="hidden sm:inline">文件库</span>
          </button>

          {canOpenFolder && onOpenFolder && (
            <button
              type="button"
              onClick={onOpenFolder}
              title="在电脑文件管理器中打开本对话的存储目录"
              className="hidden sm:flex min-h-[36px] items-center gap-1.5 px-2.5 py-1.5 rounded-xl hover:bg-slate-100 text-slate-600 hover:text-slate-900 text-xs font-medium transition cursor-pointer"
            >
              <FolderOpen className="w-4 h-4" />
              <span className="hidden lg:inline">本地目录</span>
            </button>
          )}

          {/* 桌面端直接显示编辑与清空 */}
          <div className="hidden sm:flex items-center gap-1">
            <button
              type="button"
              onClick={onEditConversation}
              title="编辑对话名称与分类"
              className="min-w-[36px] min-h-[36px] flex items-center justify-center p-2 rounded-xl hover:bg-slate-100 text-slate-500 hover:text-slate-800 transition cursor-pointer"
            >
              <Pencil className="w-4 h-4" />
            </button>

            {onOpenSettings && (
              <button
                type="button"
                onClick={onOpenSettings}
                title="保存与传输设置"
                className="min-w-[36px] min-h-[36px] flex items-center justify-center p-2 rounded-xl hover:bg-slate-100 text-slate-500 hover:text-slate-800 transition cursor-pointer"
              >
                <Settings className="w-4 h-4" />
              </button>
            )}

            {handleClear && (
              <button
                type="button"
                onClick={handleClear}
                title="清空本对话记录"
                className="ml-1 min-w-[36px] min-h-[36px] flex items-center justify-center p-2 rounded-xl hover:bg-rose-50 text-slate-400 hover:text-rose-600 transition cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>

          {/* 移动端将编辑、设置和破坏性操作“清空对话”收纳进 ⋯ 菜单防止误触 */}
          <div ref={mobileMenuRef} className="relative sm:hidden">
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label="更多操作"
              aria-expanded={mobileMenuOpen}
              className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-xl hover:bg-slate-100 active:bg-slate-200/70 text-slate-600 cursor-pointer"
            >
              <MoreVertical className="w-4 h-4" />
            </button>

            {mobileMenuOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-44 rounded-2xl bg-white border border-slate-200/90 shadow-lg py-1.5 z-30">
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onEditConversation();
                  }}
                  className="w-full px-3.5 py-2.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 active:bg-slate-100 flex items-center gap-2.5 cursor-pointer"
                >
                  <Pencil className="w-4 h-4 text-slate-500" />
                  <span>编辑对话</span>
                </button>
                {onOpenSettings && (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      onOpenSettings();
                    }}
                    className="w-full px-3.5 py-2.5 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 active:bg-slate-100 flex items-center gap-2.5 cursor-pointer"
                  >
                    <Settings className="w-4 h-4 text-slate-500" />
                    <span>下载与设置</span>
                  </button>
                )}
                {handleClear && (
                  <>
                    <div className="my-1 border-t border-slate-100" />
                    <button
                      type="button"
                      onClick={() => {
                        setMobileMenuOpen(false);
                        handleClear();
                      }}
                      className="w-full px-3.5 py-2.5 text-left text-xs font-medium text-rose-600 hover:bg-rose-50 active:bg-rose-100 flex items-center gap-2.5 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>清空对话记录</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* 消息滚动视口容器（回到底部按钮锚定于此，永不与传输栏/输入栏重叠） */}
      <div className="relative flex-1 min-h-0 flex flex-col">
        <div
          ref={listRef}
          onScroll={handleListScroll}
          className="flex-1 overflow-y-auto overflow-x-hidden px-3 sm:px-6 py-4"
        >
          {effectiveHasMore && messages.length > 0 && (
            <div className="flex justify-center pb-3">
              <button
                type="button"
                onClick={handleLoadMoreClick}
                disabled={loadingMore}
                className="min-h-[36px] px-4 py-1.5 rounded-full bg-white border border-slate-200 text-xs text-slate-600 hover:text-emerald-600 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
              >
                {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{loadingMore ? '正在加载...' : '加载更早的消息'}</span>
              </button>
            </div>
          )}

          {loadingMessages && messages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center py-16 text-slate-400 gap-2">
              <Loader2 className="w-6 h-6 animate-spin text-emerald-500" />
              <span className="text-xs">正在加载消息...</span>
            </div>
          ) : messages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center py-16 px-4">
              <div className="w-16 h-16 rounded-3xl bg-white shadow-xs border border-slate-200/70 flex items-center justify-center text-3xl mb-4">
                {conversation.icon || '⚡'}
              </div>
              <div className="text-sm font-semibold text-slate-700">
                「{conversation.name}」还是空的
              </div>
              <p className="text-xs text-slate-400 mt-1.5 max-w-xs leading-relaxed sm:hidden">
                点击下方相册或文件按钮快速传输，支持原图无损与大文件局域网直传
              </p>
              <p className="text-xs text-slate-400 mt-1.5 max-w-xs leading-relaxed hidden sm:block">
                直接发文字、按 Ctrl+V 粘贴截图、拖拽文件进来，或用手机选多张原图一键发送
              </p>
            </div>
          ) : (
            messages.map((msg, idx) => {
              const isMine = Boolean(
                currentDevice && msg.sender_device_id === currentDevice.id
              );
              const prev = messages[idx - 1];
              const showTimeDivider =
                !prev || msg.created_at - prev.created_at > 5 * 60 * 1000;
              const isSameSenderGrouped =
                Boolean(prev) &&
                !showTimeDivider &&
                msg.created_at - prev.created_at <= 3 * 60 * 1000 &&
                ((prev.sender_device_id &&
                  msg.sender_device_id &&
                  prev.sender_device_id === msg.sender_device_id) ||
                  (!prev.sender_device_id &&
                    !msg.sender_device_id &&
                    prev.sender_name === msg.sender_name));

              return (
                <MessageItem
                  key={msg.id}
                  msg={msg}
                  isMine={isMine}
                  showTimeDivider={showTimeDivider}
                  showSenderHeader={!isSameSenderGrouped}
                  copied={copiedId === msg.id}
                  downloadTask={downloadTasks[msg.id]}
                  onCopyText={handleCopyText}
                  onForward={handleForwardMessage}
                  onDelete={handleDeleteMessage}
                  onPreviewImage={handlePreviewImage}
                  onDownload={handleDownloadMessage}
                  onCancelDownload={handleCancelDownload}
                  onRetryDownload={handleRetryDownload}
                  onOpenDownloaded={handleOpenDownloaded}
                />
              );
            })
          )}
          <div ref={listEndRef} className="h-1" />
        </div>

        {/* 回到底部悬浮按钮（精准锚定在消息滚动视口右下角） */}
        {showScrollBottom && (
          <button
            type="button"
            onClick={handleScrollToBottom}
            className="absolute right-4 bottom-4 z-20 min-h-[36px] px-3.5 py-1.5 rounded-full bg-white/95 border border-slate-200 shadow-md text-xs font-medium text-slate-700 hover:text-emerald-600 active:scale-95 flex items-center gap-1.5 transition cursor-pointer"
          >
            <ArrowDown className="w-3.5 h-3.5" />
            <span>{unseenCount > 0 ? `${unseenCount} 条新消息` : '最新消息'}</span>
          </button>
        )}
      </div>

      {/* 统一传输状态栏（上传进度 + 取消 / 活跃下载汇总） */}
      {(activeUpload || activeDownloadCount > 0) && (
        <div className="bg-white border-t border-slate-200/80 divide-y divide-slate-100 shrink-0">
          {activeUpload && (
            <div className="px-3.5 sm:px-4 py-2 bg-emerald-50/70 flex items-center gap-2.5">
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-2 text-xs text-emerald-900 font-medium mb-1">
                  <span className="truncate">
                    {activeUpload.status === 'preparing'
                      ? `正在处理缩略图${activeUpload.fileCount > 1 ? ` (${activeUpload.fileCount} 个文件)` : ''}...`
                      : activeUpload.currentFileName
                        ? `上传中 · ${activeUpload.currentFileName}`
                        : `上传中 · ${activeUpload.fileCount} 个文件`}
                  </span>
                  <span className="shrink-0 tabular-nums text-[11px] text-emerald-700">
                    {activeUpload.status === 'preparing'
                      ? '准备中'
                      : `${activeUpload.percent}%${
                          activeUpload.speedBytesPerSec > 0
                            ? ` · ${formatSpeed(activeUpload.speedBytesPerSec)}`
                            : ''
                        }`}
                  </span>
                </div>
                <div className="h-1.5 w-full bg-emerald-200/80 rounded-full overflow-hidden">
                  <div
                    className={`h-full w-full bg-emerald-500 rounded-full origin-left will-change-transform ${
                      activeUpload.status === 'preparing'
                        ? 'animate-pulse'
                        : 'transition-transform duration-150'
                    }`}
                    style={{
                      transform: `scaleX(${
                        activeUpload.status === 'preparing'
                          ? 0.25
                          : Math.max(0.02, Math.min(1, activeUpload.percent / 100))
                      })`,
                    }}
                  />
                </div>
              </div>
              {onCancelUpload && (
                <button
                  type="button"
                  onClick={onCancelUpload}
                  aria-label="取消上传"
                  title="取消上传"
                  className="min-w-[34px] min-h-[34px] rounded-xl bg-white/80 hover:bg-rose-50 active:bg-rose-100 border border-emerald-200/80 text-slate-500 hover:text-rose-600 flex items-center justify-center shrink-0 transition cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          )}

          {activeDownloadCount > 0 && (
            <div
              role={onOpenTransfers ? 'button' : undefined}
              tabIndex={onOpenTransfers ? 0 : undefined}
              onClick={onOpenTransfers}
              onKeyDown={(e) => {
                if (onOpenTransfers && (e.key === 'Enter' || e.key === ' ')) {
                  e.preventDefault();
                  onOpenTransfers();
                }
              }}
              className={`px-3.5 sm:px-4 py-2 bg-slate-50/90 flex items-center gap-2.5 ${
                onOpenTransfers ? 'hover:bg-slate-100/90 active:bg-slate-100 cursor-pointer' : ''
              }`}
            >
              <Download className="w-4 h-4 text-emerald-600 shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-2 text-xs text-slate-700 font-medium mb-1">
                  <span className="truncate">
                    正在下载 {activeDownloadCount} 个文件 · {downloadTotalProgress}%
                    {activeDownloadSpeed > 0 ? ` · ${formatSpeed(activeDownloadSpeed)}` : ''}
                  </span>
                  {onOpenTransfers && (
                    <span className="text-[11px] text-emerald-600 inline-flex items-center shrink-0">
                      管理
                      <ChevronRight className="w-3.5 h-3.5" />
                    </span>
                  )}
                </div>
                <div className="h-1.5 w-full bg-slate-200/80 rounded-full overflow-hidden">
                  <div
                    className="h-full w-full bg-emerald-500 rounded-full origin-left transition-transform duration-150 will-change-transform"
                    style={{
                      transform: `scaleX(${Math.max(0.03, Math.min(1, downloadTotalProgress / 100))})`,
                    }}
                  />
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 待发送附件暂存预览条 */}
      {stagedPreviews.length > 0 && (
        <div className="px-3 sm:px-4 pt-2 pb-2.5 bg-white border-t border-slate-200/80 shrink-0">
          <div className="flex items-center justify-between text-[11px] text-slate-500 mb-1.5">
            <span>
              待发送 {stagedPreviews.length} 个文件 · 共 {formatFileSize(stagedTotalBytes)}
            </span>
            <button
              type="button"
              disabled={sending}
              onClick={() => setStagedFiles([])}
              className="text-slate-400 hover:text-rose-600 disabled:opacity-40 px-1.5 py-0.5 rounded-md cursor-pointer"
            >
              清空
            </button>
          </div>
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
            {stagedPreviews.map((item, idx) => (
              <div
                key={`${item.file.name}-${item.file.size}-${item.file.lastModified}-${idx}`}
                className="relative group flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl p-1.5 pr-9 shrink-0 max-w-[210px]"
              >
                {item.url ? (
                  <img
                    src={item.url}
                    alt={item.file.name}
                    className="w-10 h-10 rounded-lg object-cover shrink-0 bg-slate-200"
                  />
                ) : (
                  <div className="w-10 h-10 rounded-lg bg-white border border-slate-200 flex items-center justify-center shrink-0">
                    {getFileIcon(item.file.name)}
                  </div>
                )}
                <div className="min-w-0">
                  <div className="text-xs font-medium text-slate-700 truncate">
                    {item.file.name}
                  </div>
                  <div className="text-[10px] text-slate-400">
                    {formatFileSize(item.file.size)}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={sending}
                  aria-label="移除文件"
                  onClick={() =>
                    setStagedFiles((prev) => prev.filter((_, i) => i !== idx))
                  }
                  className="absolute right-1 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-slate-200/90 hover:bg-rose-500 hover:text-white text-slate-500 disabled:opacity-40 flex items-center justify-center transition cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 底部输入栏（仿微信传输助手） */}
      <div className="px-3 sm:px-4 pt-2 pb-2.5 safe-bottom bg-white border-t border-slate-200/80 shrink-0">
        {/* 隐藏的选图/选文件 input */}
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*,video/*"
          multiple
          disabled={isUploadInProgress || sending}
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files || []);
            if (files.length > 0) {
              stagePickedFiles(files);
            }
            e.target.value = '';
          }}
        />
        <input
          ref={fileInputRef}
          type="file"
          multiple
          disabled={isUploadInProgress || sending}
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files || []);
            if (files.length > 0) {
              stagePickedFiles(files);
            }
            e.target.value = '';
          }}
        />

        {/* 工具栏按钮 */}
        <div className="flex items-center justify-between mb-1.5">
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={isUploadInProgress || sending}
              onClick={() => {
                if (isUploadInProgress || sending) {
                  notify('当前正在上传，请等待完成或取消');
                  return;
                }
                imageInputRef.current?.click();
              }}
              className="min-h-[36px] flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl hover:bg-emerald-50 active:bg-emerald-100/70 disabled:opacity-45 disabled:cursor-not-allowed text-slate-600 hover:text-emerald-700 text-xs font-medium transition cursor-pointer"
              title="选择照片/视频（原图无损发送）"
            >
              <ImageIcon className="w-4 h-4 text-emerald-600" />
              <span>传照片</span>
            </button>
            <button
              type="button"
              disabled={isUploadInProgress || sending}
              onClick={() => {
                if (isUploadInProgress || sending) {
                  notify('当前正在上传，请等待完成或取消');
                  return;
                }
                fileInputRef.current?.click();
              }}
              className="min-h-[36px] flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl hover:bg-blue-50 active:bg-blue-100/70 disabled:opacity-45 disabled:cursor-not-allowed text-slate-600 hover:text-blue-700 text-xs font-medium transition cursor-pointer"
              title="选择任意文件批量发送"
            >
              <Paperclip className="w-4 h-4 text-blue-600" />
              <span>传文件</span>
            </button>
          </div>
          <span className="text-[11px] text-slate-400 hidden sm:inline">
            支持 Ctrl+V 粘贴截图 · 拖拽文件发送 · Enter 发送
          </span>
        </div>

        {/* 输入框 + 发送按钮 */}
        <div className="flex items-end gap-2">
          <textarea
            ref={textareaRef}
            rows={1}
            value={input}
            enterKeyHint="send"
            onChange={(e) => setInput(e.target.value)}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={
              stagedFiles.length > 0
                ? '可选：为所选文件添加附言...'
                : `发送到「${conversation.name}」...`
            }
            className="flex-1 resize-none rounded-2xl bg-slate-100/90 focus:bg-white border border-transparent focus:border-emerald-400 px-3.5 py-2.5 text-sm text-slate-800 placeholder:text-slate-400 outline-none transition max-h-32 leading-5"
          />
          <button
            type="button"
            onClick={() => void handleSend()}
            disabled={
              sending ||
              (stagedFiles.length > 0 && isUploadInProgress) ||
              (!input.trim() && stagedFiles.length === 0)
            }
            className="h-10 px-4 sm:px-5 rounded-2xl bg-emerald-500 hover:bg-emerald-600 active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed text-white font-semibold text-sm flex items-center gap-1.5 shadow-sm shadow-emerald-500/20 transition shrink-0 cursor-pointer"
          >
            {sending ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Send className="w-4 h-4" />
            )}
            <span className="hidden sm:inline">
              {stagedFiles.length > 0 ? `发送 (${stagedFiles.length})` : '发送'}
            </span>
            {stagedFiles.length > 0 && (
              <span className="sm:hidden text-xs font-bold">{stagedFiles.length}</span>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
