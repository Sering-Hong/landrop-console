import React, { useEffect, useMemo } from 'react';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  CheckCircle2,
  Clock,
  ExternalLink,
  FolderOpen,
  RotateCw,
  Settings,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { useDownloadManager } from '../downloadManager';
import type { DownloadTask, UploadTask } from '../types';
import { formatFileSize, formatSpeed } from '../utils';

export interface TransferDrawerProps {
  open: boolean;
  onClose: () => void;
  uploadTask: UploadTask | null;
  onCancelUpload?: () => void;
  onOpenSettings?: () => void;
  onToast?: (msg: string) => void;
}

function getDownloadStatusBadge(status: DownloadTask['status']): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'downloading':
      return { label: '下载中', className: 'bg-emerald-100 text-emerald-700' };
    case 'queued':
      return { label: '等待中', className: 'bg-blue-100 text-blue-700' };
    case 'completed':
      return { label: '已完成', className: 'bg-emerald-50 text-emerald-700' };
    case 'cancelled':
      return { label: '已取消', className: 'bg-slate-200 text-slate-600' };
    case 'failed':
      return { label: '失败', className: 'bg-rose-100 text-rose-700' };
  }
}

function getUploadStatusBadge(status: UploadTask['status']): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'preparing':
      return { label: '准备中', className: 'bg-blue-100 text-blue-700' };
    case 'uploading':
      return { label: '上传中', className: 'bg-emerald-100 text-emerald-700' };
    case 'completed':
      return { label: '已完成', className: 'bg-emerald-50 text-emerald-700' };
    case 'cancelled':
      return { label: '已取消', className: 'bg-slate-200 text-slate-600' };
    case 'failed':
      return { label: '失败', className: 'bg-rose-100 text-rose-700' };
  }
}

export const TransferDrawer: React.FC<TransferDrawerProps> = ({
  open,
  onClose,
  uploadTask,
  onCancelUpload,
  onOpenSettings,
  onToast,
}) => {
  const {
    tasks,
    activeCount,
    saveDir,
    cancelDownload,
    retryDownload,
    openDownloaded,
    clearCompleted,
  } = useDownloadManager();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const sortedDownloads = useMemo(() => {
    const list = Object.values(tasks);
    const weight = (s: DownloadTask['status']) => {
      if (s === 'downloading') return 0;
      if (s === 'queued') return 1;
      if (s === 'failed') return 2;
      if (s === 'cancelled') return 3;
      return 4;
    };
    return list.sort((a, b) => {
      const wa = weight(a.status);
      const wb = weight(b.status);
      if (wa !== wb) return wa - wb;
      if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
      return b.startedAt - a.startedAt;
    });
  }, [tasks]);

  const finishedCount = useMemo(
    () =>
      sortedDownloads.filter(
        (t) => t.status === 'completed' || t.status === 'failed' || t.status === 'cancelled'
      ).length,
    [sortedDownloads]
  );

  if (!open) return null;

  const isUploadActive =
    uploadTask !== null &&
    (uploadTask.status === 'preparing' || uploadTask.status === 'uploading');
  const totalActive = activeCount + (isUploadActive ? 1 : 0);
  const hasAnyTask = Boolean(uploadTask) || sortedDownloads.length > 0;

  const handleOpenDownloaded = async (task: DownloadTask) => {
    try {
      const ok = await openDownloaded(task.id);
      if (!ok) {
        onToast?.(
          task.displayPath
            ? `无法直接打开，文件已保存至：${task.displayPath}`
            : '无法直接打开此文件，请到文件管理器查看'
        );
      }
    } catch {
      onToast?.('打开文件失败');
    }
  };

  const handleOpenSettingsClick = () => {
    if (!onOpenSettings) return;
    onClose();
    onOpenSettings();
  };

  return (
    <div
      className="fixed inset-0 z-40 bg-slate-900/50 backdrop-blur-[1px] flex justify-end"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="transfer-drawer-title"
    >
      <div
        className="w-full max-w-md h-full bg-white shadow-xl border-l border-slate-200 flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header with safe-top */}
        <div className="safe-top px-4 pt-3 pb-3 border-b border-slate-100 shrink-0 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <h3
                id="transfer-drawer-title"
                className="font-bold text-slate-900 text-base truncate"
              >
                传输中心
              </h3>
              {totalActive > 0 && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-700 shrink-0">
                  {totalActive} 进行中
                </span>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {finishedCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    clearCompleted();
                    onToast?.('已清空已结束的下载记录');
                  }}
                  className="min-h-[40px] px-2.5 rounded-xl text-xs font-medium text-slate-600 hover:bg-slate-100 flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  清空已完成
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="min-w-[44px] min-h-[44px] rounded-xl hover:bg-slate-100 text-slate-500 flex items-center justify-center cursor-pointer"
                aria-label="关闭传输中心"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* Save path pill */}
          <button
            type="button"
            onClick={handleOpenSettingsClick}
            disabled={!onOpenSettings}
            className={`w-full min-h-[40px] px-3 py-2 rounded-xl bg-slate-50 border border-slate-200/80 flex items-center justify-between gap-2 text-left transition ${
              onOpenSettings ? 'hover:bg-slate-100 cursor-pointer' : 'cursor-default'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <FolderOpen className="w-4 h-4 text-emerald-600 shrink-0" />
              <span className="text-xs text-slate-700 truncate">
                保存至: <span className="font-medium">{saveDir.displayPath}</span>
              </span>
            </div>
            {onOpenSettings && (
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 shrink-0">
                <Settings className="w-3.5 h-3.5" />
                修改
              </span>
            )}
          </button>
        </div>

        {/* Task List */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3 safe-bottom">
          {!hasAnyTask ? (
            <div className="h-full min-h-[260px] flex flex-col items-center justify-center text-center px-6">
              <div className="w-14 h-14 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mb-3">
                <ArrowDownToLine className="w-6 h-6" />
              </div>
              <div className="text-sm font-semibold text-slate-700">暂无传输任务</div>
              <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                上传或下载文件时，实时进度、传输速度与保存位置会集中显示在这里。
              </p>
            </div>
          ) : (
            <>
              {/* Active Upload Task */}
              {uploadTask && (
                <UploadTaskRow
                  task={uploadTask}
                  onCancel={
                    isUploadActive && onCancelUpload ? onCancelUpload : undefined
                  }
                />
              )}

              {/* Download Tasks */}
              {sortedDownloads.map((task) => (
                <DownloadTaskRow
                  key={task.id}
                  task={task}
                  onCancel={() => void cancelDownload(task.id)}
                  onRetry={() => void retryDownload(task.id)}
                  onOpen={() => void handleOpenDownloaded(task)}
                />
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
};

interface UploadTaskRowProps {
  task: UploadTask;
  onCancel?: () => void;
}

const UploadTaskRow: React.FC<UploadTaskRowProps> = ({ task, onCancel }) => {
  const badge = getUploadStatusBadge(task.status);
  const progressRatio = Math.max(0, Math.min(1, (task.percent || 0) / 100));
  const title = task.currentFileName
    ? task.fileCount > 1
      ? `${task.currentFileName} 等 ${task.fileCount} 个文件`
      : task.currentFileName
    : `上传 ${task.fileCount} 个文件`;

  const barColor =
    task.status === 'failed'
      ? 'bg-rose-500'
      : task.status === 'cancelled'
        ? 'bg-slate-400'
        : 'bg-emerald-500';

  return (
    <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/80 space-y-2.5">
      <div className="flex items-start justify-between gap-2.5">
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 border border-emerald-200/70 flex items-center justify-center shrink-0 mt-0.5">
            <ArrowUpFromLine className="w-4 h-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-slate-800 truncate">{title}</div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1">
              <span
                className={`px-1.5 py-0.5 rounded-md text-[10px] font-semibold ${badge.className}`}
              >
                {badge.label}
              </span>
              <span className="text-[11px] text-slate-500 tabular-nums">
                {task.totalBytes > 0
                  ? `${formatFileSize(task.loadedBytes)} / ${formatFileSize(task.totalBytes)}`
                  : formatFileSize(task.loadedBytes)}
              </span>
              {task.status === 'uploading' && task.speedBytesPerSec > 0 && (
                <span className="text-[11px] font-medium text-emerald-600 tabular-nums">
                  {formatSpeed(task.speedBytesPerSec)}
                </span>
              )}
            </div>
          </div>
        </div>

        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[40px] px-3 rounded-xl border border-rose-200 bg-white hover:bg-rose-50 text-rose-600 text-xs font-semibold shrink-0 cursor-pointer"
          >
            取消
          </button>
        )}
      </div>

      {/* GPU-friendly progress bar */}
      <div className="space-y-1">
        <div className="h-1.5 w-full rounded-full bg-slate-200/90 overflow-hidden">
          <div
            className={`h-full w-full origin-left will-change-transform transition-transform duration-150 ${barColor}`}
            style={{ transform: `scaleX(${progressRatio})` }}
          />
        </div>
        <div className="flex items-center justify-between text-[11px] text-slate-500">
          <span>{task.status === 'preparing' ? '正在预处理媒体缩略图...' : '发送至主机'}</span>
          <span className="tabular-nums font-medium">{Math.round(task.percent || 0)}%</span>
        </div>
      </div>

      {task.error && (
        <div className="text-[11px] text-rose-600 flex items-center gap-1">
          <XCircle className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">{task.error}</span>
        </div>
      )}
    </div>
  );
};

interface DownloadTaskRowProps {
  task: DownloadTask;
  onCancel: () => void;
  onRetry: () => void;
  onOpen: () => void;
}

const DownloadTaskRow: React.FC<DownloadTaskRowProps> = ({
  task,
  onCancel,
  onRetry,
  onOpen,
}) => {
  const badge = getDownloadStatusBadge(task.status);
  const progressRatio = Math.max(0, Math.min(1, (task.percent || 0) / 100));
  const isActive = task.status === 'downloading' || task.status === 'queued';

  const barColor =
    task.status === 'failed'
      ? 'bg-rose-500'
      : task.status === 'cancelled'
        ? 'bg-slate-400'
        : task.status === 'queued'
          ? 'bg-blue-400'
          : 'bg-emerald-500';

  return (
    <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/80 space-y-2.5">
      <div className="flex items-start justify-between gap-2.5">
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          <div className="w-9 h-9 rounded-xl bg-white border border-slate-200 text-slate-600 flex items-center justify-center shrink-0 mt-0.5">
            {task.status === 'completed' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            ) : task.status === 'queued' ? (
              <Clock className="w-4 h-4 text-blue-500" />
            ) : task.status === 'failed' ? (
              <XCircle className="w-4 h-4 text-rose-500" />
            ) : (
              <ArrowDownToLine className="w-4 h-4 text-emerald-600" />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-slate-800 truncate">
              {task.fileName}
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1">
              <span
                className={`px-1.5 py-0.5 rounded-md text-[10px] font-semibold ${badge.className}`}
              >
                {badge.label}
              </span>
              <span className="text-[11px] text-slate-500 tabular-nums">
                {task.totalBytes > 0
                  ? `${formatFileSize(task.loadedBytes)} / ${formatFileSize(task.totalBytes)}`
                  : formatFileSize(task.loadedBytes)}
              </span>
              {task.status === 'downloading' && task.speedBytesPerSec > 0 && (
                <span className="text-[11px] font-medium text-emerald-600 tabular-nums">
                  {formatSpeed(task.speedBytesPerSec)}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Contextual Action Button >= 40px */}
        <div className="shrink-0">
          {isActive && (
            <button
              type="button"
              onClick={onCancel}
              className="min-h-[40px] px-3 rounded-xl border border-rose-200 bg-white hover:bg-rose-50 text-rose-600 text-xs font-semibold cursor-pointer"
            >
              取消
            </button>
          )}
          {task.status === 'completed' && (
            <button
              type="button"
              onClick={onOpen}
              className="min-h-[40px] px-3 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              打开
            </button>
          )}
          {(task.status === 'failed' || task.status === 'cancelled') && (
            <button
              type="button"
              onClick={onRetry}
              className="min-h-[40px] px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold flex items-center gap-1 cursor-pointer"
            >
              <RotateCw className="w-3.5 h-3.5" />
              重试
            </button>
          )}
        </div>
      </div>

      {/* GPU-friendly progress bar */}
      <div className="h-1.5 w-full rounded-full bg-slate-200/90 overflow-hidden">
        <div
          className={`h-full w-full origin-left will-change-transform transition-transform duration-150 ${barColor}`}
          style={{ transform: `scaleX(${progressRatio})` }}
        />
      </div>

      {task.status === 'completed' && task.displayPath && (
        <div className="text-[11px] text-slate-500 truncate">
          已保存至：{task.displayPath}
        </div>
      )}

      {task.status === 'failed' && task.error && (
        <div className="text-[11px] text-rose-600 truncate">
          错误：{task.error}
        </div>
      )}
    </div>
  );
};
