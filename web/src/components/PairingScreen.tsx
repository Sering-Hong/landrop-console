import React, { useCallback, useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Globe,
  Laptop,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Wifi,
  Zap,
} from 'lucide-react';
import {
  api,
  getSavedHosts,
  getServerBaseUrl,
  isNativeApp,
  normalizeServerUrl,
  probeHost,
  removeSavedHost,
  setDeviceToken,
  setServerBaseUrl,
  switchActiveHost,
  upsertSavedHost,
  type SavedHost,
} from '../api';
import type { AuthStatus } from '../types';
import { QrScannerModal } from './QrScannerModal';

interface Props {
  authStatus: AuthStatus;
  needServerUrl?: boolean;
  onPaired: () => void;
}

export const PairingScreen: React.FC<Props> = ({
  authStatus,
  needServerUrl = false,
  onPaired,
}) => {
  const showServerInput = needServerUrl || isNativeApp();
  const [savedHosts, setSavedHosts] = useState<SavedHost[]>(() => getSavedHosts());
  const [onlineMap, setOnlineMap] = useState<Record<string, { online: boolean; hostName?: string }>>({});
  const [checkingHosts, setCheckingHosts] = useState(false);

  const [serverUrl, setServerUrl] = useState(getServerBaseUrl() || '');
  const [deviceName, setDeviceName] = useState(
    authStatus.suggestedDeviceName || '我的手机'
  );
  const [pairCode, setPairCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [showManual, setShowManual] = useState(() => !showServerInput || getSavedHosts().length === 0);

  // 并发探活所有已保存的电脑（Linux / Windows 等）
  const refreshSavedHostsStatus = useCallback(async () => {
    const list = getSavedHosts();
    setSavedHosts(list);
    if (list.length === 0) return;
    setCheckingHosts(true);
    try {
      const results = await Promise.all(
        list.map(async (h) => {
          const info = await probeHost(h.url, 1800);
          return { url: h.url, info };
        })
      );
      const next: Record<string, { online: boolean; hostName?: string }> = {};
      for (const r of results) {
        next[r.url] = { online: Boolean(r.info), hostName: r.info?.hostName };
        if (r.info?.hostName) {
          upsertSavedHost({ url: r.url, hostName: r.info.hostName });
        }
      }
      setOnlineMap(next);
      setSavedHosts(getSavedHosts());
    } finally {
      setCheckingHosts(false);
    }
  }, []);

  useEffect(() => {
    if (showServerInput) {
      refreshSavedHostsStatus();
    }
  }, [showServerInput, refreshSavedHostsStatus]);

  // 执行连接与配对（可由扫码、URL 参数或手动表单触发）
  const performConnect = useCallback(
    async (targetUrl: string, code: string, customDeviceName?: string) => {
      setLoading(true);
      setError('');
      try {
        const normUrl = normalizeServerUrl(targetUrl);
        if (showServerInput) {
          if (!normUrl) {
            setError('请输入电脑端局域网地址（例如 192.168.1.100:17890）');
            return;
          }
          setServerBaseUrl(normUrl);
        }

        // 先探测一下主机名称
        const pingInfo = normUrl ? await probeHost(normUrl, 2500) : null;
        if (showServerInput && !pingInfo) {
          setError('无法连接到该电脑，请确认手机和电脑在同一个 Wi-Fi 且电脑端 LanDrop 已打开');
          return;
        }

        // 如果有现成 token 且没传新配对码，直接试探免密认证
        if (!code.trim()) {
          const st = await api.getAuthStatus();
          if (st.authenticated) {
            if (st.token) {
              setDeviceToken(st.token, st.hostName || pingInfo?.hostName);
            } else if (normUrl) {
              upsertSavedHost({ url: normUrl, hostName: st.hostName || pingInfo?.hostName });
            }
            onPaired();
            return;
          }
          setError('请输入电脑端显示的 6 位配对码，或直接扫电脑上的二维码');
          return;
        }

        const res = await api.pairDevice(
          code.trim(),
          (customDeviceName || deviceName).trim() || '我的手机'
        );
        setDeviceToken(res.token, pingInfo?.hostName || authStatus.hostName);
        if (window.location.search) {
          window.history.replaceState({}, '', window.location.pathname);
        }
        onPaired();
      } catch (err: any) {
        setError(err.message || '连接或配对失败，请确认手机与电脑在同一 Wi-Fi 下');
      } finally {
        setLoading(false);
      }
    },
    [showServerInput, deviceName, authStatus.hostName, onPaired]
  );

  // 若浏览器扫码链接自带 ?pair=xxxxxx，自动完成一次配对
  useEffect(() => {
    if (showServerInput && !getServerBaseUrl()) return;
    const params = new URLSearchParams(window.location.search);
    const codeFromUrl = params.get('pair');
    if (codeFromUrl && codeFromUrl.trim()) {
      setPairCode(codeFromUrl.trim());
      performConnect(getServerBaseUrl(), codeFromUrl.trim(), authStatus.suggestedDeviceName);
    }
  }, [authStatus.suggestedDeviceName, performConnect, showServerInput]);

  // 解析扫码结果或粘贴的链接
  const parseAndConnectQr = useCallback(
    (rawText: string) => {
      setScannerOpen(false);
      const trimmed = rawText.trim();
      try {
        const u = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`);
        const hostUrl = `${u.protocol}//${u.host}`;
        const code = u.searchParams.get('pair') || '';
        setServerUrl(hostUrl);
        if (code) setPairCode(code);
        performConnect(hostUrl, code);
      } catch {
        setError('识别到的二维码不是有效的 LanDrop 连接码');
      }
    },
    [performConnect]
  );

  const handleSelectSavedHost = async (host: SavedHost) => {
    switchActiveHost(host.url);
    setServerUrl(host.url);
    setLoading(true);
    setError('');
    try {
      const st = await api.getAuthStatus();
      if (st.authenticated) {
        if (st.token) setDeviceToken(st.token, st.hostName);
        else upsertSavedHost({ url: host.url, hostName: st.hostName });
        onPaired();
      } else {
        setShowManual(true);
        setError(`「${host.hostName}」需要重新验证 6 位配对码（可能曾在电脑端移除了本设备信任）`);
      }
    } catch {
      setError(`「${host.hostName}」当前未在线，请确认该电脑已开机并打开 LanDrop`);
    } finally {
      setLoading(false);
    }
  };

  const handleServerUrlChange = (val: string) => {
    const trimmed = val.trim();
    try {
      if (trimmed.includes('?pair=')) {
        const u = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`);
        const p = u.searchParams.get('pair');
        setServerUrl(`${u.protocol}//${u.host}`);
        if (p) setPairCode(p);
        return;
      }
    } catch (_) {}
    setServerUrl(val);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    performConnect(serverUrl, pairCode);
  };

  return (
    <div className="h-full w-full flex items-center justify-center bg-gradient-to-br from-emerald-50 via-slate-50 to-teal-50 p-4 overflow-y-auto">
      <div className="w-full max-w-md bg-white rounded-3xl shadow-xl shadow-slate-200/70 border border-slate-100 p-5 sm:p-7 my-auto">
        <div className="flex flex-col items-center text-center mb-5">
          <div className="w-13 h-13 rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center text-white shadow-lg shadow-emerald-500/25 mb-3">
            <Zap className="w-7 h-7 fill-white" />
          </div>
          <h1 className="text-lg font-bold text-slate-900">
            {showServerInput ? '连接我的电脑（LanDrop）' : `连接到 ${authStatus.hostName}`}
          </h1>
          <p className="text-xs text-slate-500 mt-1 flex items-center gap-1.5">
            <Wifi className="w-3.5 h-3.5 text-emerald-500" />
            支持同时记住多台电脑（Linux / Windows），一键免密切换
          </p>
        </div>

        {/* 1. 手机端醒目的「扫一扫」大按钮 */}
        {showServerInput && (
          <button
            type="button"
            disabled={loading}
            onClick={() => setScannerOpen(true)}
            className="w-full py-3.5 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 active:scale-[0.99] text-white font-semibold text-sm shadow-md shadow-emerald-500/25 flex items-center justify-center gap-2 mb-4 cursor-pointer transition"
          >
            <QrCode className="w-5 h-5" />
            扫一扫电脑二维码（推荐 · 秒连）
          </button>
        )}

        {/* 2. 已记住的多台电脑列表（Linux / Windows 互不冲突） */}
        {showServerInput && savedHosts.length > 0 && (
          <div className="mb-4">
            <div className="flex items-center justify-between mb-2 px-0.5">
              <span className="text-xs font-semibold text-slate-600">
                已记住的电脑（点击直接免密进入）
              </span>
              <button
                type="button"
                onClick={refreshSavedHostsStatus}
                className="text-[11px] text-emerald-600 hover:text-emerald-700 flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${checkingHosts ? 'animate-spin' : ''}`} />
                刷新状态
              </button>
            </div>
            <div className="space-y-2 max-h-48 overflow-y-auto">
              {savedHosts.map((host) => {
                const st = onlineMap[host.url];
                const isOnline = st?.online;
                return (
                  <div
                    key={host.url}
                    onClick={() => !loading && handleSelectSavedHost(host)}
                    className="flex items-center justify-between gap-2.5 p-3 rounded-2xl border border-slate-200/90 hover:border-emerald-400 bg-slate-50/70 hover:bg-emerald-50/40 active:scale-[0.99] transition cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <div className="relative w-9 h-9 rounded-xl bg-white border border-slate-200 flex items-center justify-center text-slate-600 shrink-0">
                        <Laptop className="w-4 h-4" />
                        <span
                          className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-white ${
                            isOnline ? 'bg-emerald-500' : 'bg-slate-300'
                          }`}
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-semibold text-slate-800 truncate flex items-center gap-1.5">
                          <span>{host.hostName}</span>
                          {isOnline && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 font-medium shrink-0">
                              在线
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono truncate">
                          {host.url.replace(/^https?:\/\//, '')}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeSavedHost(host.url);
                        setSavedHosts(getSavedHosts());
                      }}
                      title="移除此电脑记录"
                      className="p-1.5 rounded-lg hover:bg-rose-50 text-slate-400 hover:text-rose-600 shrink-0 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {error && (
          <div className="mb-4 text-xs text-rose-600 bg-rose-50 border border-rose-100 rounded-xl px-3.5 py-2.5">
            {error}
          </div>
        )}

        {/* 3. 手动输入连接（当已有记住的电脑时可折叠，保持界面极简） */}
        {showServerInput && savedHosts.length > 0 && (
          <button
            type="button"
            onClick={() => setShowManual((v) => !v)}
            className="w-full py-2 text-xs text-slate-500 hover:text-slate-700 flex items-center justify-center gap-1 cursor-pointer"
          >
            {showManual ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            {showManual ? '收起手动输入' : '手动输入地址与配对码连接新电脑'}
          </button>
        )}

        {showManual && (
          <form onSubmit={handleSubmit} className="space-y-3.5 mt-2 pt-3 border-t border-slate-100">
            {showServerInput && (
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  电脑端局域网地址
                </label>
                <div className="relative">
                  <Globe className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={serverUrl}
                    onChange={(e) => handleServerUrlChange(e.target.value)}
                    placeholder="例如：192.168.1.100:17890"
                    className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-emerald-500 outline-none text-sm font-mono transition"
                  />
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                本设备名称
              </label>
              <div className="relative">
                {authStatus.suggestedDeviceType === 'desktop' ? (
                  <Laptop className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                ) : (
                  <Smartphone className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                )}
                <input
                  type="text"
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  placeholder="例如：我的安卓手机"
                  maxLength={32}
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-emerald-500 outline-none text-sm transition"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                6 位配对码（开放模式可留空）
              </label>
              <input
                type="text"
                inputMode="numeric"
                value={pairCode}
                onChange={(e) => setPairCode(e.target.value.replace(/\s/g, ''))}
                placeholder="输入 6 位数字配对码"
                maxLength={8}
                className="w-full px-4 py-2.5 rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-emerald-500 outline-none text-center text-lg tracking-[0.3em] font-mono font-semibold transition"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 rounded-xl bg-slate-900 hover:bg-slate-800 active:scale-[0.99] disabled:opacity-60 text-white font-semibold text-sm transition flex items-center justify-center gap-2 cursor-pointer"
            >
              <ShieldCheck className="w-4 h-4" />
              {loading ? '正在连接并记住这台电脑...' : '连接并记住此电脑'}
            </button>
          </form>
        )}
      </div>

      {/* 内置扫码相机弹窗 */}
      <QrScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetected={parseAndConnectQr}
      />
    </div>
  );
};
