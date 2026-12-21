import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Globe,
  Laptop,
  Loader2,
  QrCode,
  Radar,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Wifi,
  Zap,
} from 'lucide-react';
import {
  api,
  findSavedHostByServerId,
  getSavedDeviceName,
  getSavedHosts,
  getServerBaseUrl,
  isNativeApp,
  migrateHostUrl,
  normalizeServerUrl,
  probeHost,
  probeHostsParallel,
  removeSavedHost,
  setDeviceToken,
  setSavedDeviceName,
  setServerBaseUrl,
  switchActiveHost,
  upsertSavedHost,
  type ProbeHostResult,
  type SavedHost,
} from '../api';
import {
  discoverLanServers,
  onBackButton,
  onNetworkChanged,
  onServerDiscovered,
  type DiscoverServersOptions,
} from '../nativeBridge';
import type { AuthStatus, DiscoveredServer } from '../types';
import { QrScannerModal } from './QrScannerModal';

interface Props {
  authStatus: AuthStatus;
  needServerUrl?: boolean;
  onPaired: (result?: { authStatus?: AuthStatus }) => void;
  onToast?: (msg: string) => void;
  initialMessage?: string;
}

type HostProbeState = {
  status: 'checking' | 'online' | 'offline';
  hostName?: string;
  serverId?: string;
};

function mergeDiscoveredServer(
  prev: DiscoveredServer[],
  incoming: DiscoveredServer
): DiscoveredServer[] {
  const normUrl = normalizeServerUrl(incoming.url);
  if (!normUrl) return prev;
  const normalized: DiscoveredServer = {
    ...incoming,
    url: normUrl,
  };
  const idx = prev.findIndex(
    (item) =>
      (normalized.serverId && item.serverId && item.serverId === normalized.serverId) ||
      normalizeServerUrl(item.url) === normUrl
  );
  if (idx < 0) {
    return [...prev, normalized];
  }
  const existing = prev[idx];
  const updated: DiscoveredServer = {
    ...existing,
    ...normalized,
    serverId: normalized.serverId || existing.serverId,
    hostName: normalized.hostName || existing.hostName,
    authMode: normalized.authMode || existing.authMode,
    addresses: normalized.addresses?.length ? normalized.addresses : existing.addresses,
  };
  const next = prev.slice();
  next[idx] = updated;
  return next;
}

export const PairingScreen: React.FC<Props> = ({
  authStatus,
  needServerUrl = false,
  onPaired,
  onToast,
  initialMessage,
}) => {
  const native = isNativeApp();
  const showServerInput = needServerUrl || native;

  const [savedHosts, setSavedHosts] = useState<SavedHost[]>(() => getSavedHosts());
  const [hostStatusMap, setHostStatusMap] = useState<Record<string, HostProbeState>>(() => {
    const initial: Record<string, HostProbeState> = {};
    if (showServerInput) {
      for (const h of getSavedHosts()) {
        initial[h.url] = { status: 'checking', hostName: h.hostName, serverId: h.serverId };
      }
    }
    return initial;
  });
  const [checkingHosts, setCheckingHosts] = useState(false);

  const [discoveredServers, setDiscoveredServers] = useState<DiscoveredServer[]>([]);
  const [scanningLan, setScanningLan] = useState(false);
  const [hasScannedLan, setHasScannedLan] = useState(false);
  const [connectingKey, setConnectingKey] = useState<string | null>(null);
  const [showRediscoverHint, setShowRediscoverHint] = useState(false);

  const [serverUrl, setServerUrl] = useState(() => getServerBaseUrl() || '');
  const [deviceName, setDeviceName] = useState(
    () =>
      getSavedDeviceName() ||
      authStatus.suggestedDeviceName ||
      (isNativeApp() ? '我的安卓手机' : '我的设备')
  );
  const [pairCode, setPairCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [infoNotice, setInfoNotice] = useState(initialMessage || '');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [showManual, setShowManual] = useState(
    () => !showServerInput || getSavedHosts().length === 0
  );

  const pairCodeInputRef = useRef<HTMLInputElement>(null);
  const autoPairAttemptedRef = useRef<boolean>(false);
  const scanningLanRef = useRef<boolean>(false);
  const discoveredServersRef = useRef<DiscoveredServer[]>(discoveredServers);
  discoveredServersRef.current = discoveredServers;
  const deviceNameRef = useRef<string>(deviceName);
  deviceNameRef.current = deviceName;

  useEffect(() => {
    if (initialMessage) {
      setInfoNotice(initialMessage);
    }
  }, [initialMessage]);

  const focusPairCodeInput = useCallback(() => {
    setShowManual(true);
    window.setTimeout(() => {
      pairCodeInputRef.current?.focus();
    }, 60);
  }, []);

  // 并发探活所有已保存的电脑（绝不串行阻塞）
  const refreshSavedHostsStatus = useCallback(async () => {
    const list = getSavedHosts();
    setSavedHosts(list);
    if (list.length === 0) {
      setHostStatusMap({});
      return;
    }

    setCheckingHosts(true);
    setHostStatusMap((prev) => {
      const next: Record<string, HostProbeState> = { ...prev };
      for (const h of list) {
        next[h.url] = {
          status: 'checking',
          hostName: prev[h.url]?.hostName || h.hostName,
          serverId: prev[h.url]?.serverId || h.serverId,
        };
      }
      return next;
    });

    try {
      const results = await probeHostsParallel(
        list.map((h) => h.url),
        1800
      );
      const next: Record<string, HostProbeState> = {};
      for (const r of results) {
        if (r.result) {
          next[r.url] = {
            status: 'online',
            hostName: r.result.hostName,
            serverId: r.result.serverId,
          };
          upsertSavedHost({
            url: r.url,
            hostName: r.result.hostName,
            serverId: r.result.serverId,
          });
        } else {
          next[r.url] = { status: 'offline' };
        }
      }
      setHostStatusMap(next);
      setSavedHosts(getSavedHosts());
    } finally {
      setCheckingHosts(false);
    }
  }, []);

  // 局域网自动发现（Android 原生 UDP + 子网扫描）
  const runLanDiscovery = useCallback(
    async (isManual = false) => {
      if (!native || scanningLanRef.current) return;
      scanningLanRef.current = true;
      setScanningLan(true);
      if (isManual) {
        setShowRediscoverHint(false);
        discoveredServersRef.current = [];
        setDiscoveredServers([]);
      }

      try {
        const discoverOpts: DiscoverServersOptions & { includeSubnetScan?: boolean } = {
          timeoutMs: 1500,
          includeSubnetScan: true,
        };
        const found = await discoverLanServers(discoverOpts);
        const mergedSnapshot = found.reduce(
          (acc, srv) => mergeDiscoveredServer(acc, srv),
          discoveredServersRef.current
        );
        if (found.length > 0) {
          setDiscoveredServers((prev) =>
            found.reduce((acc, srv) => mergeDiscoveredServer(acc, srv), prev)
          );
        }
        const totalFound = mergedSnapshot.length;
        setSavedHosts(getSavedHosts());
        setHasScannedLan(true);

        if (isManual && onToast) {
          if (totalFound > 0) {
            onToast(`已发现 ${totalFound} 台局域网电脑`);
          } else {
            onToast('暂未发现局域网电脑，请确认与电脑在同一 Wi-Fi 且电脑端已打开');
          }
        }
      } finally {
        scanningLanRef.current = false;
        setScanningLan(false);
      }
    },
    [native, onToast]
  );

  // 初始探活已保存电脑
  useEffect(() => {
    if (showServerInput) {
      void refreshSavedHostsStatus();
    }
  }, [showServerInput, refreshSavedHostsStatus]);

  // Android 原生：挂载即订阅实时发现事件并立刻发起扫描 + 网络变化时自动复扫
  useEffect(() => {
    if (!native) return;

    const unsubDiscovered = onServerDiscovered((server) => {
      setDiscoveredServers((prev) => mergeDiscoveredServer(prev, server));
      setHasScannedLan(true);
    });

    const unsubNetwork = onNetworkChanged((info) => {
      discoveredServersRef.current = [];
      setDiscoveredServers([]);
      if (info.connected) {
        void runLanDiscovery(false);
        void refreshSavedHostsStatus();
      }
    });

    void runLanDiscovery(false);

    return () => {
      unsubDiscovered();
      unsubNetwork();
    };
  }, [native, runLanDiscovery, refreshSavedHostsStatus]);

  // Android 物理返回键：扫码器打开时优先关闭扫码器，避免直接退回桌面
  useEffect(() => {
    if (!native || !scannerOpen) return;
    return onBackButton(() => {
      setScannerOpen(false);
    });
  }, [native, scannerOpen]);

  // 辅助：查找与某个发现主机匹配的已保存主机
  const findMatchedSavedHost = useCallback(
    (server: DiscoveredServer): SavedHost | undefined => {
      if (server.serverId) {
        const byId = findSavedHostByServerId(server.serverId);
        if (byId) return byId;
      }
      const normUrl = normalizeServerUrl(server.url);
      return savedHosts.find(
        (h) => h.url === normUrl || Boolean(h.knownUrls?.includes(normUrl))
      );
    },
    [savedHosts]
  );

  // 辅助：尝试使用同一 serverId 的已有 token 免密直连
  const tryReuseSavedToken = useCallback(
    async (
      targetUrl: string,
      serverId: string | undefined,
      hostName: string | undefined
    ): Promise<AuthStatus | null> => {
      if (!serverId) return null;
      const existing = findSavedHostByServerId(serverId);
      if (!existing?.token) return null;

      migrateHostUrl(serverId, targetUrl, hostName || existing.hostName);
      try {
        const st = await api.getAuthStatus();
        if (st.authenticated) {
          if (st.token) {
            setDeviceToken(st.token, st.hostName || hostName, st.serverId || serverId);
          } else {
            upsertSavedHost({
              url: targetUrl,
              hostName: st.hostName || hostName,
              serverId: st.serverId || serverId,
            });
          }
          setSavedHosts(getSavedHosts());
          return st;
        }
      } catch {
        // Token may have been revoked; fall back to normal pairing
      }
      return null;
    },
    []
  );

  // 执行连接与配对（可由扫码、URL 参数或手动表单触发）
  const performConnect = useCallback(
    async (
      targetUrl: string,
      code: string,
      customDeviceName?: string,
      options?: { prefetchedProbe?: ProbeHostResult | null; skipTokenReuse?: boolean }
    ) => {
      setLoading(true);
      setError('');
      setShowRediscoverHint(false);

      try {
        const normUrl = normalizeServerUrl(targetUrl);
        if (showServerInput) {
          if (!normUrl) {
            setShowManual(true);
            setError('请输入电脑端局域网地址（例如 192.168.1.100:17890）');
            return;
          }
          setServerBaseUrl(normUrl);
        }

        const pingInfo =
          options && 'prefetchedProbe' in options
            ? options.prefetchedProbe ?? null
            : normUrl
              ? await probeHost(normUrl, 2500)
              : null;

        if (showServerInput && !pingInfo) {
          setShowManual(true);
          setShowRediscoverHint(native);
          setError('无法连接到该电脑，请确认手机和电脑在同一个 Wi-Fi 且电脑端 LanDrop 已打开');
          return;
        }

        // 若该电脑 serverId 已有本地已保存 token，先复用免密验证（避免切换 Wi-Fi 产生重复设备行）
        if (!options?.skipTokenReuse && pingInfo?.serverId && normUrl) {
          const reused = await tryReuseSavedToken(normUrl, pingInfo.serverId, pingInfo.hostName);
          if (reused) {
            if (window.location.search) {
              window.history.replaceState({}, '', window.location.pathname);
            }
            onToast?.(`已自动直连「${reused.hostName || pingInfo.hostName}」`);
            onPaired({ authStatus: reused });
            return;
          }
          // 确保目标 URL 仍是当前激活地址
          setServerBaseUrl(normUrl);
        }

        const cleanCode = code.trim();

        // 若没传配对码，先试探当前 token 或开放模式免密认证
        if (!cleanCode) {
          const st = await api.getAuthStatus();
          if (st.authenticated) {
            if (st.token) {
              setDeviceToken(
                st.token,
                st.hostName || pingInfo?.hostName,
                st.serverId || pingInfo?.serverId
              );
            } else if (normUrl) {
              upsertSavedHost({
                url: normUrl,
                hostName: st.hostName || pingInfo?.hostName,
                serverId: st.serverId || pingInfo?.serverId,
              });
            }
            onToast?.(`已连接到「${st.hostName || pingInfo?.hostName || '电脑'}」`);
            onPaired({ authStatus: st });
            return;
          }

          // BUG #2 FIX: 需要配对码时必须展开手动表单并聚焦输入框
          focusPairCodeInput();
          setError('请输入电脑端显示的 6 位配对码，或直接扫电脑上的二维码');
          return;
        }

        const resolvedName =
          (customDeviceName ?? deviceNameRef.current).trim() ||
          (native ? '我的安卓手机' : '我的设备');
        setSavedDeviceName(resolvedName);

        const res = await api.pairDevice(cleanCode, resolvedName);
        const resolvedServerId = res.serverId || pingInfo?.serverId || authStatus.serverId;
        const resolvedHostName = pingInfo?.hostName || authStatus.hostName || 'LanDrop 主机';

        setDeviceToken(res.token, resolvedHostName, resolvedServerId);
        if (window.location.search) {
          window.history.replaceState({}, '', window.location.pathname);
        }

        const pairedAuthStatus: AuthStatus = {
          authenticated: true,
          isHost: false,
          authMode: pingInfo?.authMode === 'open' ? 'open' : authStatus.authMode || 'trusted',
          hostName: resolvedHostName,
          serverId: resolvedServerId,
          token: res.token,
          device: res.device,
        };

        onToast?.(`配对成功，已记住「${resolvedHostName}」`);
        onPaired({ authStatus: pairedAuthStatus });
      } catch (err: unknown) {
        const msg =
          err instanceof Error
            ? err.message
            : '连接或配对失败，请确认手机与电脑在同一 Wi-Fi 下';
        setShowManual(true);
        setError(msg);
      } finally {
        setLoading(false);
        setConnectingKey(null);
      }
    },
    [
      showServerInput,
      native,
      authStatus.hostName,
      authStatus.authMode,
      authStatus.serverId,
      tryReuseSavedToken,
      focusPairCodeInput,
      onToast,
      onPaired,
    ]
  );

  // BUG #1 FIX: ?pair= 自动配对最多只在挂载后触发一次，绝不随输入 deviceName 重复触发
  useEffect(() => {
    if (autoPairAttemptedRef.current) return;
    if (showServerInput && !getServerBaseUrl()) return;

    const params = new URLSearchParams(window.location.search);
    const codeFromUrl = params.get('pair')?.trim();
    if (!codeFromUrl) return;

    autoPairAttemptedRef.current = true;
    setPairCode(codeFromUrl);
    void performConnect(
      getServerBaseUrl(),
      codeFromUrl,
      getSavedDeviceName() ||
        authStatus.suggestedDeviceName ||
        (isNativeApp() ? '我的安卓手机' : '我的设备')
    );
  }, [authStatus.suggestedDeviceName, performConnect, showServerInput]);

  // BUG #3 FIX: 扫码先 probeHost 获取 serverId，已配对电脑优先复用旧 token，避免重复设备行
  const parseAndConnectQr = useCallback(
    async (rawText: string) => {
      setScannerOpen(false);
      const trimmed = rawText.trim();
      let hostUrl = '';
      let code = '';

      try {
        const u = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`);
        if (!u.host) throw new Error('invalid host');
        hostUrl = normalizeServerUrl(`${u.protocol}//${u.host}`);
        code = (u.searchParams.get('pair') || '').trim();
      } catch {
        setError('识别到的二维码不是有效的 LanDrop 连接码');
        return;
      }

      setServerUrl(hostUrl);
      if (code) setPairCode(code);
      setLoading(true);
      setError('');
      setShowRediscoverHint(false);

      try {
        const probe = await probeHost(hostUrl, 2500);
        if (!probe) {
          setShowManual(true);
          setShowRediscoverHint(native);
          setError('无法连接到二维码中的电脑地址，请确认手机和电脑在同一 Wi-Fi 且电脑端已启动');
          return;
        }

        if (probe.serverId) {
          const reused = await tryReuseSavedToken(hostUrl, probe.serverId, probe.hostName);
          if (reused) {
            onToast?.(`已识别为已配对电脑「${reused.hostName || probe.hostName}」，一键直连成功`);
            onPaired({ authStatus: reused });
            return;
          }
        }

        // 未命中有效旧 token，继续正常配对 / 开放模式连接
        await performConnect(hostUrl, code, undefined, {
          prefetchedProbe: probe,
          skipTokenReuse: true,
        });
      } finally {
        setLoading(false);
      }
    },
    [native, tryReuseSavedToken, performConnect, onToast, onPaired]
  );

  // 点击局域网发现的电脑卡片
  const handleSelectDiscoveredServer = async (server: DiscoveredServer) => {
    if (loading) return;
    const key = server.serverId || server.url;
    setConnectingKey(key);
    setLoading(true);
    setError('');
    setShowRediscoverHint(false);

    try {
      const matched = findMatchedSavedHost(server);

      // 1. 已配对电脑：migrateHostUrl 更新为最新 IP + 验证免密直连（零重复条目、零重新配对）
      if (matched && server.serverId) {
        migrateHostUrl(server.serverId, server.url, server.hostName);
        setServerUrl(server.url);
        try {
          const st = await api.getAuthStatus();
          if (st.authenticated) {
            if (st.token) {
              setDeviceToken(st.token, st.hostName || server.hostName, st.serverId || server.serverId);
            } else {
              upsertSavedHost({
                url: server.url,
                hostName: st.hostName || server.hostName,
                serverId: st.serverId || server.serverId,
              });
            }
            setSavedHosts(getSavedHosts());
            onToast?.(`已一键直连「${st.hostName || server.hostName}」`);
            onPaired({ authStatus: st });
            return;
          }
        } catch {
          // fall through to manual pairing
        }
        setPairCode('');
        focusPairCodeInput();
        setError(`「${server.hostName}」需要重新验证 6 位配对码（可能已在电脑端移除信任）`);
        return;
      }

      // 2. 无 serverId 但 URL 匹配的已配对电脑
      if (matched) {
        switchActiveHost(server.url);
        setServerUrl(server.url);
        try {
          const st = await api.getAuthStatus();
          if (st.authenticated) {
            if (st.token) {
              setDeviceToken(st.token, st.hostName || server.hostName, st.serverId);
            } else {
              upsertSavedHost({
                url: server.url,
                hostName: st.hostName || server.hostName,
                serverId: st.serverId,
              });
            }
            setSavedHosts(getSavedHosts());
            onToast?.(`已一键直连「${st.hostName || server.hostName}」`);
            onPaired({ authStatus: st });
            return;
          }
        } catch {
          // fall through
        }
      }

      // 3. 新电脑：开放模式直接连
      setServerBaseUrl(server.url);
      setServerUrl(server.url);

      if (server.authMode === 'open') {
        try {
          const st = await api.getAuthStatus();
          if (st.authenticated) {
            if (st.token) {
              setDeviceToken(
                st.token,
                st.hostName || server.hostName,
                st.serverId || server.serverId
              );
            } else {
              upsertSavedHost({
                url: server.url,
                hostName: st.hostName || server.hostName,
                serverId: st.serverId || server.serverId,
              });
            }
            setSavedHosts(getSavedHosts());
            onToast?.(`已连接到「${st.hostName || server.hostName}」`);
            onPaired({ authStatus: st });
            return;
          }
        } catch {
          // fall through to manual form
        }
      }

      // 4. 新电脑处于 trusted 模式：自动填好地址、展开 6 位配对码表单并聚焦
      setPairCode('');
      focusPairCodeInput();
      setError(`已选择「${server.hostName}」，请输入电脑端显示的 6 位配对码，或点击上方扫一扫配对`);
    } finally {
      setLoading(false);
      setConnectingKey(null);
    }
  };

  // 点击已保存的电脑卡片（快速 1500ms 探测，避免 8s 卡死）
  const handleSelectSavedHost = async (host: SavedHost) => {
    if (loading) return;

    // 若局域网刚发现到同一台电脑（可能已换新 IP），直接走迁移直连
    if (host.serverId) {
      const liveMatch = discoveredServers.find((s) => s.serverId === host.serverId);
      if (liveMatch) {
        await handleSelectDiscoveredServer(liveMatch);
        return;
      }
    }

    setConnectingKey(host.url);
    setLoading(true);
    setError('');
    setShowRediscoverHint(false);

    try {
      const ping = await probeHost(host.url, 1500);
      if (!ping) {
        setHostStatusMap((prev) => ({
          ...prev,
          [host.url]: { status: 'offline', hostName: host.hostName, serverId: host.serverId },
        }));
        setShowRediscoverHint(native);
        setError(
          native
            ? `「${host.hostName}」旧地址暂时不可达（可能切换了 Wi-Fi 或热点），请点击「局域网重新发现」自动寻找新地址`
            : `「${host.hostName}」当前未在线，请确认该电脑已开机并打开 LanDrop`
        );
        return;
      }

      const resolvedServerId = ping.serverId || host.serverId;
      if (resolvedServerId) {
        migrateHostUrl(resolvedServerId, host.url, ping.hostName || host.hostName);
      } else {
        switchActiveHost(host.url);
      }
      setServerUrl(host.url);

      const st = await api.getAuthStatus();
      if (st.authenticated) {
        if (st.token) {
          setDeviceToken(
            st.token,
            st.hostName || ping.hostName || host.hostName,
            st.serverId || resolvedServerId
          );
        } else {
          upsertSavedHost({
            url: host.url,
            hostName: st.hostName || ping.hostName || host.hostName,
            serverId: st.serverId || resolvedServerId,
          });
        }
        setSavedHosts(getSavedHosts());
        onToast?.(`已连接到「${st.hostName || host.hostName}」`);
        onPaired({ authStatus: st });
      } else {
        focusPairCodeInput();
        setError(`「${host.hostName}」需要重新验证 6 位配对码（可能曾在电脑端移除了本设备信任）`);
      }
    } catch {
      setShowRediscoverHint(native);
      setError(`「${host.hostName}」连接失败，请确认手机与电脑在同一局域网下`);
    } finally {
      setLoading(false);
      setConnectingKey(null);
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
    } catch {
      // keep raw value while editing
    }
    setServerUrl(val);
  };

  const handleDeviceNameChange = (val: string) => {
    setDeviceName(val);
    setSavedDeviceName(val);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void performConnect(serverUrl, pairCode);
  };

  // 将已配对的发现电脑排在前面，体验更顺手
  const sortedDiscoveredServers = useMemo(() => {
    return discoveredServers.slice().sort((a, b) => {
      const aMatched = Boolean(findMatchedSavedHost(a)?.token);
      const bMatched = Boolean(findMatchedSavedHost(b)?.token);
      if (aMatched !== bMatched) return aMatched ? -1 : 1;
      return a.hostName.localeCompare(b.hostName);
    });
  }, [discoveredServers, findMatchedSavedHost]);

  return (
    <div className="h-full w-full flex items-center justify-center bg-gradient-to-br from-emerald-50 via-slate-50 to-teal-50 [.dark_&]:from-slate-950 [.dark_&]:via-slate-900 [.dark_&]:to-slate-950 px-4 py-4 safe-top safe-bottom overflow-y-auto">
      <div className="w-full max-w-md bg-white rounded-3xl shadow-xl shadow-slate-200/70 [.dark_&]:shadow-black/40 border border-slate-100 p-5 sm:p-7 my-auto">
        <div className="flex flex-col items-center text-center mb-5">
          <div className="w-13 h-13 rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center text-white shadow-lg shadow-emerald-500/25 mb-3">
            <Zap className="w-7 h-7 fill-white" />
          </div>
          <h1 className="text-lg font-bold text-slate-900">
            {showServerInput ? '连接我的电脑（LanDrop）' : `连接到 ${authStatus.hostName}`}
          </h1>
          <p className="text-xs text-slate-500 mt-1 flex items-center gap-1.5">
            <Wifi className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
            支持局域网自动发现与多台电脑免密切换
          </p>
        </div>

        {/* 初始提示（如被重定向或断线提示） */}
        {infoNotice && !error && (
          <div className="mb-4 text-xs text-amber-800 [.dark_&]:text-amber-200 bg-amber-50 [.dark_&]:bg-amber-950/50 border border-amber-200/80 [.dark_&]:border-amber-800/60 rounded-xl px-3.5 py-2.5 leading-relaxed">
            {infoNotice}
          </div>
        )}

        {/* 1. 局域网发现的电脑（Android 原生自动发现雷达） */}
        {native && (
          <div className="mb-4">
            <div className="flex items-center justify-between gap-2 mb-2 px-0.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                <Radar className="w-4 h-4 text-emerald-500 shrink-0" />
                <span>局域网发现的电脑</span>
                {sortedDiscoveredServers.length > 0 && (
                  <span className="text-[11px] font-medium px-1.5 py-0.5 rounded-full bg-emerald-100 [.dark_&]:bg-emerald-900/50 text-emerald-700 [.dark_&]:text-emerald-300">
                    {sortedDiscoveredServers.length}
                  </span>
                )}
              </div>
              <button
                type="button"
                disabled={scanningLan}
                onClick={() => void runLanDiscovery(true)}
                className="min-h-[44px] px-3 py-1.5 rounded-xl text-xs font-medium text-emerald-700 [.dark_&]:text-emerald-300 bg-emerald-50 [.dark_&]:bg-emerald-950/50 hover:bg-emerald-100 [.dark_&]:hover:bg-emerald-900/60 disabled:opacity-60 flex items-center gap-1.5 cursor-pointer transition"
              >
                {scanningLan ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                {scanningLan ? '扫描中...' : '扫描局域网电脑'}
              </button>
            </div>

            {sortedDiscoveredServers.length > 0 ? (
              <div className="space-y-2 max-h-52 overflow-y-auto">
                {sortedDiscoveredServers.map((server) => {
                  const matched = findMatchedSavedHost(server);
                  const isPaired = Boolean(matched?.token);
                  const isOpenMode = server.authMode === 'open';
                  const key = server.serverId || server.url;
                  const isConnecting = loading && connectingKey === key;

                  return (
                    <button
                      key={key}
                      type="button"
                      disabled={loading}
                      onClick={() => void handleSelectDiscoveredServer(server)}
                      className="w-full min-h-[56px] text-left flex items-center justify-between gap-2.5 p-3 rounded-2xl border border-emerald-200/90 [.dark_&]:border-emerald-800/70 hover:border-emerald-400 bg-emerald-50/45 [.dark_&]:bg-emerald-950/30 hover:bg-emerald-50/80 active:scale-[0.99] disabled:opacity-70 transition cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <div className="relative w-9 h-9 rounded-xl bg-white border border-emerald-200 [.dark_&]:border-emerald-800 flex items-center justify-center text-emerald-600 [.dark_&]:text-emerald-400 shrink-0">
                          {isConnecting ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Laptop className="w-4 h-4" />
                          )}
                          <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-white [.dark_&]:border-slate-800 bg-emerald-500" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-semibold text-slate-900 truncate flex items-center gap-1.5 flex-wrap">
                            <span className="truncate">{server.hostName}</span>
                            {isPaired ? (
                              <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-emerald-600 text-white font-medium shrink-0">
                                已配对 · 一键直连
                              </span>
                            ) : isOpenMode ? (
                              <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-teal-100 [.dark_&]:bg-teal-900/60 text-teal-700 [.dark_&]:text-teal-300 font-medium shrink-0">
                                开放模式 · 直接连
                              </span>
                            ) : (
                              <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-slate-200/80 [.dark_&]:bg-slate-700 text-slate-700 [.dark_&]:text-slate-200 font-medium shrink-0">
                                新电脑 · 需配对码
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono truncate mt-0.5">
                            {server.ip}:{server.port}
                          </div>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50/70 px-3.5 py-3 text-xs text-slate-500 flex items-center gap-2">
                {scanningLan ? (
                  <>
                    <Loader2 className="w-4 h-4 text-emerald-500 animate-spin shrink-0" />
                    <span>正在搜索同一 Wi-Fi / 热点下的电脑...</span>
                  </>
                ) : hasScannedLan ? (
                  <span>暂未发现局域网电脑，切换同一网络后点击右上角重新扫描，或直接扫码连接</span>
                ) : (
                  <span>点击右上角扫描局域网电脑</span>
                )}
              </div>
            )}
          </div>
        )}

        {/* 2. 手机端醒目的「扫一扫」大按钮 */}
        {showServerInput && (
          <button
            type="button"
            disabled={loading}
            onClick={() => setScannerOpen(true)}
            className="w-full min-h-[48px] py-3.5 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 active:scale-[0.99] disabled:opacity-60 text-white font-semibold text-sm shadow-md shadow-emerald-500/25 flex items-center justify-center gap-2 mb-4 cursor-pointer transition"
          >
            <QrCode className="w-5 h-5" />
            扫一扫电脑二维码（推荐 · 秒连）
          </button>
        )}

        {/* 3. 已记住的多台电脑列表（并发探活，明确显示检测中状态） */}
        {showServerInput && savedHosts.length > 0 && (
          <div className="mb-4">
            <div className="flex items-center justify-between mb-1.5 px-0.5">
              <span className="text-xs font-semibold text-slate-600">
                已记住的电脑（点击免密进入）
              </span>
              <button
                type="button"
                disabled={checkingHosts}
                onClick={() => void refreshSavedHostsStatus()}
                className="min-h-[44px] px-2 text-xs text-emerald-600 [.dark_&]:text-emerald-400 hover:text-emerald-700 disabled:opacity-60 flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checkingHosts ? 'animate-spin' : ''}`} />
                {checkingHosts ? '检测中...' : '刷新状态'}
              </button>
            </div>
            <div className="space-y-2 max-h-48 overflow-y-auto">
              {savedHosts.map((host) => {
                const probeState = hostStatusMap[host.url];
                const status = probeState?.status || (checkingHosts ? 'checking' : 'offline');
                const isConnecting = loading && connectingKey === host.url;

                return (
                  <div
                    key={host.serverId || host.url}
                    onClick={() => !loading && void handleSelectSavedHost(host)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if ((e.key === 'Enter' || e.key === ' ') && !loading) {
                        e.preventDefault();
                        void handleSelectSavedHost(host);
                      }
                    }}
                    className="flex items-center justify-between gap-2 p-2.5 pl-3 rounded-2xl border border-slate-200/90 hover:border-emerald-400 bg-slate-50/70 hover:bg-emerald-50/40 active:scale-[0.99] transition cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <div className="relative w-9 h-9 rounded-xl bg-white border border-slate-200 flex items-center justify-center text-slate-600 shrink-0">
                        {isConnecting ? (
                          <Loader2 className="w-4 h-4 text-emerald-500 animate-spin" />
                        ) : (
                          <Laptop className="w-4 h-4" />
                        )}
                        <span
                          className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-white [.dark_&]:border-slate-800 ${
                            status === 'online'
                              ? 'bg-emerald-500'
                              : status === 'checking'
                                ? 'bg-amber-400 animate-pulse'
                                : 'bg-slate-300 [.dark_&]:bg-slate-600'
                          }`}
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-semibold text-slate-800 truncate flex items-center gap-1.5">
                          <span className="truncate">{host.hostName}</span>
                          {status === 'online' && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 [.dark_&]:bg-emerald-900/50 text-emerald-700 [.dark_&]:text-emerald-300 font-medium shrink-0">
                              在线
                            </span>
                          )}
                          {status === 'checking' && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 [.dark_&]:bg-amber-900/50 text-amber-700 [.dark_&]:text-amber-300 font-medium shrink-0">
                              检测中...
                            </span>
                          )}
                          {status === 'offline' && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-200/80 [.dark_&]:bg-slate-700 text-slate-500 [.dark_&]:text-slate-300 font-medium shrink-0">
                              未连通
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
                        onToast?.(`已移除「${host.hostName}」`);
                      }}
                      title="移除此电脑记录"
                      aria-label={`移除 ${host.hostName}`}
                      className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl hover:bg-rose-50 [.dark_&]:hover:bg-rose-950/50 text-slate-400 hover:text-rose-600 shrink-0 cursor-pointer transition"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 错误提示与局域网重新发现快捷按钮 */}
        {error && (
          <div className="mb-4 text-xs text-rose-600 [.dark_&]:text-rose-300 bg-rose-50 [.dark_&]:bg-rose-950/50 border border-rose-100 [.dark_&]:border-rose-800/60 rounded-xl px-3.5 py-2.5 space-y-2 leading-relaxed">
            <div>{error}</div>
            {showRediscoverHint && native && (
              <button
                type="button"
                disabled={scanningLan}
                onClick={() => void runLanDiscovery(true)}
                className="min-h-[44px] w-full px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-medium flex items-center justify-center gap-1.5 cursor-pointer transition"
              >
                {scanningLan ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Radar className="w-4 h-4" />
                )}
                局域网重新发现电脑
              </button>
            )}
          </div>
        )}

        {/* 4. 手动输入连接（已有记住的电脑时可折叠） */}
        {showServerInput && savedHosts.length > 0 && (
          <button
            type="button"
            onClick={() => setShowManual((v) => !v)}
            className="w-full min-h-[44px] py-2 text-xs text-slate-500 hover:text-slate-700 flex items-center justify-center gap-1 cursor-pointer"
          >
            {showManual ? (
              <ChevronUp className="w-4 h-4" />
            ) : (
              <ChevronDown className="w-4 h-4" />
            )}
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
                    className="w-full min-h-[44px] pl-10 pr-4 py-2.5 rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-emerald-500 outline-none text-sm font-mono text-slate-900 transition"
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
                  onChange={(e) => handleDeviceNameChange(e.target.value)}
                  placeholder="例如：我的安卓手机"
                  maxLength={32}
                  className="w-full min-h-[44px] pl-10 pr-4 py-2.5 rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-emerald-500 outline-none text-sm text-slate-900 transition"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                6 位配对码（开放模式可留空）
              </label>
              <input
                ref={pairCodeInputRef}
                type="text"
                inputMode="numeric"
                value={pairCode}
                onChange={(e) => setPairCode(e.target.value.replace(/\s/g, ''))}
                placeholder="输入 6 位数字配对码"
                maxLength={8}
                className="w-full min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-emerald-500 outline-none text-center text-lg tracking-[0.3em] font-mono font-semibold text-slate-900 transition"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full min-h-[48px] py-3 rounded-xl bg-slate-900 [.dark_&]:bg-emerald-600 hover:bg-slate-800 [.dark_&]:hover:bg-emerald-500 active:scale-[0.99] disabled:opacity-60 text-white font-semibold text-sm transition flex items-center justify-center gap-2 cursor-pointer"
            >
              {loading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <ShieldCheck className="w-4 h-4" />
              )}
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
