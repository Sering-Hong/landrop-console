import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  Send,
  Smartphone,
  Tablet,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { getFileUrl } from '../api';
import type { Conversation, DeviceInfo, Message } from '../types';
import { copyToClipboard, formatFileSize, formatShortTime } from '../utils';

interface Props {
  conversation: Conversation | null;
  messages: Message[];
  currentDevice?: DeviceInfo;
  canOpenFolder: boolean;
  uploading: { percent: number; speed: number; count: number } | null;
  onBackMobile: () => void;
  onSendText: (text: string) => Promise<void>;
  onUploadFiles: (files: File[], caption: string) => Promise<void>;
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
  const urlRegex = /(https?:\/\/[^\s]+)/g;
  const parts = text.split(urlRegex);
  return parts.map((part, idx) => {
    if (urlRegex.test(part)) {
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

export const ChatArea: React.FC<Props> = ({
  conversation,
  messages,
  currentDevice,
  canOpenFolder,
  uploading,
  onBackMobile,
  onSendText,
  onUploadFiles,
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
  const [stagedFiles, setStagedFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const listRef = useRef<HTMLDivElement>(null);
  const listEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const dragCounter = useRef(0);

  // 自动滚动到底部
  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, conversation?.id]);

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
    setShowScrollBottom(distanceFromBottom > 240);
  };

  // 预生成待发送图片的缩略图 URL
  const stagedPreviews = useMemo(() => {
    return stagedFiles.map((file) => ({
      file,
      url: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
    }));
  }, [stagedFiles]);

  useEffect(() => {
    return () => {
      stagedPreviews.forEach((p) => {
        if (p.url) URL.revokeObjectURL(p.url);
      });
    };
  }, [stagedPreviews]);

  const handleSend = async () => {
    if (!conversation || sending) return;
    const text = input.trim();
    const filesToSend = [...stagedFiles];
    if (!text && filesToSend.length === 0) return;

    setSending(true);
    try {
      if (filesToSend.length > 0) {
        setStagedFiles([]);
        setInput('');
        await onUploadFiles(filesToSend, text);
      } else if (text) {
        setInput('');
        await onSendText(text);
      }
      textareaRef.current?.focus();
    } catch (err: any) {
      onNotify(err.message || '发送失败');
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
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
    if (files.length > 0 && conversation) {
      try {
        await onUploadFiles(files, '');
      } catch (err: any) {
        onNotify(err.message || '拖拽上传失败');
      }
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
        className="flex-1 overflow-y-auto overflow-x-hidden px-3 sm:px-6 py-4 space-y-4"
      >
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
            const isMine =
              currentDevice && msg.sender_device_id === currentDevice.id;
            const prev = messages[idx - 1];
            const showTimeDivider =
              !prev || msg.created_at - prev.created_at > 5 * 60 * 1000;

            return (
              <div key={msg.id}>
                {showTimeDivider && (
                  <div className="flex justify-center my-3">
                    <span className="text-[11px] text-slate-400 bg-slate-200/60 px-2.5 py-0.5 rounded-full">
                      {formatShortTime(msg.created_at)}
                    </span>
                  </div>
                )}

                <div
                  className={`group flex flex-col ${
                    isMine ? 'items-end' : 'items-start'
                  }`}
                >
                  {/* 发送设备标识 */}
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
                    {/* 消息主体 */}
                    <div
                      className={`max-w-full rounded-2xl shadow-xs overflow-hidden ${
                        msg.type === 'text'
                          ? isMine
                            ? 'bg-[#d9f7e6] text-slate-900 rounded-tr-sm border border-emerald-200/80 px-3.5 py-2.5'
                            : 'bg-white text-slate-800 rounded-tl-sm border border-slate-200/80 px-3.5 py-2.5'
                          : 'bg-white border border-slate-200/80'
                      }`}
                    >
                      {/* 1. 纯文本 */}
                      {msg.type === 'text' && (
                        <div className="text-sm leading-relaxed whitespace-pre-wrap break-words">
                          {renderTextWithLinks(msg.content)}
                        </div>
                      )}

                      {/* 2. 图片（原图） */}
                      {msg.type === 'image' && (
                        <div className="w-[min(78vw,320px)]">
                          <img
                            src={getFileUrl(msg.id)}
                            alt={msg.file_name || '图片'}
                            loading="lazy"
                            onClick={() => onPreviewImage(msg)}
                            className="w-full max-h-72 object-cover cursor-zoom-in bg-slate-100 hover:opacity-95 transition"
                          />
                          <div className="px-3 py-2 flex items-center justify-between gap-2 bg-white">
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-slate-700 truncate">
                                {msg.file_name}
                              </div>
                              <div className="text-[11px] text-slate-400">
                                原图 · {formatFileSize(msg.file_size)}
                              </div>
                            </div>
                            <a
                              href={getFileUrl(msg.id, true)}
                              download={msg.file_name || undefined}
                              className="p-2 rounded-xl bg-slate-100 hover:bg-emerald-50 text-slate-600 hover:text-emerald-600 transition shrink-0"
                              title="下载原图"
                            >
                              <Download className="w-4 h-4" />
                            </a>
                          </div>
                          {msg.content && (
                            <div className="px-3 pb-2.5 text-xs text-slate-600 border-t border-slate-100 pt-2 whitespace-pre-wrap break-words">
                              {msg.content}
                            </div>
                          )}
                        </div>
                      )}

                      {/* 3. 视频 */}
                      {msg.type === 'video' && (
                        <div className="w-[min(80vw,360px)]">
                          <video
                            src={getFileUrl(msg.id)}
                            controls
                            preload="metadata"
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
                            <a
                              href={getFileUrl(msg.id, true)}
                              download={msg.file_name || undefined}
                              className="p-2 rounded-xl bg-slate-100 hover:bg-emerald-50 text-slate-600 hover:text-emerald-600 transition shrink-0"
                              title="下载视频"
                            >
                              <Download className="w-4 h-4" />
                            </a>
                          </div>
                        </div>
                      )}

                      {/* 4. 音频 */}
                      {msg.type === 'audio' && (
                        <div className="p-3 w-[min(78vw,300px)]">
                          <div className="flex items-center justify-between gap-2 mb-2">
                            <div className="text-xs font-medium text-slate-700 truncate">
                              {msg.file_name}
                            </div>
                            <a
                              href={getFileUrl(msg.id, true)}
                              download={msg.file_name || undefined}
                              className="p-1 text-slate-400 hover:text-emerald-600 shrink-0"
                            >
                              <Download className="w-4 h-4" />
                            </a>
                          </div>
                          <audio
                            src={getFileUrl(msg.id)}
                            controls
                            className="w-full h-9"
                          />
                        </div>
                      )}

                      {/* 5. 通用文件卡片 */}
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
                            <a
                              href={getFileUrl(msg.id, true)}
                              download={msg.file_name || undefined}
                              className="px-2.5 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-medium flex items-center gap-1 transition shrink-0"
                            >
                              <Download className="w-3.5 h-3.5" />
                              保存
                            </a>
                          </div>
                          {msg.content && (
                            <div className="mt-2 pt-2 border-t border-slate-100 text-xs text-slate-600 whitespace-pre-wrap break-words">
                              {msg.content}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* 快捷操作条放在气泡下方，彻底避免移动端横向挤出屏幕 */}
                    <div className="flex items-center gap-1 text-[11px] text-slate-400 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 transition px-0.5">
                      {msg.type === 'text' && (
                        <button
                          onClick={() => handleCopyText(msg)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/80 hover:bg-white active:bg-slate-100 border border-slate-200/70 text-slate-600 hover:text-emerald-600 cursor-pointer"
                        >
                          {copiedId === msg.id ? (
                            <Check className="w-3 h-3 text-emerald-600" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          <span>{copiedId === msg.id ? '已复制' : '复制'}</span>
                        </button>
                      )}
                      {msg.type !== 'text' && (
                        <a
                          href={getFileUrl(msg.id, true)}
                          download={msg.file_name || undefined}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/80 hover:bg-white active:bg-slate-100 border border-slate-200/70 text-slate-600 hover:text-emerald-600"
                        >
                          <Download className="w-3 h-3" />
                          <span>下载</span>
                        </a>
                      )}
                      <button
                        onClick={() => onForwardMessage(msg)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/80 hover:bg-white active:bg-slate-100 border border-slate-200/70 text-slate-600 hover:text-blue-600 cursor-pointer"
                      >
                        <Forward className="w-3 h-3" />
                        <span>转发</span>
                      </button>
                      <button
                        onClick={() => onDeleteMessage(msg)}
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
          })
        )}
        <div ref={listEndRef} />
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

      {/* 上传进度条 */}
      {uploading && (
        <div className="px-4 py-2 bg-emerald-50 border-t border-emerald-200/70 flex items-center gap-3">
          <div className="flex-1">
            <div className="flex items-center justify-between text-xs text-emerald-800 font-medium mb-1">
              <span>正在局域网传输 {uploading.count} 个文件...</span>
              <span>
                {uploading.percent}% · {formatFileSize(uploading.speed)}/s
              </span>
            </div>
            <div className="h-1.5 w-full bg-emerald-200/80 rounded-full overflow-hidden">
              <div
                className="h-full bg-emerald-500 rounded-full transition-all duration-150"
                style={{ width: `${uploading.percent}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {/* 粘贴/暂存的附件预览条 */}
      {stagedPreviews.length > 0 && (
        <div className="px-4 py-2.5 bg-white border-t border-slate-200/80 flex items-center gap-2 overflow-x-auto">
          {stagedPreviews.map((item, idx) => (
            <div
              key={idx}
              className="relative group flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl p-1.5 pr-7 shrink-0 max-w-[200px]"
            >
              {item.url ? (
                <img
                  src={item.url}
                  alt={item.file.name}
                  className="w-10 h-10 rounded-lg object-cover shrink-0"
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
                onClick={() =>
                  setStagedFiles((prev) => prev.filter((_, i) => i !== idx))
                }
                className="absolute right-1.5 top-1.5 p-0.5 rounded-full bg-slate-200/80 hover:bg-rose-500 hover:text-white text-slate-500 transition cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ))}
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
              onUploadFiles(files, '').catch((err) => onNotify(err.message));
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
              onUploadFiles(files, '').catch((err) => onNotify(err.message));
            }
            e.target.value = '';
          }}
        />

        {/* 工具栏按钮 */}
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-1">
            <button
              onClick={() => imageInputRef.current?.click()}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl hover:bg-emerald-50 text-slate-600 hover:text-emerald-700 text-xs font-medium transition cursor-pointer"
              title="选择照片/视频（原图无损发送）"
            >
              <ImageIcon className="w-4 h-4 text-emerald-600" />
              <span>传照片</span>
            </button>
            <button
              onClick={() => fileInputRef.current?.click()}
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
            className="flex-1 resize-none rounded-2xl bg-slate-100/90 focus:bg-white border border-transparent focus:border-emerald-400 px-3.5 py-2.5 text-sm text-slate-800 placeholder:text-slate-400 outline-none transition max-h-32 leading-5"
          />
          <button
            onClick={handleSend}
            disabled={sending || (!input.trim() && stagedFiles.length === 0)}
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
