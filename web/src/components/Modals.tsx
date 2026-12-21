import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Laptop,
  Loader2,
  Pencil,
  Plus,
  QrCode,
  Radar,
  RefreshCw,
  RotateCw,
  Shield,
  ShieldOff,
  Smartphone,
  Tablet,
  Trash2,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  api,
  findSavedHostByServerId,
  getFileUrl,
  getSavedHosts,
  getServerBaseUrl,
  getThumbUrl,
  isNativeApp,
  migrateHostUrl,
  removeSavedHost,
  switchActiveHost,
  upsertSavedHost,
  type SavedHost,
} from '../api';
import { useDownloadManager } from '../downloadManager';
import { discoverLanServers } from '../nativeBridge';
import type {
  Category,
  Conversation,
  DeviceInfo,
  DiscoveredServer,
  Message,
  ServerInfo,
  ServerStats,
} from '../types';
import {
  CATEGORY_COLORS,
  CONVERSATION_ICONS,
  copyToClipboard,
  formatFileSize,
  formatShortTime,
  isMobile,
} from '../utils';

/* ==================== 1. 连接与设备信任管理弹窗 ==================== */
export interface ConnectModalProps {
  open: boolean;
  devices: DeviceInfo[];
  currentDeviceId?: string;
  onClose: () => void;
  onNotify?: (msg: string) => void;
  onDevicesChanged: () => void;
  onSwitchToPairing?: () => void;
  onHostSwitched?: () => void;
  wsConnected?: boolean;
}

export const ConnectModal: React.FC<ConnectModalProps> = ({
  open,
  devices,
  currentDeviceId,
  onClose,
  onNotify,
  onDevicesChanged,
  onSwitchToPairing,
  onHostSwitched,
  wsConnected,
}) => {
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [stats, setStats] = useState<ServerStats | null>(null);
  const [selectedIp, setSelectedIp] = useState<string>('');
  const [loadingInfo, setLoadingInfo] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<'qr' | 'devices'>('qr');

  const [editingDeviceId, setEditingDeviceId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [savingDeviceId, setSavingDeviceId] = useState<string | null>(null);

  const [editingHostName, setEditingHostName] = useState(false);
  const [hostNameDraft, setHostNameDraft] = useState('');
  const [savingHostName, setSavingHostName] = useState(false);

  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [rotatingCode, setRotatingCode] = useState(false);
  const [togglingAuth, setTogglingAuth] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const [savedHosts, setSavedHosts] = useState<SavedHost[]>([]);
  const [discovering, setDiscovering] = useState(false);
  const [discoveredServers, setDiscoveredServers] = useState<DiscoveredServer[]>([]);
  const [hasDiscovered, setHasDiscovered] = useState(false);
  const [confirmRemoveHostUrl, setConfirmRemoveHostUrl] = useState<string | null>(null);

  const reqSeqRef = useRef(0);
  const nativeApp = isNativeApp();
  const mobile = isMobile();

  const notify = useCallback(
    (msg: string) => {
      onNotify?.(msg);
    },
    [onNotify]
  );

  const loadInfo = useCallback(
    async (explicitIp?: string, silentError = false) => {
      const seq = ++reqSeqRef.current;
      setLoadingInfo(true);
      setLoadError(null);
      try {
        const [infoRes, statsRes] = await Promise.allSettled([
          api.getServerInfo(explicitIp),
          api.getStats(),
        ]);
        if (seq !== reqSeqRef.current) return;

        if (infoRes.status === 'fulfilled') {
          const data = infoRes.value;
          const hasMatch =
            data.addresses.length === 0 ||
            data.addresses.some((a) => a.address === data.selectedIp);
          const validatedIp = hasMatch
            ? data.selectedIp
            : data.addresses[0]?.address || data.selectedIp;

          setInfo(data);
          setSelectedIp(validatedIp);
          setLoadError(null);

          if (statsRes.status === 'fulfilled') {
            setStats(statsRes.value);
          }
        } else {
          const reason = infoRes.reason;
          const msg =
            reason instanceof Error ? reason.message : '获取局域网信息失败';
          if (!explicitIp) {
            setInfo(null);
          }
          setLoadError(msg);
          if (!silentError) {
            notify(msg);
          }
        }
      } catch (err: unknown) {
        if (seq !== reqSeqRef.current) return;
        const msg = err instanceof Error ? err.message : '获取局域网信息失败';
        if (!explicitIp) {
          setInfo(null);
        }
        setLoadError(msg);
        if (!silentError) {
          notify(msg);
        }
      } finally {
        if (seq === reqSeqRef.current) {
          setLoadingInfo(false);
        }
      }
    },
    [notify]
  );

  // CRITICAL FIX #2: Never pass stale selectedIp on open; always fetch fresh addresses
  useEffect(() => {
    if (!open) return;
    setSavedHosts(getSavedHosts());
    setConfirmRevokeId(null);
    setConfirmRemoveHostUrl(null);
    setEditingDeviceId(null);
    setEditingHostName(false);
    setDiscoveredServers([]);
    setHasDiscovered(false);
    void loadInfo(undefined, true);
  }, [open, loadInfo]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const currentBaseUrl = getServerBaseUrl();

  const triggerHostSwitch = () => {
    onClose();
    if (onHostSwitched) {
      onHostSwitched();
    } else {
      window.location.reload();
    }
  };

  const handleIpChange = (ip: string) => {
    setSelectedIp(ip);
    void loadInfo(ip);
  };

  const handleRefreshAddresses = async () => {
    await loadInfo(undefined, false);
    notify('已刷新局域网地址');
  };

  const handleCopyUrl = async () => {
    if (!info?.baseUrl) return;
    try {
      const ok = await copyToClipboard(info.baseUrl);
      if (ok) {
        setCopiedUrl(true);
        notify('已复制局域网地址');
        window.setTimeout(() => setCopiedUrl(false), 1500);
      } else {
        notify('复制失败，请手动长按复制');
      }
    } catch {
      notify('复制失败，请手动长按复制');
    }
  };

  const handleToggleAuthMode = async () => {
    if (!info || togglingAuth) return;
    const nextMode = info.authMode === 'trusted' ? 'open' : 'trusted';
    setTogglingAuth(true);
    try {
      await api.updateSettings({ authMode: nextMode });
      await loadInfo(selectedIp || undefined, true);
      notify(
        nextMode === 'trusted'
          ? '已开启信任设备模式（首次需扫码或输入配对码）'
          : '已切换为开放局域网模式（同 Wi-Fi 直接进入）'
      );
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : '切换安全模式失败');
    } finally {
      setTogglingAuth(false);
    }
  };

  const handleRegenerateCode = async () => {
    if (rotatingCode) return;
    setRotatingCode(true);
    try {
      await api.updateSettings({ regeneratePairCode: true });
      await loadInfo(selectedIp || undefined, true);
      notify('已刷新 6 位配对码（已配对设备不受影响）');
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : '刷新配对码失败');
    } finally {
      setRotatingCode(false);
    }
  };

  const handleSaveHostName = async () => {
    const trimmed = hostNameDraft.trim();
    if (!trimmed || savingHostName) return;
    setSavingHostName(true);
    try {
      await api.updateSettings({ hostName: trimmed });
      setEditingHostName(false);
      await loadInfo(selectedIp || undefined, true);
      onDevicesChanged();
      notify('本机主机名已更新');
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : '更新主机名失败');
    } finally {
      setSavingHostName(false);
    }
  };

  const handleSaveDeviceName = async (id: string) => {
    const trimmed = editingName.trim();
    if (!trimmed || savingDeviceId) return;
    setSavingDeviceId(id);
    try {
      await api.renameDevice(id, trimmed);
      setEditingDeviceId(null);
      onDevicesChanged();
      await loadInfo(selectedIp || undefined, true);
      notify('设备名称已更新');
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : '重命名设备失败');
    } finally {
      setSavingDeviceId(null);
    }
  };

  const handleConfirmRevoke = async (dev: DeviceInfo) => {
    if (revokingId) return;
    setRevokingId(dev.id);
    try {
      await api.revokeDevice(dev.id);
      setConfirmRevokeId(null);
      onDevicesChanged();
      notify(`已移除设备「${dev.name}」`);
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : '移除设备失败');
    } finally {
      setRevokingId(null);
    }
  };

  const handleSwitchSavedHost = (host: SavedHost) => {
    try {
      switchActiveHost(host.url);
      notify(`正在切换至 ${host.hostName}`);
      triggerHostSwitch();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : '切换主机失败');
    }
  };

  const handleRemoveSavedHost = (host: SavedHost) => {
    try {
      removeSavedHost(host.url);
      setSavedHosts(getSavedHosts());
      setConfirmRemoveHostUrl(null);
      notify(`已移除主机「${host.hostName}」`);
      if (host.url === currentBaseUrl) {
        triggerHostSwitch();
      }
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : '移除主机失败');
    }
  };

  const handleDiscoverServers = async () => {
    if (discovering) return;
    setDiscovering(true);
    setHasDiscovered(true);
    try {
      const found = await discoverLanServers({ timeoutMs: 2500 });
      setDiscoveredServers(found);
      if (found.length === 0) {
        notify('暂未发现局域网内的 LanDrop 电脑，请确认处于同一 Wi-Fi');
      } else {
        notify(`已发现 ${found.length} 台局域网电脑`);
      }
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : '局域网扫描失败');
    } finally {
      setDiscovering(false);
    }
  };

  const handleConnectDiscovered = (server: DiscoveredServer) => {
    try {
      const existingById = server.serverId
        ? findSavedHostByServerId(server.serverId)
        : undefined;
      if (existingById && server.serverId) {
        migrateHostUrl(server.serverId, server.url, server.hostName);
        notify(`已更新「${server.hostName}」最新局域网地址并自动重连`);
      } else {
        const existingByUrl = savedHosts.find(
          (h) => h.url === server.url || h.knownUrls?.includes(server.url)
        );
        if (existingByUrl) {
          switchActiveHost(server.url);
          notify(`正在连接「${server.hostName}」`);
        } else {
          upsertSavedHost({
            url: server.url,
            hostName: server.hostName,
            serverId: server.serverId,
          });
          switchActiveHost(server.url);
          notify(`正在连接「${server.hostName}」`);
        }
      }
      triggerHostSwitch();
    } catch (err: unknown) {
      notify(err instanceof Error ? err.message : '连接发现的电脑失败');
    }
  };

  const handleOpenPairing = () => {
    if (onSwitchToPairing) {
      onClose();
      onSwitchToPairing();
    } else {
      sessionStorage.setItem('landrop_open_picker', '1');
      window.location.reload();
    }
  };

  const isCurrentOffline = !loadingInfo && !info;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="connect-modal-title"
    >
      <div
        className="w-full sm:max-w-lg bg-white rounded-t-3xl sm:rounded-3xl shadow-xl border border-slate-200 overflow-hidden flex flex-col max-h-[90dvh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-2 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3
                id="connect-modal-title"
                className="font-bold text-slate-900 text-base truncate"
              >
                局域网连接与设备管理
              </h3>
              {typeof wsConnected === 'boolean' && (
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold shrink-0 ${
                    wsConnected
                      ? 'bg-emerald-100 text-emerald-700'
                      : 'bg-amber-100 text-amber-800'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      wsConnected ? 'bg-emerald-500' : 'bg-amber-500'
                    }`}
                  />
                  {wsConnected ? '实时已连' : '连接中断'}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              手机连同一 Wi-Fi 扫码一次即可长期免密使用
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-w-[44px] min-h-[44px] rounded-xl hover:bg-slate-100 text-slate-500 flex items-center justify-center shrink-0 cursor-pointer"
            aria-label="关闭弹窗"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab 切换 */}
        <div className="px-5 pt-3 flex gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setTab('qr')}
            className={`flex-1 min-h-[44px] rounded-xl text-xs font-semibold transition cursor-pointer ${
              tab === 'qr'
                ? 'bg-emerald-500 text-white shadow-xs'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70'
            }`}
          >
            {nativeApp ? '连接与主机管理' : '扫码连接新设备'}
          </button>
          <button
            type="button"
            onClick={() => setTab('devices')}
            className={`flex-1 min-h-[44px] rounded-xl text-xs font-semibold transition cursor-pointer ${
              tab === 'devices'
                ? 'bg-emerald-500 text-white shadow-xs'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70'
            }`}
          >
            已信任设备 ({devices.length})
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto flex-1 safe-bottom">
          {tab === 'qr' && (
            <div className="space-y-4">
              {/* Loading state when no cached info yet */}
              {loadingInfo && !info && (
                <div className="p-5 rounded-2xl bg-slate-50 border border-slate-200/80 flex items-center justify-center gap-2.5 text-sm text-slate-600">
                  <Loader2 className="w-4 h-4 animate-spin text-emerald-500" />
                  正在获取主机局域网信息...
                </div>
              )}

              {/* CRITICAL FIX #1: Offline State Card (Never deadlocks!) */}
              {isCurrentOffline && (
                <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 space-y-3">
                  <div className="flex items-start gap-3">
                    <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                      <WifiOff className="w-5 h-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-bold text-amber-950">
                        当前电脑暂时无法连接
                      </div>
                      <p className="text-xs text-amber-800 mt-0.5 leading-relaxed">
                        可能切换了 Wi-Fi，或电脑局域网 IP 已变化。你可以尝试重试、自动发现局域网电脑，或切换其他已保存电脑。
                      </p>
                      {currentBaseUrl && (
                        <div className="text-[11px] font-mono text-amber-700/90 mt-1 truncate">
                          上次地址：{currentBaseUrl.replace(/^https?:\/\//i, '')}
                        </div>
                      )}
                      {loadError && (
                        <div className="text-[11px] text-amber-700/80 mt-0.5">
                          详情：{loadError}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={loadingInfo}
                      onClick={() => void loadInfo(undefined, false)}
                      className="flex-1 min-h-[44px] px-3.5 rounded-xl bg-white hover:bg-amber-100/70 border border-amber-300 text-amber-900 text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-4 h-4 ${loadingInfo ? 'animate-spin' : ''}`} />
                      重试连接
                    </button>
                    {nativeApp && (
                      <button
                        type="button"
                        disabled={discovering}
                        onClick={() => void handleDiscoverServers()}
                        className="flex-1 min-h-[44px] px-3.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        {discovering ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Radar className="w-4 h-4" />
                        )}
                        自动发现局域网电脑
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Server Info Section (when reachable) */}
              {info && (
                <>
                  {/* 网卡选择器 + 刷新局域网地址 */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-xs font-medium text-slate-500">
                        {info.addresses.length > 1
                          ? '选择本机 Wi-Fi 局域网地址'
                          : '本机局域网地址'}
                      </label>
                      <button
                        type="button"
                        disabled={loadingInfo}
                        onClick={() => void handleRefreshAddresses()}
                        className="min-h-[36px] px-2.5 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-700 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${loadingInfo ? 'animate-spin' : ''}`}
                        />
                        刷新局域网地址
                      </button>
                    </div>

                    {info.addresses.length > 1 && (
                      <select
                        value={selectedIp}
                        onChange={(e) => handleIpChange(e.target.value)}
                        className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 text-xs bg-slate-50 outline-none focus:border-emerald-500"
                      >
                        {info.addresses.map((a) => (
                          <option key={`${a.interface}-${a.address}`} value={a.address}>
                            {a.address} ({a.interface})
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  {/* 二维码卡片 */}
                  <div className="flex flex-col sm:flex-row items-center gap-5 bg-slate-50 rounded-2xl p-4 border border-slate-200/70">
                    <div className="bg-white p-2.5 rounded-2xl shadow-xs border border-slate-200/70 shrink-0">
                      <img
                        src={info.qrDataUrl}
                        alt="局域网扫码连接"
                        className="w-40 h-40 block"
                      />
                    </div>

                    <div className="flex-1 min-w-0 w-full space-y-3 text-center sm:text-left">
                      <div>
                        {editingHostName ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={hostNameDraft}
                              onChange={(e) => setHostNameDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void handleSaveHostName();
                                if (e.key === 'Escape') setEditingHostName(false);
                              }}
                              autoFocus={!mobile}
                              maxLength={40}
                              className="flex-1 min-h-[38px] px-2.5 text-xs rounded-xl border border-emerald-400 bg-white outline-none"
                            />
                            <button
                              type="button"
                              disabled={savingHostName || !hostNameDraft.trim()}
                              onClick={() => void handleSaveHostName()}
                              className="min-h-[38px] px-3 rounded-xl bg-emerald-500 text-white text-xs font-semibold disabled:opacity-50 cursor-pointer"
                            >
                              {savingHostName ? '保存中' : '保存'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingHostName(false)}
                              className="min-h-[38px] px-2.5 rounded-xl bg-slate-200 text-slate-700 text-xs cursor-pointer"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <div className="text-xs font-semibold text-slate-700 flex items-center justify-center sm:justify-start gap-1.5">
                            <Wifi className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                            <span className="truncate">本机设备：{info.hostName}</span>
                            {info.isHost && (
                              <button
                                type="button"
                                onClick={() => {
                                  setHostNameDraft(info.hostName);
                                  setEditingHostName(true);
                                }}
                                className="p-1 rounded-lg hover:bg-slate-200/70 text-slate-500 cursor-pointer"
                                title="修改主机名称"
                                aria-label="修改主机名称"
                              >
                                <Pencil className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        )}
                        <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
                          用手机相机或微信扫一扫，自动完成配对并永久记住本机，之后点开即可直连。
                        </p>
                      </div>

                      {/* 局域网地址 */}
                      <div className="flex items-center gap-1.5 bg-white pl-3 pr-1.5 py-1 rounded-xl border border-slate-200">
                        <span className="text-xs font-mono text-slate-700 truncate flex-1 text-left">
                          {info.baseUrl}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleCopyUrl()}
                          className="min-w-[36px] min-h-[36px] rounded-lg hover:bg-slate-100 text-slate-500 flex items-center justify-center shrink-0 cursor-pointer"
                          title="复制地址"
                          aria-label="复制地址"
                        >
                          {copiedUrl ? (
                            <Check className="w-4 h-4 text-emerald-600" />
                          ) : (
                            <Copy className="w-4 h-4" />
                          )}
                        </button>
                      </div>

                      {/* 配对码（仅电脑主机可见与刷新） */}
                      {info.isHost && info.authMode === 'trusted' && info.pairCode && (
                        <div className="flex items-center justify-between bg-emerald-50 border border-emerald-200/70 rounded-xl px-3 py-2">
                          <div className="text-left">
                            <div className="text-[10px] text-emerald-700">6 位配对码</div>
                            <div className="text-lg font-mono font-bold tracking-widest text-emerald-900">
                              {info.pairCode}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={rotatingCode}
                            onClick={() => void handleRegenerateCode()}
                            className="min-w-[40px] min-h-[40px] rounded-xl hover:bg-emerald-100 text-emerald-700 flex items-center justify-center disabled:opacity-50 cursor-pointer"
                            title="刷新配对码"
                            aria-label="刷新配对码"
                          >
                            <RefreshCw
                              className={`w-4 h-4 ${rotatingCode ? 'animate-spin' : ''}`}
                            />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* 本地存储统计 */}
                  {stats && (
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div className="p-2.5 rounded-2xl bg-slate-50 border border-slate-200/70">
                        <div className="text-sm font-bold text-slate-800">
                          {stats.conversationCount}
                        </div>
                        <div className="text-[11px] text-slate-400">对话数</div>
                      </div>
                      <div className="p-2.5 rounded-2xl bg-slate-50 border border-slate-200/70">
                        <div className="text-sm font-bold text-slate-800">
                          {stats.fileCount}
                        </div>
                        <div className="text-[11px] text-slate-400">已存文件</div>
                      </div>
                      <div className="p-2.5 rounded-2xl bg-slate-50 border border-slate-200/70">
                        <div className="text-sm font-bold text-emerald-700">
                          {formatFileSize(stats.totalBytes)}
                        </div>
                        <div className="text-[11px] text-slate-400">占用空间</div>
                      </div>
                    </div>
                  )}

                  {/* 安全模式开关 */}
                  <div className="flex items-center justify-between gap-3 p-3.5 rounded-2xl border border-slate-200 bg-white">
                    <div className="flex items-center gap-2.5 min-w-0">
                      {info.authMode === 'trusted' ? (
                        <Shield className="w-5 h-5 text-emerald-600 shrink-0" />
                      ) : (
                        <ShieldOff className="w-5 h-5 text-amber-500 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-800">
                          {info.authMode === 'trusted'
                            ? '信任设备模式（推荐）'
                            : '开放局域网模式'}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {info.authMode === 'trusted'
                            ? '新设备首次需扫码或输入配对码，通过后永久免密'
                            : '同一 Wi-Fi 下任意设备打开网址即可直接进入'}
                        </div>
                      </div>
                    </div>
                    {info.isHost && (
                      <button
                        type="button"
                        disabled={togglingAuth}
                        onClick={() => void handleToggleAuthMode()}
                        className="min-h-[40px] px-3.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-700 shrink-0 disabled:opacity-50 cursor-pointer"
                      >
                        {togglingAuth ? '切换中...' : '切换'}
                      </button>
                    )}
                  </div>
                </>
              )}

              {/* CRITICAL FIX #1 & #3: ALWAYS render Native App Host Management Panel even when info === null */}
              {nativeApp && (
                <div className="space-y-3 pt-3 border-t border-slate-100">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-bold text-slate-700">
                      我的电脑与局域网发现
                    </div>
                    <button
                      type="button"
                      disabled={discovering}
                      onClick={() => void handleDiscoverServers()}
                      className="min-h-[40px] px-3 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                    >
                      {discovering ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Radar className="w-3.5 h-3.5" />
                      )}
                      {discovering ? '正在扫描...' : '自动发现局域网电脑'}
                    </button>
                  </div>

                  {/* Discovered LAN servers */}
                  {hasDiscovered && (
                    <div className="space-y-1.5">
                      {discoveredServers.length > 0 ? (
                        discoveredServers.map((srv) => {
                          const matchedSaved = srv.serverId
                            ? findSavedHostByServerId(srv.serverId)
                            : savedHosts.find((h) => h.url === srv.url);
                          const isSameActive =
                            srv.url === currentBaseUrl && Boolean(info);
                          return (
                            <div
                              key={`${srv.serverId || srv.url}`}
                              className="px-3 py-2.5 rounded-2xl bg-emerald-50/70 border border-emerald-200/80 flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="text-xs font-semibold text-slate-800 flex items-center gap-1.5 truncate">
                                  <Laptop className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                  <span className="truncate">{srv.hostName}</span>
                                  {matchedSaved && (
                                    <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 text-[10px] font-medium shrink-0">
                                      已配对
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] font-mono text-slate-500 mt-0.5 truncate">
                                  {srv.url.replace(/^https?:\/\//i, '')}
                                </div>
                              </div>
                              <button
                                type="button"
                                disabled={isSameActive}
                                onClick={() => handleConnectDiscovered(srv)}
                                className={`min-h-[40px] px-3 rounded-xl text-xs font-semibold shrink-0 cursor-pointer ${
                                  isSameActive
                                    ? 'bg-emerald-100 text-emerald-700 cursor-default'
                                    : 'bg-emerald-500 hover:bg-emerald-600 text-white'
                                }`}
                              >
                                {isSameActive
                                  ? '当前已连'
                                  : matchedSaved
                                    ? '重连 / 切换'
                                    : '连接'}
                              </button>
                            </div>
                          );
                        })
                      ) : !discovering ? (
                        <div className="px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-500">
                          未扫描到同一局域网下的电脑，请检查电脑端 LanDrop 是否已启动，或使用下方扫码连接。
                        </div>
                      ) : null}
                    </div>
                  )}

                  {/* Saved Hosts List */}
                  {savedHosts.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-medium text-slate-500">
                        已保存的电脑（点击一键切换，免重新登录）
                      </div>
                      {savedHosts.map((h) => {
                        const isActive = h.url === currentBaseUrl;
                        const isConfirmRemove = confirmRemoveHostUrl === h.url;
                        return (
                          <div
                            key={h.url}
                            className={`px-3 py-2.5 rounded-2xl border flex items-center justify-between gap-2 ${
                              isActive
                                ? 'bg-slate-50 border-emerald-300'
                                : 'bg-white border-slate-200'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <Laptop className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                                <span className="text-xs font-semibold text-slate-800 truncate">
                                  {h.hostName}
                                </span>
                                {isActive && (
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0 ${
                                      info
                                        ? 'bg-emerald-100 text-emerald-700'
                                        : 'bg-amber-100 text-amber-800'
                                    }`}
                                  >
                                    {info ? '当前' : '当前离线'}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] font-mono text-slate-500 mt-0.5 truncate">
                                {h.url.replace(/^https?:\/\//i, '')}
                              </div>
                            </div>

                            {isConfirmRemove ? (
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => handleRemoveSavedHost(h)}
                                  className="min-h-[38px] px-2.5 rounded-xl bg-rose-500 hover:bg-rose-600 text-white text-xs font-semibold cursor-pointer"
                                >
                                  确认移除
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmRemoveHostUrl(null)}
                                  className="min-h-[38px] px-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 text-xs font-medium cursor-pointer"
                                >
                                  取消
                                </button>
                              </div>
                            ) : (
                              <div className="flex items-center gap-1 shrink-0">
                                {!isActive && (
                                  <button
                                    type="button"
                                    onClick={() => handleSwitchSavedHost(h)}
                                    className="min-h-[40px] px-3 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-semibold cursor-pointer"
                                  >
                                    切换
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => setConfirmRemoveHostUrl(h.url)}
                                  className="min-w-[40px] min-h-[40px] rounded-xl hover:bg-rose-50 text-slate-400 hover:text-rose-600 flex items-center justify-center cursor-pointer"
                                  title="移除此电脑记录"
                                  aria-label="移除此电脑记录"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Scan QR to connect new PC */}
                  <button
                    type="button"
                    onClick={handleOpenPairing}
                    className="w-full min-h-[44px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <QrCode className="w-4 h-4 text-emerald-600" />
                    扫码连接新电脑 / 手动输入地址
                  </button>
                </div>
              )}
            </div>
          )}

          {tab === 'devices' && (
            <div className="space-y-2.5">
              {devices.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  暂无已信任设备记录
                </div>
              ) : (
                devices.map((dev) => {
                  const isEditing = editingDeviceId === dev.id;
                  const isCurrent = dev.id === currentDeviceId;
                  const isConfirmRevoke = confirmRevokeId === dev.id;
                  const isHostDevice = Boolean(dev.is_host || dev.isHost);

                  return (
                    <div
                      key={dev.id}
                      className="p-3 rounded-2xl border border-slate-200/80 bg-slate-50/70 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <div className="relative w-10 h-10 rounded-xl bg-white border border-slate-200 flex items-center justify-center text-slate-600 shrink-0">
                            {dev.type === 'phone' ? (
                              <Smartphone className="w-5 h-5" />
                            ) : dev.type === 'tablet' ? (
                              <Tablet className="w-5 h-5" />
                            ) : (
                              <Laptop className="w-5 h-5" />
                            )}
                            <span
                              className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-white ${
                                dev.online ? 'bg-emerald-500' : 'bg-slate-300'
                              }`}
                            />
                          </div>

                          <div className="min-w-0 flex-1">
                            {isEditing ? (
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  value={editingName}
                                  onChange={(e) => setEditingName(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') void handleSaveDeviceName(dev.id);
                                    if (e.key === 'Escape') setEditingDeviceId(null);
                                  }}
                                  autoFocus={!mobile}
                                  maxLength={40}
                                  className="w-full min-h-[38px] px-2.5 text-xs rounded-xl border border-emerald-400 bg-white outline-none"
                                />
                                <button
                                  type="button"
                                  disabled={savingDeviceId === dev.id || !editingName.trim()}
                                  onClick={() => void handleSaveDeviceName(dev.id)}
                                  className="min-h-[38px] px-3 rounded-xl bg-emerald-500 text-white text-xs font-semibold shrink-0 disabled:opacity-50 cursor-pointer"
                                >
                                  {savingDeviceId === dev.id ? '保存中' : '保存'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingDeviceId(null)}
                                  className="min-h-[38px] px-2.5 rounded-xl bg-slate-200 text-slate-700 text-xs shrink-0 cursor-pointer"
                                >
                                  取消
                                </button>
                              </div>
                            ) : (
                              <div className="flex items-center gap-1.5">
                                <span className="text-sm font-semibold text-slate-800 truncate">
                                  {dev.name}
                                </span>
                                {isHostDevice && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 font-medium shrink-0">
                                    本机主机
                                  </span>
                                )}
                                {isCurrent && !isHostDevice && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 font-medium shrink-0">
                                    当前设备
                                  </span>
                                )}
                              </div>
                            )}
                            <div className="text-[11px] text-slate-400 mt-0.5">
                              {dev.online
                                ? '在线'
                                : `上次活跃 ${formatShortTime(dev.last_seen_at)}`}
                              {dev.ip ? ` · ${dev.ip}` : ''}
                            </div>
                          </div>
                        </div>

                        {!isEditing && !isConfirmRevoke && (
                          <div className="flex items-center gap-1 shrink-0">
                            {(info?.isHost || isCurrent) && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingDeviceId(dev.id);
                                  setEditingName(dev.name);
                                  setConfirmRevokeId(null);
                                }}
                                className="min-w-[40px] min-h-[40px] rounded-xl hover:bg-white text-slate-500 hover:text-slate-800 flex items-center justify-center cursor-pointer"
                                title="重命名设备"
                                aria-label="重命名设备"
                              >
                                <Pencil className="w-4 h-4" />
                              </button>
                            )}
                            {info?.isHost && !isHostDevice && (
                              <button
                                type="button"
                                onClick={() => {
                                  setConfirmRevokeId(dev.id);
                                  setEditingDeviceId(null);
                                }}
                                className="min-w-[40px] min-h-[40px] rounded-xl hover:bg-rose-50 text-slate-400 hover:text-rose-600 flex items-center justify-center cursor-pointer"
                                title="移除信任"
                                aria-label="移除信任"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Inline two-step revoke confirmation (no window.confirm) */}
                      {isConfirmRevoke && (
                        <div className="pt-2 border-t border-slate-200/80 flex items-center justify-between gap-2">
                          <span className="text-xs text-rose-600 leading-snug">
                            移除「{dev.name}」的信任授权？之后需重新扫码。
                          </span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={revokingId === dev.id}
                              onClick={() => setConfirmRevokeId(null)}
                              className="min-h-[38px] px-3 rounded-xl bg-white border border-slate-200 text-slate-600 text-xs font-medium cursor-pointer"
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              disabled={revokingId === dev.id}
                              onClick={() => void handleConfirmRevoke(dev)}
                              className="min-h-[38px] px-3 rounded-xl bg-rose-500 hover:bg-rose-600 text-white text-xs font-semibold flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                            >
                              {revokingId === dev.id && (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              )}
                              确认移除
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

/* ==================== 2. 新建/编辑对话弹窗 ==================== */
export interface ConversationModalProps {
  open: boolean;
  editing: Conversation | null;
  categories: Category[];
  defaultCategoryId?: string | null;
  onClose: () => void;
  onSave: (payload: {
    name: string;
    icon: string;
    categoryId: string | null;
    description: string;
    pinned: boolean;
  }) => Promise<void>;
}

export const ConversationModal: React.FC<ConversationModalProps> = ({
  open,
  editing,
  categories,
  defaultCategoryId,
  onClose,
  onSave,
}) => {
  const [name, setName] = useState('');
  const [icon, setIcon] = useState('💬');
  const [categoryId, setCategoryId] = useState<string>('');
  const [description, setDescription] = useState('');
  const [pinned, setPinned] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const mobile = isMobile();

  useEffect(() => {
    if (open) {
      setErrorMsg(null);
      setSaving(false);
      if (editing) {
        setName(editing.name);
        setIcon(editing.icon || '💬');
        setCategoryId(editing.category_id || '');
        setDescription(editing.description || '');
        setPinned(Boolean(editing.pinned));
      } else {
        setName('');
        setIcon('💬');
        setCategoryId(
          defaultCategoryId && defaultCategoryId !== 'all' ? defaultCategoryId : ''
        );
        setDescription('');
        setPinned(false);
      }
    }
  }, [open, editing, defaultCategoryId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, saving, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || saving) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      await onSave({
        name: name.trim(),
        icon,
        categoryId: categoryId || null,
        description: description.trim(),
        pinned,
      });
      onClose();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : '保存对话失败，请重试');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={() => {
        if (!saving) onClose();
      }}
      role="dialog"
      aria-modal="true"
    >
      <form
        onSubmit={handleSubmit}
        className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl shadow-xl border border-slate-200 overflow-hidden flex flex-col max-h-[90dvh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between shrink-0">
          <h3 className="font-bold text-slate-900 text-base">
            {editing ? '编辑对话设置' : '新建传输对话'}
          </h3>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="min-w-[44px] min-h-[44px] rounded-xl hover:bg-slate-100 text-slate-500 flex items-center justify-center disabled:opacity-40 cursor-pointer"
            aria-label="关闭"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto flex-1">
          {errorMsg && (
            <div className="px-3 py-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-600 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1.5">
              选择图标
            </label>
            <div className="grid grid-cols-8 gap-1.5">
              {CONVERSATION_ICONS.map((em) => (
                <button
                  type="button"
                  key={em}
                  onClick={() => setIcon(em)}
                  className={`h-10 rounded-xl text-lg flex items-center justify-center transition cursor-pointer ${
                    icon === em
                      ? 'bg-emerald-100 ring-2 ring-emerald-500'
                      : 'bg-slate-50 hover:bg-slate-100'
                  }`}
                >
                  {em}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1.5">
              对话名称
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：报销发票、旅行照片、项目资料"
              maxLength={40}
              required
              autoFocus={!mobile}
              className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-emerald-500 outline-none text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1.5">
              所属分类
            </label>
            <select
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-emerald-500 outline-none text-sm"
            >
              <option value="">未分类</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1.5">
              备注说明（可选）
            </label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="简要描述这个对话用来传什么"
              maxLength={100}
              className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-emerald-500 outline-none text-sm"
            />
          </div>

          <label className="min-h-[44px] flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={pinned}
              onChange={(e) => setPinned(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 text-emerald-500 focus:ring-emerald-500"
            />
            置顶此对话到列表顶部
          </label>
        </div>

        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-100 flex justify-end gap-2.5 shrink-0 safe-bottom">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="min-h-[44px] px-4 rounded-xl text-sm font-medium text-slate-600 hover:bg-slate-200/60 disabled:opacity-50 cursor-pointer"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={saving || !name.trim()}
            className="min-h-[44px] px-5 rounded-xl bg-emerald-500 hover:bg-emerald-600 disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            {saving ? '保存中...' : editing ? '保存修改' : '立即创建'}
          </button>
        </div>
      </form>
    </div>
  );
};

/* ==================== 3. 分类管理弹窗 ==================== */
export interface CategoryModalProps {
  open: boolean;
  categories: Category[];
  onClose: () => void;
  onCreate: (name: string, color: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

export const CategoryModal: React.FC<CategoryModalProps> = ({
  open,
  categories,
  onClose,
  onCreate,
  onDelete,
}) => {
  const [name, setName] = useState('');
  const [color, setColor] = useState(CATEGORY_COLORS[0]);
  const [creating, setCreating] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setErrorMsg(null);
      setCreating(false);
      setDeletingId(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || creating) return;
    setCreating(true);
    setErrorMsg(null);
    try {
      await onCreate(name.trim(), color);
      setName('');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : '创建分类失败，请重试');
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (deletingId) return;
    setDeletingId(id);
    setErrorMsg(null);
    try {
      await onDelete(id);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : '删除分类失败，请重试');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl shadow-xl border border-slate-200 overflow-hidden flex flex-col max-h-[90dvh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between shrink-0">
          <h3 className="font-bold text-slate-900 text-base">管理对话分类</h3>
          <button
            type="button"
            onClick={onClose}
            className="min-w-[44px] min-h-[44px] rounded-xl hover:bg-slate-100 text-slate-500 flex items-center justify-center cursor-pointer"
            aria-label="关闭"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto flex-1 safe-bottom">
          {errorMsg && (
            <div className="px-3 py-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-600 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          <form onSubmit={handleAdd} className="space-y-3">
            <div className="flex gap-2">
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="输入新分类名称（如：学习资料）"
                maxLength={20}
                className="flex-1 min-h-[44px] px-3.5 py-2 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 outline-none text-sm"
              />
              <button
                type="submit"
                disabled={creating || !name.trim()}
                className="min-h-[44px] px-4 rounded-xl bg-emerald-500 hover:bg-emerald-600 disabled:opacity-40 text-white text-sm font-semibold flex items-center gap-1 shrink-0 cursor-pointer"
              >
                {creating ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Plus className="w-4 h-4" />
                )}
                添加
              </button>
            </div>
            <div className="flex items-center flex-wrap gap-2.5">
              <span className="text-xs text-slate-500">标签色：</span>
              {CATEGORY_COLORS.map((c) => (
                <button
                  type="button"
                  key={c}
                  onClick={() => setColor(c)}
                  className={`w-7 h-7 rounded-full transition cursor-pointer ${
                    color === c ? 'ring-2 ring-offset-2 ring-slate-800 scale-110' : ''
                  }`}
                  style={{ backgroundColor: c }}
                  aria-label={`选择颜色 ${c}`}
                />
              ))}
            </div>
          </form>

          <div className="space-y-1.5 max-h-64 overflow-y-auto pt-3 border-t border-slate-100">
            {categories.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-400">
                暂无自定义分类
              </div>
            ) : (
              categories.map((cat) => (
                <div
                  key={cat.id}
                  className="flex items-center justify-between px-3.5 py-2 min-h-[48px] rounded-xl bg-slate-50"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="w-3 h-3 rounded-full shrink-0"
                      style={{ backgroundColor: cat.color }}
                    />
                    <span className="text-sm font-medium text-slate-800 truncate">
                      {cat.name}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={deletingId === cat.id}
                    onClick={() => void handleDelete(cat.id)}
                    className="min-w-[40px] min-h-[40px] rounded-xl hover:bg-rose-50 text-slate-400 hover:text-rose-600 flex items-center justify-center disabled:opacity-40 cursor-pointer"
                    title="删除分类（不会删除其中的对话）"
                    aria-label={`删除分类 ${cat.name}`}
                  >
                    {deletingId === cat.id ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Trash2 className="w-4 h-4" />
                    )}
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

/* ==================== 4. 转发消息弹窗 ==================== */
export interface ForwardModalProps {
  message: Message | null;
  conversations: Conversation[];
  onClose: () => void;
  onForward: (targetConversationId: string) => Promise<void>;
}

export const ForwardModal: React.FC<ForwardModalProps> = ({
  message,
  conversations,
  onClose,
  onForward,
}) => {
  const [forwardingId, setForwardingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (message) {
      setForwardingId(null);
      setErrorMsg(null);
    }
  }, [message]);

  useEffect(() => {
    if (!message) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !forwardingId) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [message, forwardingId, onClose]);

  if (!message) return null;

  const targets = conversations.filter((c) => c.id !== message.conversation_id);

  const handleSelectTarget = async (targetId: string) => {
    if (forwardingId) return;
    setForwardingId(targetId);
    setErrorMsg(null);
    try {
      await onForward(targetId);
      onClose();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : '转发失败，请重试');
    } finally {
      setForwardingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={() => {
        if (!forwardingId) onClose();
      }}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="w-full sm:max-w-sm bg-white rounded-t-3xl sm:rounded-3xl shadow-xl border border-slate-200 overflow-hidden flex flex-col max-h-[90dvh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between shrink-0">
          <h3 className="font-bold text-slate-900 text-base">转发到其他对话</h3>
          <button
            type="button"
            disabled={Boolean(forwardingId)}
            onClick={onClose}
            className="min-w-[44px] min-h-[44px] rounded-xl hover:bg-slate-100 text-slate-500 flex items-center justify-center disabled:opacity-40 cursor-pointer"
            aria-label="关闭"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-3 overflow-y-auto flex-1 space-y-1.5 safe-bottom">
          {errorMsg && (
            <div className="mx-1 mb-2 px-3 py-2 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-600 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {targets.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400">
              暂无其他可转发的对话，请先新建一个对话
            </div>
          ) : (
            targets.map((c) => {
              const isBusy = forwardingId === c.id;
              return (
                <button
                  type="button"
                  key={c.id}
                  disabled={Boolean(forwardingId)}
                  onClick={() => void handleSelectTarget(c.id)}
                  className="w-full min-h-[52px] flex items-center gap-3 px-3.5 py-2.5 rounded-2xl hover:bg-emerald-50 text-left transition disabled:opacity-50 cursor-pointer"
                >
                  <span className="text-xl shrink-0">{c.icon || '💬'}</span>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-slate-800 truncate">
                      {c.name}
                    </div>
                    {c.category_name && (
                      <div className="text-[11px] text-slate-400 truncate">
                        {c.category_name}
                      </div>
                    )}
                  </div>
                  {isBusy && (
                    <Loader2 className="w-4 h-4 animate-spin text-emerald-500 shrink-0" />
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};

/* ==================== 5. 原图全屏灯箱（渐进加载 + 完整手势 + 统一离线下载） ==================== */
export interface LightboxModalProps {
  images: Message[];
  activeId: string | null;
  onChange: (id: string | null) => void;
  conversationName?: string;
  onToast?: (msg: string) => void;
}

const MIN_SCALE = 1;
const MAX_SCALE = 4;
const DOUBLE_TAP_SCALE = 2.5;
const DISMISS_THRESHOLD_PX = 90;
const SWIPE_NAV_THRESHOLD_PX = 60;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export const LightboxModal: React.FC<LightboxModalProps> = ({
  images,
  activeId,
  onChange,
  conversationName,
  onToast,
}) => {
  const index = images.findIndex((m) => m.id === activeId);
  const current = index >= 0 ? images[index] : null;

  const {
    tasks,
    downloadMessage,
    cancelDownload,
    openDownloaded,
    retryDownload,
  } = useDownloadManager();

  // Progressive thumb -> HD load states
  const [hdLoadedId, setHdLoadedId] = useState<string | null>(null);
  const [hdErrorId, setHdErrorId] = useState<string | null>(null);
  const [thumbErrorId, setThumbErrorId] = useState<string | null>(null);

  // Transform & gesture state
  const [scale, setScale] = useState(1);
  const [translate, setTranslate] = useState({ x: 0, y: 0 });
  const [swipeOffsetX, setSwipeOffsetX] = useState(0);
  const [dragDismissY, setDragDismissY] = useState(0);
  const [isInteracting, setIsInteracting] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);

  // Touch tracking refs (zero re-render overhead during computation)
  const scaleRef = useRef(scale);
  const translateRef = useRef(translate);
  scaleRef.current = scale;
  translateRef.current = translate;

  const gestureRef = useRef<{
    mode: 'none' | 'pinch' | 'pan' | 'swipe-x' | 'dismiss-y';
    startX: number;
    startY: number;
    startTx: number;
    startTy: number;
    startDist: number;
    startScale: number;
    moved: boolean;
    lastDx: number;
    lastDy: number;
  }>({
    mode: 'none',
    startX: 0,
    startY: 0,
    startTx: 0,
    startTy: 0,
    startDist: 0,
    startScale: 1,
    moved: false,
    lastDx: 0,
    lastDy: 0,
  });

  const lastTapRef = useRef<{ time: number; x: number; y: number }>({
    time: 0,
    x: 0,
    y: 0,
  });

  // Reset transform whenever active image changes
  useEffect(() => {
    setScale(1);
    setTranslate({ x: 0, y: 0 });
    setSwipeOffsetX(0);
    setDragDismissY(0);
    setIsInteracting(false);
    setHdErrorId(null);
    setThumbErrorId(null);
  }, [current?.id]);

  // Keyboard navigation
  useEffect(() => {
    if (!current) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onChange(null);
      if (e.key === 'ArrowLeft' && index > 0) onChange(images[index - 1].id);
      if (e.key === 'ArrowRight' && index < images.length - 1) {
        onChange(images[index + 1].id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current, index, images, onChange]);

  const clampTranslate = useCallback((tx: number, ty: number, targetScale: number) => {
    if (targetScale <= 1) return { x: 0, y: 0 };
    const rect = stageRef.current?.getBoundingClientRect();
    const w = rect?.width || window.innerWidth;
    const h = rect?.height || window.innerHeight;
    const maxX = (w * (targetScale - 1)) / 2;
    const maxY = (h * (targetScale - 1)) / 2;
    return {
      x: clamp(tx, -maxX, maxX),
      y: clamp(ty, -maxY, maxY),
    };
  }, []);

  const toggleDoubleTapZoom = useCallback(
    (clientX: number, clientY: number) => {
      if (scaleRef.current > 1.05) {
        setScale(1);
        setTranslate({ x: 0, y: 0 });
        return;
      }
      const rect = stageRef.current?.getBoundingClientRect();
      const cx = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
      const cy = rect ? rect.top + rect.height / 2 : window.innerHeight / 2;
      const targetScale = DOUBLE_TAP_SCALE;
      const dx = (cx - clientX) * (targetScale - 1) * 0.7;
      const dy = (cy - clientY) * (targetScale - 1) * 0.7;
      setScale(targetScale);
      setTranslate(clampTranslate(dx, dy, targetScale));
    },
    [clampTranslate]
  );

  if (!current) return null;

  const dlTask = tasks[current.id];
  const isHdLoaded = hdLoadedId === current.id;
  const isHdError = hdErrorId === current.id;
  const isThumbError = thumbErrorId === current.id;

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    const touches = e.touches;
    if (touches.length === 2) {
      const dist = Math.hypot(
        touches[1].clientX - touches[0].clientX,
        touches[1].clientY - touches[0].clientY
      );
      gestureRef.current = {
        mode: 'pinch',
        startX: (touches[0].clientX + touches[1].clientX) / 2,
        startY: (touches[0].clientY + touches[1].clientY) / 2,
        startTx: translateRef.current.x,
        startTy: translateRef.current.y,
        startDist: Math.max(dist, 1),
        startScale: scaleRef.current,
        moved: true,
        lastDx: 0,
        lastDy: 0,
      };
      setIsInteracting(true);
      setSwipeOffsetX(0);
      setDragDismissY(0);
      return;
    }

    if (touches.length === 1) {
      const t = touches[0];
      gestureRef.current = {
        mode: scaleRef.current > 1.02 ? 'pan' : 'none',
        startX: t.clientX,
        startY: t.clientY,
        startTx: translateRef.current.x,
        startTy: translateRef.current.y,
        startDist: 0,
        startScale: scaleRef.current,
        moved: false,
        lastDx: 0,
        lastDy: 0,
      };
      setIsInteracting(true);
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const touches = e.touches;
    const g = gestureRef.current;

    if (touches.length === 2 && g.mode === 'pinch') {
      const dist = Math.hypot(
        touches[1].clientX - touches[0].clientX,
        touches[1].clientY - touches[0].clientY
      );
      const nextScale = clamp((g.startScale * dist) / g.startDist, MIN_SCALE, MAX_SCALE);
      const midX = (touches[0].clientX + touches[1].clientX) / 2;
      const midY = (touches[0].clientY + touches[1].clientY) / 2;
      const nextTx = g.startTx + (midX - g.startX);
      const nextTy = g.startTy + (midY - g.startY);
      setScale(nextScale);
      setTranslate(clampTranslate(nextTx, nextTy, nextScale));
      return;
    }

    if (touches.length !== 1) return;
    const t = touches[0];
    const dx = t.clientX - g.startX;
    const dy = t.clientY - g.startY;
    g.lastDx = dx;
    g.lastDy = dy;

    if (Math.abs(dx) > 8 || Math.abs(dy) > 8) {
      g.moved = true;
    }

    if (g.mode === 'pan') {
      setTranslate(clampTranslate(g.startTx + dx, g.startTy + dy, scaleRef.current));
      return;
    }

    if (g.mode === 'none' && (Math.abs(dx) > 12 || Math.abs(dy) > 12)) {
      if (Math.abs(dx) >= Math.abs(dy)) {
        g.mode = 'swipe-x';
      } else if (dy > 0) {
        g.mode = 'dismiss-y';
      }
    }

    if (g.mode === 'swipe-x') {
      // Soft resistance at first/last edges
      const atEdge = (dx > 0 && index === 0) || (dx < 0 && index === images.length - 1);
      setSwipeOffsetX(atEdge ? dx * 0.3 : dx);
    } else if (g.mode === 'dismiss-y') {
      setDragDismissY(Math.max(0, dy));
    }
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const g = gestureRef.current;

    // Transition from 2-finger pinch down to 1 finger remaining
    if (e.touches.length === 1) {
      const t = e.touches[0];
      gestureRef.current = {
        mode: scaleRef.current > 1.02 ? 'pan' : 'none',
        startX: t.clientX,
        startY: t.clientY,
        startTx: translateRef.current.x,
        startTy: translateRef.current.y,
        startDist: 0,
        startScale: scaleRef.current,
        moved: true,
        lastDx: 0,
        lastDy: 0,
      };
      return;
    }

    setIsInteracting(false);

    if (g.mode === 'pinch') {
      if (scaleRef.current < 1.08) {
        setScale(1);
        setTranslate({ x: 0, y: 0 });
      }
      g.mode = 'none';
      return;
    }

    if (g.mode === 'dismiss-y') {
      if (g.lastDy > DISMISS_THRESHOLD_PX) {
        onChange(null);
      } else {
        setDragDismissY(0);
      }
      g.mode = 'none';
      return;
    }

    if (g.mode === 'swipe-x') {
      if (g.lastDx < -SWIPE_NAV_THRESHOLD_PX && index < images.length - 1) {
        onChange(images[index + 1].id);
      } else if (g.lastDx > SWIPE_NAV_THRESHOLD_PX && index > 0) {
        onChange(images[index - 1].id);
      }
      setSwipeOffsetX(0);
      g.mode = 'none';
      return;
    }

    // Double-tap detection on stationary single tap
    if (!g.moved && e.changedTouches.length === 1) {
      const now = Date.now();
      const ct = e.changedTouches[0];
      const prev = lastTapRef.current;
      const dt = now - prev.time;
      const dist = Math.hypot(ct.clientX - prev.x, ct.clientY - prev.y);
      if (dt > 0 && dt < 300 && dist < 32) {
        toggleDoubleTapZoom(ct.clientX, ct.clientY);
        lastTapRef.current = { time: 0, x: 0, y: 0 };
      } else {
        lastTapRef.current = { time: now, x: ct.clientX, y: ct.clientY };
      }
    }

    g.mode = 'none';
  };

  const handleDownloadAction = async () => {
    if (dlTask && (dlTask.status === 'downloading' || dlTask.status === 'queued')) {
      await cancelDownload(dlTask.id);
      onToast?.('已取消下载');
      return;
    }
    if (dlTask && dlTask.status === 'completed') {
      const ok = await openDownloaded(dlTask.id);
      if (!ok) {
        onToast?.(
          dlTask.displayPath
            ? `已保存至：${dlTask.displayPath}`
            : '无法直接打开文件，请前往相册或文件管理器查看'
        );
      }
      return;
    }
    if (dlTask && dlTask.status === 'failed') {
      await retryDownload(dlTask.id);
      onToast?.('正在重新下载原图');
      return;
    }
    await downloadMessage(current, conversationName);
    onToast?.('已开始下载原图');
  };

  const dismissOpacity = clamp(1 - dragDismissY / 320, 0.25, 1);
  const dismissScale = clamp(1 - dragDismissY / 900, 0.85, 1);
  const effectiveX = scale > 1 ? translate.x : swipeOffsetX;
  const effectiveY = scale > 1 ? translate.y : dragDismissY;
  const effectiveScale = scale > 1 ? scale : dismissScale;

  const isDownloading =
    dlTask?.status === 'downloading' || dlTask?.status === 'queued';
  const isCompleted = dlTask?.status === 'completed';
  const isFailed = dlTask?.status === 'failed';

  return (
    <div
      className="fixed inset-0 z-[60] flex flex-col items-center justify-center overflow-hidden select-none"
      style={{ backgroundColor: `rgba(0, 0, 0, ${0.94 * dismissOpacity})` }}
      onClick={() => {
        if (scale <= 1.05) onChange(null);
      }}
      role="dialog"
      aria-modal="true"
      aria-label="原图预览"
    >
      {/* Top Bar with safe-top & dark gradient scrim */}
      <div
        className="safe-top absolute top-0 inset-x-0 z-20 px-4 pt-3 pb-8 bg-gradient-to-b from-black/80 via-black/45 to-transparent flex items-center justify-between gap-2 text-white pointer-events-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0 flex-1">
          <div className="text-xs sm:text-sm font-medium truncate">
            {current.file_name || '图片'}
          </div>
          <div className="text-[11px] text-white/70 mt-0.5 flex items-center gap-1.5">
            <span>{formatFileSize(current.file_size)}</span>
            <span>·</span>
            <span>
              {index + 1} / {images.length}
            </span>
            {scale > 1.05 && (
              <>
                <span>·</span>
                <span>{Math.round(scale * 100)}%</span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Unified Download Manager button */}
          <button
            type="button"
            onClick={() => void handleDownloadAction()}
            className={`min-h-[44px] px-3.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 backdrop-blur-xs transition cursor-pointer ${
              isDownloading
                ? 'bg-emerald-500/90 hover:bg-emerald-600 text-white'
                : isCompleted
                  ? 'bg-emerald-500/85 hover:bg-emerald-600 text-white'
                  : isFailed
                    ? 'bg-rose-500/85 hover:bg-rose-600 text-white'
                    : 'bg-white/15 hover:bg-white/25 text-white'
            }`}
          >
            {isDownloading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>{dlTask?.percent ?? 0}% · 取消</span>
              </>
            ) : isCompleted ? (
              <>
                <ExternalLink className="w-4 h-4" />
                <span>打开</span>
              </>
            ) : isFailed ? (
              <>
                <RotateCw className="w-4 h-4" />
                <span>重试</span>
              </>
            ) : (
              <>
                <Download className="w-4 h-4" />
                <span>下载原图</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => onChange(null)}
            className="min-w-[44px] min-h-[44px] rounded-xl bg-white/15 hover:bg-white/25 flex items-center justify-center cursor-pointer"
            aria-label="关闭原图"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Desktop Side Arrows (hidden on narrow mobile where swipe works) */}
      {index > 0 && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onChange(images[index - 1].id);
          }}
          className="hidden sm:flex absolute left-4 top-1/2 -translate-y-1/2 z-20 w-11 h-11 rounded-full bg-black/45 hover:bg-black/65 border border-white/15 text-white items-center justify-center cursor-pointer"
          aria-label="上一张"
        >
          <ChevronLeft className="w-6 h-6" />
        </button>
      )}

      {index < images.length - 1 && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onChange(images[index + 1].id);
          }}
          className="hidden sm:flex absolute right-4 top-1/2 -translate-y-1/2 z-20 w-11 h-11 rounded-full bg-black/45 hover:bg-black/65 border border-white/15 text-white items-center justify-center cursor-pointer"
          aria-label="下一张"
        >
          <ChevronRight className="w-6 h-6" />
        </button>
      )}

      {/* Interactive Image Stage (Thumb -> HD progressive + full touch gestures) */}
      <div
        ref={stageRef}
        className="relative w-full h-full flex items-center justify-center touch-none overflow-hidden"
        onClick={(e) => {
          if (e.target === e.currentTarget && scale <= 1.05) {
            onChange(null);
          } else {
            e.stopPropagation();
          }
        }}
        onDoubleClick={(e) => toggleDoubleTapZoom(e.clientX, e.clientY)}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={() => {
          setIsInteracting(false);
          setSwipeOffsetX(0);
          setDragDismissY(0);
        }}
      >
        <div
          className={`relative flex items-center justify-center max-h-[86dvh] max-w-[96vw] will-change-transform ${
            isInteracting ? '' : 'transition-transform duration-200 ease-out'
          }`}
          style={{
            transform: `translate3d(${effectiveX}px, ${effectiveY}px, 0) scale(${effectiveScale})`,
          }}
        >
          {/* Instant Thumbnail underneath (zero blank flash) */}
          {!isThumbError && !isHdLoaded && (
            <img
              src={getThumbUrl(current.id)}
              alt=""
              draggable={false}
              onError={() => setThumbErrorId(current.id)}
              className="max-h-[86dvh] max-w-[96vw] object-contain rounded-lg select-none pointer-events-none"
            />
          )}

          {/* Full Resolution HD Image */}
          <img
            key={current.id}
            src={getFileUrl(current.id)}
            alt={current.file_name || ''}
            decoding="async"
            draggable={false}
            onLoad={() => setHdLoadedId(current.id)}
            onError={() => setHdErrorId(current.id)}
            className={`max-h-[86dvh] max-w-[96vw] object-contain rounded-lg select-none transition-opacity duration-200 ${
              isHdLoaded
                ? 'opacity-100 relative'
                : 'opacity-0 absolute inset-0 m-auto'
            }`}
          />
        </div>

        {/* Subtle HD Loading Pill */}
        {!isHdLoaded && !isHdError && (
          <div className="absolute bottom-20 left-1/2 -translate-x-1/2 z-20 px-3 py-1.5 rounded-full bg-black/60 border border-white/15 text-white/90 text-[11px] flex items-center gap-1.5 pointer-events-none">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />
            正在加载原图...
          </div>
        )}

        {isHdError && (
          <div className="absolute bottom-20 left-1/2 -translate-x-1/2 z-20 px-3.5 py-2 rounded-xl bg-rose-600/90 text-white text-xs flex items-center gap-1.5">
            <AlertCircle className="w-4 h-4 shrink-0" />
            原图加载失败，请检查网络连接
          </div>
        )}
      </div>

      {/* Bottom Scrim: Caption / Saved Path / Gesture Hint */}
      {(current.content || dlTask?.displayPath || scale > 1.05) && (
        <div
          className="safe-bottom absolute bottom-0 inset-x-0 z-20 px-5 pt-8 pb-4 bg-gradient-to-t from-black/80 via-black/45 to-transparent text-white pointer-events-none"
        >
          {current.content && (
            <p className="text-xs sm:text-sm text-white/95 leading-relaxed text-center max-w-2xl mx-auto line-clamp-3">
              {current.content}
            </p>
          )}
          {dlTask?.status === 'completed' && dlTask.displayPath && (
            <p className="text-[11px] text-emerald-300/95 text-center mt-1 truncate">
              已保存至：{dlTask.displayPath}
            </p>
          )}
        </div>
      )}
    </div>
  );
};
