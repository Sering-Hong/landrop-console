import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronRight,
  FolderCog,
  FolderOpen,
  FolderTree,
  Image as ImageIcon,
  Laptop,
  Loader2,
  Moon,
  RotateCcw,
  Sun,
  X,
} from 'lucide-react';
import { isNativeApp } from '../api';
import { useDownloadManager } from '../downloadManager';
import { isNativeAndroid } from '../nativeBridge';

export interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  onToast: (msg: string) => void;
  onOpenConnect?: () => void;
}

function supportsBrowserDirectoryPicker(): boolean {
  if (typeof window === 'undefined') return false;
  return typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  onClose,
  darkMode,
  onToggleDarkMode,
  onToast,
  onOpenConnect,
}) => {
  const { saveDir, refreshSaveDir, pickSaveDir, resetSaveDir, updateSaveOptions } =
    useDownloadManager();

  const [pickingDir, setPickingDir] = useState(false);
  const [resettingDir, setResettingDir] = useState(false);
  const [updatingOpts, setUpdatingOpts] = useState(false);

  const nativeAndroid = isNativeAndroid();
  const nativeApp = isNativeApp();
  const browserCanPickDir = !nativeAndroid && supportsBrowserDirectoryPicker();
  const canPickDirectory = nativeAndroid || browserCanPickDir;

  useEffect(() => {
    if (open) {
      void refreshSaveDir();
    }
  }, [open, refreshSaveDir]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handlePickSaveDir = async () => {
    if (pickingDir) return;
    if (!canPickDirectory) {
      onToast('当前浏览器不支持自定义文件夹，文件将保存到浏览器默认下载目录');
      return;
    }
    const prevUri = saveDir.uri;
    const prevPath = saveDir.displayPath;
    setPickingDir(true);
    try {
      const next = await pickSaveDir();
      if (next.uri !== prevUri || next.displayPath !== prevPath) {
        onToast(`已设置统一保存目录：${next.displayPath}`);
      }
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : '选择保存目录失败');
    } finally {
      setPickingDir(false);
    }
  };

  const handleResetSaveDir = async () => {
    if (resettingDir) return;
    setResettingDir(true);
    try {
      const next = await resetSaveDir();
      onToast(`已恢复默认保存目录：${next.displayPath}`);
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : '恢复默认目录失败');
    } finally {
      setResettingDir(false);
    }
  };

  const handleToggleGallery = async () => {
    if (updatingOpts) return;
    setUpdatingOpts(true);
    try {
      const nextVal = !saveDir.saveMediaToGallery;
      await updateSaveOptions({ saveMediaToGallery: nextVal });
      onToast(
        nextVal
          ? '已开启：照片和视频将直接写入系统相册'
          : '已关闭：所有文件将统一保存到上方指定目录'
      );
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : '更新设置失败');
    } finally {
      setUpdatingOpts(false);
    }
  };

  const handleToggleSubfolder = async () => {
    if (updatingOpts) return;
    setUpdatingOpts(true);
    try {
      const nextVal = !saveDir.subfolderByConversation;
      await updateSaveOptions({ subfolderByConversation: nextVal });
      onToast(
        nextVal
          ? '已开启按对话名称自动建子文件夹'
          : '已关闭按对话名称建子文件夹'
      );
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : '更新设置失败');
    } finally {
      setUpdatingOpts(false);
    }
  };

  const handleOpenConnect = () => {
    onClose();
    onOpenConnect?.();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
    >
      <div
        className="w-full sm:max-w-lg bg-white rounded-t-3xl sm:rounded-3xl shadow-xl border border-slate-200 overflow-hidden flex flex-col max-h-[90dvh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between shrink-0">
          <div>
            <h3
              id="settings-modal-title"
              className="font-bold text-slate-900 text-base"
            >
              下载与偏好设置
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              管理统一保存目录、外观与局域网电脑连接
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-w-[44px] min-h-[44px] rounded-xl hover:bg-slate-100 text-slate-500 flex items-center justify-center cursor-pointer"
            aria-label="关闭设置"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="p-5 space-y-5 overflow-y-auto flex-1 safe-bottom">
          {/* Section 1: 统一保存位置 */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                <FolderCog className="w-4 h-4 text-emerald-500" />
                统一保存位置
              </div>
              {!saveDir.valid ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-100 text-amber-800">
                  <AlertTriangle className="w-3 h-3" />
                  授权已失效
                </span>
              ) : saveDir.isCustom ? (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-100 text-emerald-700">
                  自定义目录
                </span>
              ) : (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-600">
                  默认目录
                </span>
              )}
            </div>

            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200/80 space-y-3">
              <div className="flex items-start gap-2.5">
                <FolderOpen className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] text-slate-500">当前保存目录</div>
                  <div className="text-sm font-semibold text-slate-800 break-all mt-0.5">
                    {saveDir.displayPath}
                  </div>
                </div>
              </div>

              {!saveDir.valid && (
                <div className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                  <span>
                    之前授权的自定义目录不可访问（可能已被删除或权限收回），请重新选择目录或恢复默认目录。
                  </span>
                </div>
              )}

              <div className="flex flex-col sm:flex-row gap-2">
                <button
                  type="button"
                  disabled={pickingDir}
                  onClick={handlePickSaveDir}
                  className={`flex-1 min-h-[44px] px-4 rounded-xl text-sm font-semibold flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-50 ${
                    canPickDirectory
                      ? 'bg-emerald-500 hover:bg-emerald-600 active:bg-emerald-700 text-white'
                      : 'bg-slate-200 text-slate-600 hover:bg-slate-300/80'
                  }`}
                >
                  {pickingDir ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <FolderOpen className="w-4 h-4" />
                  )}
                  选择统一保存目录
                </button>

                {saveDir.isCustom && (
                  <button
                    type="button"
                    disabled={resettingDir}
                    onClick={handleResetSaveDir}
                    className="sm:w-auto min-h-[44px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-sm font-medium flex items-center justify-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                  >
                    {resettingDir ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <RotateCcw className="w-4 h-4" />
                    )}
                    恢复默认目录
                  </button>
                )}
              </div>

              {!canPickDirectory && (
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  提示：当前浏览器不支持直接授权本地文件夹（File System Access API），下载将交由浏览器默认目录处理；桌面端 Chrome / Edge 或 Android 客户端支持自定义统一保存目录。
                </p>
              )}
              {browserCanPickDir && (
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  桌面浏览器将在当前标签页会话内直接流式写入你选择的本地文件夹，大文件不占内存。
                </p>
              )}
            </div>

            {/* Toggles */}
            <div className="rounded-2xl border border-slate-200 bg-white divide-y divide-slate-100 overflow-hidden">
              {/* Toggle: 照片/视频直存系统相册 */}
              <button
                type="button"
                disabled={updatingOpts}
                onClick={handleToggleGallery}
                className="w-full px-4 py-3.5 min-h-[56px] flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition cursor-pointer disabled:opacity-60"
                role="switch"
                aria-checked={saveDir.saveMediaToGallery}
              >
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0 mt-0.5">
                    <ImageIcon className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-800">
                      照片/视频直存系统相册
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5 leading-relaxed">
                      {nativeAndroid
                        ? '开启后图片和视频会直接写入相册 Pictures/Movies；若希望全部统一保存到自定义文件夹，请关闭此项。'
                        : '仅对 Android 客户端生效：开启后图片和视频会直接写入系统相册 Pictures/Movies，关闭则全部存入自定义目录。'}
                    </p>
                  </div>
                </div>

                <span
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                    saveDir.saveMediaToGallery ? 'bg-emerald-500' : 'bg-slate-300'
                  }`}
                >
                  <span
                    className={`toggle-knob inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition-transform ${
                      saveDir.saveMediaToGallery ? 'translate-x-5.5' : 'translate-x-0.5'
                    }`}
                  />
                </span>
              </button>

              {/* Toggle: 按对话名称自动建子文件夹 */}
              <button
                type="button"
                disabled={updatingOpts}
                onClick={handleToggleSubfolder}
                className="w-full px-4 py-3.5 min-h-[56px] flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition cursor-pointer disabled:opacity-60"
                role="switch"
                aria-checked={saveDir.subfolderByConversation}
              >
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center shrink-0 mt-0.5">
                    <FolderTree className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-800">
                      按对话名称自动建子文件夹
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5 leading-relaxed">
                      开启后将在保存目录下自动按当前对话名称归类存放文件。
                    </p>
                  </div>
                </div>

                <span
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                    saveDir.subfolderByConversation ? 'bg-emerald-500' : 'bg-slate-300'
                  }`}
                >
                  <span
                    className={`toggle-knob inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition-transform ${
                      saveDir.subfolderByConversation ? 'translate-x-5.5' : 'translate-x-0.5'
                    }`}
                  />
                </span>
              </button>
            </div>
          </section>

          {/* Section 2: 外观与体验 */}
          <section className="space-y-2.5">
            <div className="text-xs font-semibold text-slate-700">外观与体验</div>
            <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
              <button
                type="button"
                onClick={onToggleDarkMode}
                className="w-full px-4 py-3.5 min-h-[56px] flex items-center justify-between gap-3 text-left hover:bg-slate-50 transition cursor-pointer"
                role="switch"
                aria-checked={darkMode}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center shrink-0">
                    {darkMode ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-slate-800">深色模式</div>
                    <div className="text-[11px] text-slate-500">
                      {darkMode ? '当前为深色界面，夜间浏览更护眼' : '当前为浅色界面'}
                    </div>
                  </div>
                </div>

                <span
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                    darkMode ? 'bg-emerald-500' : 'bg-slate-300'
                  }`}
                >
                  <span
                    className={`toggle-knob inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition-transform ${
                      darkMode ? 'translate-x-5.5' : 'translate-x-0.5'
                    }`}
                  />
                </span>
              </button>
            </div>
          </section>

          {/* Section 3: 设备连接快捷入口 */}
          {onOpenConnect && (
            <section className="space-y-2.5">
              <div className="text-xs font-semibold text-slate-700">设备连接快捷入口</div>
              <button
                type="button"
                onClick={handleOpenConnect}
                className="w-full px-4 py-3.5 min-h-[56px] rounded-2xl border border-slate-200 bg-white hover:bg-slate-50 flex items-center justify-between gap-3 text-left transition cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                    <Laptop className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-800">
                      连接与主机管理 / 切换电脑
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      {nativeApp
                        ? '自动发现局域网电脑、切换已保存主机或扫码配对'
                        : '查看本机扫码二维码、局域网地址与已信任设备'}
                    </div>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
              </button>
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
