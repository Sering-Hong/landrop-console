import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  Check,
  Copy,
  Download,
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
  Music,
  Paperclip,
  Pencil,
  RotateCw,
  Send,
  Smartphone,
  Tablet,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { getFileUrl, getThumbUrl } from '../api';
import { hasNativeBridge, LanDropNative } from '../native';
import type { Conversation, DeviceInfo, Message } from '../types';
import {
  sourceFromFile,
  sourceFromNative,
  type StagedItem,
  type UploadQueueApi,
  type UploadSource,
} from '../uploads';
import { copyToClipboard, formatFileSize, formatShortTime } from '../utils';

interface Props {
  conversation: Conversation | null;
  messages: Message[];
  hasMoreMessages: boolean;
  loadingMore: boolean;
  currentDevice?: DeviceInfo;
  canOpenFolder: boolean;
  uploadQueue: UploadQueueApi;
  staged: StagedItem[];
  injectedText: { text: string; nonce: number } | null;
  onStage: (sources: UploadSource[]) => void;
  onRemoveStaged: (key: string) => void;
  onSendStaged: (caption: string) => void;
  onUploadNow: (sources: UploadSource[]) => void;
  onSaveFile: (msg: Message) => void;
  onBackMobile: () => void;
  onLoadMore: () => void;
  onSendText: (text: string) => Promise<void>;
  onDeleteMessage: (msg: Message) => void;
  onForwardMessage: (msg: Message) => void;
  onPreviewImage: (msg: Message) => void;
  onOpenMediaDrawer: () => void;
  onEditConversation: () => void;
  onOpenFolder: () => void;
  onClearConversation: () => void;
  onNotify: (text: string) => void;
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

interface MessageItemProps {
  msg: Message;
  isMine: boolean;
  showTimeDivider: boolean;
  copied: boolean;
  onCopyText: (msg: Message) => void;
  onForward: (msg: Message) => void;
  onDelete: (msg: Message) => void;
  onPreviewImage: (msg: Message) => void;
  onSave: (msg: Message) => void;
}

/** 消息中的图片：优先加载缩略图；缩略图也失败（如 HEIC 且无缩略图）时显示可下载的占位 */
const MessageImage: React.FC<{ msg: Message; onPreview: (msg: Message) => void; onSave: (msg: Message) => void }> = ({
  msg,
  onPreview,
  onSave,
}) => {
  const [stage, setStage] = useState<'thumb' | 'original' | 'failed'>('thumb');
  if (stage === 'failed') {
    return (
      <button
        onClick={() => onSave(msg)}
        className="w-full h-40 bg-slate-100 flex flex-col items-center justify-center gap-1.5 text-slate-500 cursor-pointer"
      >
        <ImageIcon className="w-8 h-8 text-slate-400" />
        <span className="text-xs">此格式无法在这里预览，点击保存后查看</span>
      </button>
    );
  }
  return (
    <img
      src={stage === 'thumb' ? getThumbUrl(msg.id) : getFileUrl(msg.id)}
      alt={msg.file_name || '图片'}
      loading="lazy"
      decoding="async"
      onClick={() => onPreview(msg)}
      onError={() => setStage((s) => (s === 'thumb' ? 'original' : 'failed'))}
      className="w-full max-h-72 min-h-24 object-cover cursor-zoom-in bg-slate-100"
    />
  );
};

const MessageItem = React.memo<MessageItemProps>(
  ({
    msg,
    isMine,
    showTimeDivider,
    copied,
    onCopyText,
    onForward,
    onDelete,
    onPreviewImage,
    onSave,
  }) => {
    return (
      <div>
        {showTimeDivider && (
          <div className="flex justify-center my-3">
            <span className="text-[11px] text-slate-400 bg-slate-200/60 px-2.5 py-0.5 rounded-full">
              {formatShortTime(msg.created_at)}
            </span>
          </div>
        )}

        <div className={`group flex flex-col ${isMine ? 'items-end' : 'items-start'}`}>
          <div
            className={`flex items-center gap-1.5 text-[11px] text-slate-400 mb-1 px-1 ${
              isMine ? 'flex-row-reverse' : ''
            }`}
          >
            <DeviceBadgeIcon type={msg.sender_type} />
            <span>{msg.sender_name}</span>
          </div>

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
                  <MessageImage msg={msg} onPreview={onPreviewImage} onSave={onSave} />
                  <div className="px-3 py-2 flex items-center justify-between gap-2 bg-white">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-slate-700 truncate">
                        {msg.file_name}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        原图 · {formatFileSize(msg.file_size)}
                      </div>
                    </div>
                    <button
                      onClick={() => onSave(msg)}
                      className="p-2 rounded-xl bg-slate-100 hover:bg-emerald-50 text-slate-600 hover:text-emerald-600 shrink-0 cursor-pointer"
                      title="保存原图"
                    >
                      <Download className="w-4 h-4" />
                    </button>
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
                  <video
                    src={getFileUrl(msg.id)}
                    poster={getThumbUrl(msg.id)}
                    controls
                    playsInline
                    preload="none"
                    className="w-full max-h-64 bg-black"
                  />
                  <div className="px-3 py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-slate-700 truncate">
                        {msg.file_name}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        视频 · {formatFileSize(msg.file_size)}
                      </div>
                    </div>
                    <button
                      onClick={() => onSave(msg)}
                      className="p-2 rounded-xl bg-slate-100 hover:bg-emerald-50 text-slate-600 hover:text-emerald-600 shrink-0 cursor-pointer"
                      title="保存视频"
                    >
                      <Download className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              )}

              {msg.type === 'audio' && (
                <div className="p-3 w-[min(78vw,300px)]">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <div className="text-xs font-medium text-slate-700 truncate">
                      {msg.file_name}
                    </div>
                    <button
                      onClick={() => onSave(msg)}
                      className="p-1 text-slate-400 hover:text-emerald-600 shrink-0 cursor-pointer"
                      title="保存音频"
                    >
                      <Download className="w-4 h-4" />
                    </button>
                  </div>
                  <audio src={getFileUrl(msg.id)} controls preload="none" className="w-full h-9" />
                </div>
              )}

              {msg.type === 'file' && (
                <div className="p-3 w-[min(78vw,300px)]">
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
                    <button
                      onClick={() => onSave(msg)}
                      className="px-2.5 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-medium flex items-center gap-1 shrink-0 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      保存
                    </button>
                  </div>
                  {msg.content && (
                    <div className="mt-2 pt-2 border-t border-slate-100 text-xs text-slate-600 whitespace-pre-wrap break-words">
                      {msg.content}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center gap-1 text-[11px] text-slate-400 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 focus-within:opacity-100 px-0.5">
              {msg.type === 'text' && (
                <button
                  onClick={() => onCopyText(msg)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/80 hover:bg-white active:bg-slate-100 border border-slate-200/70 text-slate-600 hover:text-emerald-600 cursor-pointer"
                >
                  {copied ? (
                    <Check className="w-3 h-3 text-emerald-600" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  <span>{copied ? '已复制' : '复制'}</span>
                </button>
              )}
              {msg.type !== 'text' && (
                <button
                  onClick={() => onSave(msg)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/80 hover:bg-white active:bg-slate-100 border border-slate-200/70 text-slate-600 hover:text-emerald-600 cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  <span>保存</span>
                </button>
              )}
              <button
                onClick={() => onForward(msg)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/80 hover:bg-white active:bg-slate-100 border border-slate-200/70 text-slate-600 hover:text-blue-600 cursor-pointer"
              >
                <Forward className="w-3 h-3" />
                <span>转发</span>
              </button>
              <button
                onClick={() => {
                  if (confirm('确定删除这条消息吗？电脑上对应的文件也会被删除（转发的副本除外）。')) {
                    onDelete(msg);
                  }
                }}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/80 hover:bg-rose-50 active:bg-rose-100 border border-slate-200/70 text-slate-400 hover:text-rose-600 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                <span>删除</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }
);

export const ChatArea: React.FC<Props> = ({
  conversation,
  messages,
  hasMoreMessages,
  loadingMore,
  currentDevice,
  canOpenFolder,
  uploadQueue,
  staged,
  injectedText,
  onStage,
  onRemoveStaged,
  onSendStaged,
  onUploadNow,
  onSaveFile,
  onBackMobile,
  onLoadMore,
  onSendText,
  onDeleteMessage,
  onForwardMessage,
  onPreviewImage,
  onOpenMediaDrawer,
  onEditConversation,
  onOpenFolder,
  onClearConversation,
  onNotify,
}) => {
  const [input, setInput] = useState('');
  const [queueExpanded, setQueueExpanded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const listRef = useRef<HTMLDivElement>(null);
  const listEndRef = useRef<HTMLDivElement>(null);
  const listContentRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const dragCounter = useRef(0);

  const prevLastMsgId = useRef<string | null>(null);
  const prevConvId = useRef<string | null>(null);
  const nativeBridge = hasNativeBridge();

  // 从其他应用分享来的文字填入输入框
  useEffect(() => {
    if (injectedText?.text) {
      setInput((prev) => (prev ? `${prev}\n${injectedText.text}` : injectedText.text));
    }
  }, [injectedText]);

  // 仅在切换对话或底部新增消息时滚动到底部（翻看历史记录加载更早消息时不强制拉回底部）
  useEffect(() => {
    const lastId = messages.length > 0 ? messages[messages.length - 1].id : null;
    if (conversation?.id !== prevConvId.current) {
      prevConvId.current = conversation?.id || null;
      prevLastMsgId.current = lastId;
      stickToBottom.current = true;
      if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
      return;
    }
    if (lastId && lastId !== prevLastMsgId.current) {
      prevLastMsgId.current = lastId;
      const el = listRef.current;
      const last = messages[messages.length - 1];
      const mine = Boolean(currentDevice && last?.sender_device_id === currentDevice.id);
      const nearBottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 400;
      // 正在翻看历史时，别人发来的新消息不强制拉回底部，改为显示「最新消息」按钮
      if (mine || nearBottom) {
        // 直接跳到底部（平滑滚动的中间过程会触发 onScroll，把「贴底」状态误判为已离开底部）
        stickToBottom.current = true;
        if (el) el.scrollTop = el.scrollHeight;
      } else {
        setShowScrollBottom(true);
      }
    }
  }, [messages, conversation?.id, currentDevice]);

  // 输入框随内容自动增高（移动端单行起步更省空间）
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
  }, [input]);

  const handleListScroll = () => {
    const el = listRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottom.current = distanceFromBottom < 80;
    setShowScrollBottom(distanceFromBottom > 240);
  };

  // 图片加载完成后消息高度会变化：如果之前停在底部，就继续贴住底部
  useEffect(() => {
    const content = listContentRef.current;
    const el = listRef.current;
    if (!content || !el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (stickToBottom.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(content);
    return () => ro.disconnect();
  }, [conversation?.id]);

  const handleSend = async () => {
    if (!conversation || sending) return;
    const text = input.trim();
    if (!text && staged.length === 0) return;

    setSending(true);
    try {
      if (staged.length > 0) {
        setInput('');
        onSendStaged(text);
      } else if (text) {
        setInput('');
        try {
          await onSendText(text);
        } catch (err) {
          // 发送失败时把文字放回输入框，避免内容丢失
          setInput((cur) => cur || text);
          throw err;
        }
      }
      textareaRef.current?.focus();
    } catch (err: any) {
      onNotify(err.message || '发送失败');
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // 手机软键盘的回车用于换行，点「发送」按钮发送；电脑上 Enter 发送、Shift+Enter 换行
    if (nativeBridge || window.matchMedia('(pointer: coarse)').matches) return;
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  // 支持 Ctrl+V 直接粘贴截图或文件
  const handlePaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const pastedFiles: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) {
          // 剪贴板截图如果没有可读名称，补充时间戳命名
          const namedFile =
            f.name === 'image.png' || !f.name
              ? new File([f], `截图-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}.png`, {
                  type: f.type || 'image/png',
                })
              : f;
          pastedFiles.push(namedFile);
        }
      }
    }
    if (pastedFiles.length > 0) {
      e.preventDefault();
      onStage(pastedFiles.map(sourceFromFile));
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
    if (files.length > 0 && conversation) {
      onUploadNow(files.map(sourceFromFile));
    }
  };

  const handleCopyText = async (msg: Message) => {
    const ok = await copyToClipboard(msg.content || msg.file_name || '');
    if (ok) {
      setCopiedId(msg.id);
      onNotify('已复制到剪贴板');
      setTimeout(() => setCopiedId((cur) => (cur === msg.id ? null : cur)), 1500);
    }
  };

  const pickNative = async (kind: 'media' | 'files') => {
    try {
      const res =
        kind === 'media'
          ? await LanDropNative.pickMedia({ multiple: true })
          : await LanDropNative.pickFiles({ multiple: true });
      if (res.files.length > 0) onUploadNow(res.files.map(sourceFromNative));
    } catch (err: any) {
      onNotify(err?.message || '打开选择器失败');
    }
  };

  const queueItems = uploadQueue.items;
  const activeQueue = queueItems.filter((it) => it.status === 'queued' || it.status === 'uploading');
  const failedQueue = queueItems.filter((it) => it.status === 'error');
  const queueTotalBytes = queueItems.reduce((sum, it) => sum + Math.max(it.size, 0), 0);
  const queueLoadedBytes = queueItems.reduce(
    (sum, it) => sum + (it.status === 'done' ? Math.max(it.size, 0) : it.status === 'uploading' ? it.loaded : 0),
    0
  );
  const queueDone = queueItems.filter((it) => it.status === 'done').length;
  const queuePercent = queueTotalBytes > 0 ? Math.min(100, Math.round((queueLoadedBytes / queueTotalBytes) * 100)) : 0;

  if (!conversation) {
    return (
      <div className="h-full flex flex-col items-center justify-center bg-slate-50/70 text-slate-400 p-6">
        <div className="text-4xl mb-3">⚡</div>
        <div className="text-sm font-medium text-slate-600">请选择或新建一个传输对话</div>
        <p className="text-xs text-slate-400 mt-1">
          支持手机与电脑同 Wi-Fi 无损传照片、大文件与文字
        </p>
      </div>
    );
  }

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
      <header className="px-3 sm:px-5 py-3 bg-white border-b border-slate-200/80 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            onClick={onBackMobile}
            className="md:hidden p-1.5 -ml-1 rounded-xl hover:bg-slate-100 text-slate-600 cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>

          <div className="w-9 h-9 rounded-xl bg-slate-100 flex items-center justify-center text-lg shrink-0">
            {conversation.icon || '💬'}
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-2">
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
          <button
            onClick={onOpenMediaDrawer}
            title="查看本对话的所有照片和文件"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl hover:bg-slate-100 text-slate-600 hover:text-slate-900 text-xs font-medium transition cursor-pointer"
          >
            <LayoutGrid className="w-4 h-4" />
            <span className="hidden sm:inline">文件库</span>
          </button>

          {canOpenFolder && (
            <button
              onClick={onOpenFolder}
              title="在电脑文件管理器中打开本对话的存储目录"
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl hover:bg-slate-100 text-slate-600 hover:text-slate-900 text-xs font-medium transition cursor-pointer"
            >
              <FolderOpen className="w-4 h-4" />
              <span className="hidden lg:inline">本地目录</span>
            </button>
          )}

          <button
            onClick={onEditConversation}
            title="编辑对话名称与分类"
            className="p-2 rounded-xl hover:bg-slate-100 text-slate-500 hover:text-slate-800 transition cursor-pointer"
          >
            <Pencil className="w-4 h-4" />
          </button>

          <button
            onClick={onClearConversation}
            title="清空本对话记录"
            className="p-2 rounded-xl hover:bg-rose-50 text-slate-400 hover:text-rose-600 transition cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* 消息滚动区 */}
      <div
        ref={listRef}
        onScroll={handleListScroll}
        className="flex-1 overflow-y-auto overflow-x-hidden px-3 sm:px-6 py-4"
      >
        <div ref={listContentRef} className="space-y-4 min-h-full">
        {hasMoreMessages && messages.length > 0 && (
          <div className="flex justify-center pb-1">
            <button
              onClick={onLoadMore}
              disabled={loadingMore}
              className="px-3.5 py-1.5 rounded-full bg-white border border-slate-200 text-xs text-slate-600 hover:text-emerald-600 disabled:opacity-50 cursor-pointer"
            >
              {loadingMore ? '正在加载...' : '加载更早的消息'}
            </button>
          </div>
        )}
        {messages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center py-16">
            <div className="w-16 h-16 rounded-3xl bg-white shadow-xs border border-slate-200/70 flex items-center justify-center text-3xl mb-4">
              {conversation.icon || '⚡'}
            </div>
            <div className="text-sm font-semibold text-slate-700">
              「{conversation.name}」还是空的
            </div>
            <p className="text-xs text-slate-400 mt-1.5 max-w-xs leading-relaxed">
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

            return (
              <MessageItem
                key={msg.id}
                msg={msg}
                isMine={isMine}
                showTimeDivider={showTimeDivider}
                copied={copiedId === msg.id}
                onCopyText={handleCopyText}
                onForward={onForwardMessage}
                onDelete={onDeleteMessage}
                onPreviewImage={onPreviewImage}
                onSave={onSaveFile}
              />
            );
          })
        )}
        <div ref={listEndRef} />
        </div>
      </div>

      {/* 回到底部悬浮按钮 */}
      {showScrollBottom && (
        <button
          onClick={() => listEndRef.current?.scrollIntoView({ behavior: 'smooth' })}
          className="absolute right-4 bottom-32 z-20 px-3 py-1.5 rounded-full bg-white/95 border border-slate-200 shadow-md text-xs font-medium text-slate-700 hover:text-emerald-600 flex items-center gap-1 cursor-pointer"
        >
          <ArrowDown className="w-3.5 h-3.5" />
          最新消息
        </button>
      )}

      {/* 上传队列：总进度 + 可展开的逐个文件状态（失败可重试） */}
      {queueItems.length > 0 && (
        <div
          className={`border-t px-3 sm:px-4 py-2 shrink-0 ${
            failedQueue.length > 0 && activeQueue.length === 0
              ? 'bg-rose-50 border-rose-200/70'
              : 'bg-emerald-50 border-emerald-200/70'
          }`}
        >
          <button
            onClick={() => setQueueExpanded((v) => !v)}
            className="w-full text-left cursor-pointer"
          >
            <div className="flex items-center justify-between text-xs font-medium mb-1 gap-2">
              <span className={failedQueue.length > 0 && activeQueue.length === 0 ? 'text-rose-700' : 'text-emerald-800'}>
                {activeQueue.length > 0
                  ? `正在发送 ${Math.min(queueDone + 1, queueItems.length)}/${queueItems.length}`
                  : failedQueue.length > 0
                    ? `${failedQueue.length} 个文件发送失败，点此查看`
                    : `已发送 ${queueDone} 个文件`}
              </span>
              <span className="text-emerald-800 shrink-0">
                {activeQueue.length > 0
                  ? `${queuePercent}% · ${formatFileSize(uploadQueue.speed)}/s`
                  : queueExpanded
                    ? '收起'
                    : '详情'}
              </span>
            </div>
            {activeQueue.length > 0 && (
              <div className="h-1.5 w-full bg-emerald-200/80 rounded-full overflow-hidden">
                <div
                  className="h-full bg-emerald-500 rounded-full transition-all duration-150"
                  style={{ width: `${queuePercent}%` }}
                />
              </div>
            )}
          </button>
          {(queueExpanded || (failedQueue.length > 0 && activeQueue.length === 0)) && (
            <div className="mt-2 max-h-44 overflow-y-auto space-y-1.5">
              {queueItems.map((it) => {
                const pct = it.size > 0 ? Math.min(100, Math.round((it.loaded / it.size) * 100)) : 0;
                return (
                  <div
                    key={it.id}
                    className="flex items-center gap-2 bg-white/80 rounded-lg px-2 py-1.5 text-[11px]"
                  >
                    <div className="flex-1 min-w-0">
                      <div className="truncate text-slate-700 font-medium">{it.name}</div>
                      <div
                        className={
                          it.status === 'error' ? 'text-rose-600' : 'text-slate-400'
                        }
                      >
                        {it.status === 'uploading' && `${pct}% · ${formatFileSize(it.size)}`}
                        {it.status === 'queued' && (it.error || `等待中 · ${formatFileSize(it.size)}`)}
                        {it.status === 'done' && '已发送'}
                        {it.status === 'cancelled' && '已取消'}
                        {it.status === 'error' && (it.error || '发送失败')}
                      </div>
                    </div>
                    {it.status === 'error' && (
                      <button
                        onClick={() => uploadQueue.retry(it.id)}
                        className="p-1.5 rounded-lg bg-emerald-500 text-white cursor-pointer"
                        title="重试"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {(it.status === 'queued' || it.status === 'uploading' || it.status === 'error') && (
                      <button
                        onClick={() => uploadQueue.cancel(it.id)}
                        className="p-1.5 rounded-lg bg-slate-200/80 text-slate-600 hover:bg-rose-500 hover:text-white cursor-pointer"
                        title={it.status === 'error' ? '移除' : '取消'}
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 粘贴 / 分享进来的待发送附件 */}
      {staged.length > 0 && (
        <div className="px-4 py-2.5 bg-white border-t border-slate-200/80 shrink-0">
          <div className="text-[11px] text-slate-500 mb-1.5">
            待发送 {staged.length} 个文件，可补充一句说明后点「发送」
          </div>
          <div className="flex items-center gap-2 overflow-x-auto">
            {staged.map((item) => (
              <div
                key={item.key}
                className="relative group flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl p-1.5 pr-7 shrink-0 max-w-[200px]"
              >
                {item.previewUrl ? (
                  <img
                    src={item.previewUrl}
                    alt={item.name}
                    className="w-10 h-10 rounded-lg object-cover shrink-0 bg-slate-100"
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).style.visibility = 'hidden';
                    }}
                  />
                ) : (
                  <div className="w-10 h-10 rounded-lg bg-white border border-slate-200 flex items-center justify-center shrink-0">
                    {getFileIcon(item.name)}
                  </div>
                )}
                <div className="min-w-0">
                  <div className="text-xs font-medium text-slate-700 truncate">{item.name}</div>
                  <div className="text-[10px] text-slate-400">
                    {item.size >= 0 ? formatFileSize(item.size) : '大小未知'}
                  </div>
                </div>
                <button
                  onClick={() => onRemoveStaged(item.key)}
                  className="absolute right-1.5 top-1.5 p-0.5 rounded-full bg-slate-200/80 hover:bg-rose-500 hover:text-white text-slate-500 transition cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 底部输入栏（仿微信传输助手） */}
      <div className="px-3 sm:px-4 pt-2.5 pb-3 safe-bottom bg-white border-t border-slate-200/80 shrink-0">
        {/* 隐藏的选图/选文件 input */}
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*,video/*"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files || []);
            if (files.length > 0) {
              onUploadNow(files.map(sourceFromFile));
            }
            e.target.value = '';
          }}
        />
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files || []);
            if (files.length > 0) {
              onUploadNow(files.map(sourceFromFile));
            }
            e.target.value = '';
          }}
        />

        {/* 工具栏按钮 */}
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-1">
            <button
              onClick={() =>
                nativeBridge ? pickNative('media') : imageInputRef.current?.click()
              }
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl hover:bg-emerald-50 text-slate-600 hover:text-emerald-700 text-xs font-medium transition cursor-pointer"
              title="选择照片/视频（原图无损发送）"
            >
              <ImageIcon className="w-4 h-4 text-emerald-600" />
              <span>传照片</span>
            </button>
            <button
              onClick={() =>
                nativeBridge ? pickNative('files') : fileInputRef.current?.click()
              }
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl hover:bg-blue-50 text-slate-600 hover:text-blue-700 text-xs font-medium transition cursor-pointer"
              title="选择任意文件批量发送"
            >
              <Paperclip className="w-4 h-4 text-blue-600" />
              <span>传文件</span>
            </button>
          </div>
          <span className="text-[11px] text-slate-400 hidden sm:inline">
            支持 Ctrl+V 粘贴截图 · 拖拽文件直接发送 · Enter 发送
          </span>
        </div>

        {/* 输入框 + 发送按钮 */}
        <div className="flex items-end gap-2">
          <textarea
            ref={textareaRef}
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={`发送到「${conversation.name}」...`}
            enterKeyHint={nativeBridge ? 'enter' : 'send'}
            className="flex-1 resize-none rounded-2xl bg-slate-100/90 focus:bg-white border border-transparent focus:border-emerald-400 px-3.5 py-2.5 text-sm text-slate-800 placeholder:text-slate-400 outline-none transition max-h-32 leading-5"
          />
          <button
            onClick={handleSend}
            disabled={sending || (!input.trim() && staged.length === 0)}
            className="h-10 px-4 sm:px-5 rounded-2xl bg-emerald-500 hover:bg-emerald-600 active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed text-white font-semibold text-sm flex items-center gap-1.5 shadow-sm shadow-emerald-500/20 transition shrink-0 cursor-pointer"
          >
            <Send className="w-4 h-4" />
            <span className="hidden sm:inline">发送</span>
          </button>
        </div>
      </div>
    </div>
  );
};
