import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  buildWsUrl,
  findSavedHostByServerId,
  getSavedHosts,
  getServerBaseUrl,
  isNativeApp,
  migrateHostUrl,
  probeHostsParallel,
  setDeviceToken,
  switchActiveHost,
  upsertSavedHost,
} from './api';
import { ChatArea } from './components/ChatArea';
import { ConfirmModal } from './components/ConfirmModal';
import { MediaDrawer } from './components/MediaDrawer';
import {
  CategoryModal,
  ConnectModal,
  ConversationModal,
  ForwardModal,
  LightboxModal,
} from './components/Modals';
import { PairingScreen } from './components/PairingScreen';
import { SettingsModal } from './components/SettingsModal';
import { Sidebar } from './components/Sidebar';
import { TransferDrawer } from './components/TransferDrawer';
import { useActiveDownloadCount } from './downloadManager';
import {
  discoverLanServers,
  moveToBackground,
  onAppResumed,
  onBackButton,
  onNetworkChanged,
  setTransferActive,
  syncSystemBars,
} from './nativeBridge';
import type {
  AuthStatus,
  Category,
  Conversation,
  DeviceInfo,
  Message,
  SearchResult,
  UploadTask,
} from './types';

const PAGE_SIZE = 40;

interface ConfirmDialogState {
  title: string;
  description?: string;
  confirmText?: string;
  danger?: boolean;
  onConfirm: () => Promise<void> | void;
}

export function App() {
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [pairingNotice, setPairingNotice] = useState<string | undefined>(undefined);
  const [connectionEpoch, setConnectionEpoch] = useState(0);

  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('all');
  const [unreadCounts, setUnreadCounts] = useState<Record<string, number>>({});
  const [canOpenFolder, setCanOpenFolder] = useState(false);
  const [wsConnected, setWsConnected] = useState(true);
  const [rediscovering, setRediscovering] = useState(false);
  const [darkMode, setDarkMode] = useState<boolean>(
    () => localStorage.getItem('landrop_dark_mode') === '1'
  );

  // 移动端双视图切换（列表 <-> 聊天）
  const [mobileShowChat, setMobileShowChat] = useState(false);

  // 搜索
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);

  // 上传任务（支持缩略图准备态、进度、速度、取消）
  const [uploadTask, setUploadTask] = useState<UploadTask | null>(null);
  const uploadAbortRef = useRef<(() => void) | null>(null);
  const activeUploadIdRef = useRef<string | null>(null);

  // 弹窗与抽屉状态
  const [connectOpen, setConnectOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [transferDrawerOpen, setTransferDrawerOpen] = useState(false);
  const [convModalOpen, setConvModalOpen] = useState(false);
  const [editingConv, setEditingConv] = useState<Conversation | null>(null);
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [mediaDrawerOpen, setMediaDrawerOpen] = useState(false);
  const [forwardingMsg, setForwardingMsg] = useState<Message | null>(null);
  const [lightboxId, setLightboxId] = useState<string | null>(null);
  const [lightboxOverrideImages, setLightboxOverrideImages] = useState<Message[] | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null);

  // Toast 提示
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);

  const activeConvIdRef = useRef<string | null>(null);
  activeConvIdRef.current = activeConvId;

  const messagesRef = useRef<Message[]>([]);
  messagesRef.current = messages;

  const authStatusRef = useRef<AuthStatus | null>(null);
  authStatusRef.current = authStatus;

  const rediscoveringRef = useRef(false);
  const lastBackPressRef = useRef(0);
  const bootstrapSeqRef = useRef(0);
  const lastResumeSyncRef = useRef(0);

  const activeDownloadCount = useActiveDownloadCount();
  const activeTransferCount =
    activeDownloadCount +
    (uploadTask && (uploadTask.status === 'preparing' || uploadTask.status === 'uploading')
      ? 1
      : 0);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  // 同步深色模式与原生系统状态栏/导航栏颜色
  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    localStorage.setItem('landrop_dark_mode', darkMode ? '1' : '0');
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute('content', darkMode ? '#0f172a' : '#ffffff');
    }
  }, [darkMode]);

  useEffect(() => {
    if (!isNativeApp()) return;
    if (lightboxId) {
      void syncSystemBars(true, '#000000', '#000000');
    } else if (darkMode) {
      void syncSystemBars(true, '#0f172a', '#0f172a');
    } else {
      void syncSystemBars(false, '#ffffff', '#ffffff');
    }
  }, [darkMode, lightboxId]);

  // 自动尝试通过 UDP/子网扫描找回同 serverId（或已配对）的电脑新 IP
  const attemptLanAutoRediscover = useCallback(
    async (silent = false): Promise<AuthStatus | null> => {
      if (!isNativeApp() || rediscoveringRef.current) return null;
      rediscoveringRef.current = true;
      setRediscovering(true);
      try {
        const discovered = await discoverLanServers({
          timeoutMs: 1400,
          includeSubnetScan: true,
        });
        if (!discovered.length) return null;

        const savedHosts = getSavedHosts();
        const currentServerId = authStatusRef.current?.serverId;

        // 优先匹配当前 serverId，其次匹配其他已配对保存过的电脑
        const prioritized = [...discovered].sort((a, b) => {
          const aCur = currentServerId && a.serverId === currentServerId ? 2 : 0;
          const bCur = currentServerId && b.serverId === currentServerId ? 2 : 0;
          if (aCur !== bCur) return bCur - aCur;
          const aKnown = a.serverId && savedHosts.some((h) => h.serverId === a.serverId && h.token) ? 1 : 0;
          const bKnown = b.serverId && savedHosts.some((h) => h.serverId === b.serverId && h.token) ? 1 : 0;
          return bKnown - aKnown;
        });

        for (const server of prioritized) {
          const matched = server.serverId
            ? findSavedHostByServerId(server.serverId)
            : savedHosts.find((h) => h.url === server.url);
          if (!matched && server.authMode !== 'open') continue;

          if (server.serverId && matched) {
            migrateHostUrl(server.serverId, server.url, server.hostName);
          } else {
            switchActiveHost(server.url);
          }

          try {
            const status = await api.getAuthStatus();
            if (status.authenticated) {
              const sid = status.serverId || server.serverId;
              if (status.token) {
                setDeviceToken(status.token, status.hostName || server.hostName, sid);
              } else {
                upsertSavedHost({
                  url: server.url,
                  hostName: status.hostName || server.hostName,
                  serverId: sid,
                });
              }
              setAuthStatus(status);
              setCanOpenFolder(Boolean(status.canOpenFolder));
              setConnectionEpoch((n) => n + 1);
              if (!silent) {
                showToast(`已自动重连到「${status.hostName || server.hostName}」`);
              }
              return status;
            }
          } catch (_) {
            // 继续尝试下一个发现的主机
          }
        }
        return null;
      } catch (_) {
        return null;
      } finally {
        rediscoveringRef.current = false;
        setRediscovering(false);
      }
    },
    [showToast]
  );

  // 1. 检查认证与设备状态（并行探测 + 切网自动局域网发现无感续连）
  const checkAuth = useCallback(async () => {
    setAuthLoading(true);
    setPairingNotice(undefined);
    const native = isNativeApp();

    if (native) {
      if (sessionStorage.getItem('landrop_open_picker') === '1') {
        sessionStorage.removeItem('landrop_open_picker');
        setAuthStatus({
          authenticated: false,
          isHost: false,
          authMode: 'trusted',
          hostName: 'LanDrop 主机',
        });
        setAuthLoading(false);
        return;
      }

      const currentUrl = getServerBaseUrl();
      const savedList = getSavedHosts();
      const candidateSet = new Set<string>();
      if (currentUrl) candidateSet.add(currentUrl);
      for (const h of savedList) {
        if (h.url) candidateSet.add(h.url);
        for (const extra of h.knownUrls || []) {
          if (extra) candidateSet.add(extra);
        }
      }
      const candidateUrls = Array.from(candidateSet).slice(0, 8);

      // 1A. 并行快速探测所有已知候选地址（毫秒级响应，不再串行卡顿！）
      if (candidateUrls.length > 0) {
        const probeResults = await probeHostsParallel(candidateUrls, 1500);
        const reachable = probeResults.filter(
          (item): item is { url: string; result: NonNullable<typeof item.result> } =>
            item.result !== null
        );
        // 优先尝试当前激活地址
        reachable.sort((a, b) => (a.url === currentUrl ? -1 : b.url === currentUrl ? 1 : 0));

        for (const { url: hitUrl, result: hit } of reachable) {
          if (hit.serverId && findSavedHostByServerId(hit.serverId)) {
            migrateHostUrl(hit.serverId, hitUrl, hit.hostName);
          } else {
            switchActiveHost(hitUrl);
          }
          try {
            const status = await api.getAuthStatus();
            if (status.authenticated) {
              const sid = status.serverId || hit.serverId;
              if (status.token) {
                setDeviceToken(status.token, status.hostName || hit.hostName, sid);
              } else {
                upsertSavedHost({
                  url: hitUrl,
                  hostName: status.hostName || hit.hostName,
                  serverId: sid,
                });
              }
              setAuthStatus(status);
              setCanOpenFolder(Boolean(status.canOpenFolder));
              setConnectionEpoch((n) => n + 1);
              setAuthLoading(false);
              return;
            }
            // 当前显式选中的主机在线但未配对：直接停留在该主机的配对页，绝不默默跳回别的电脑
            if (hitUrl === currentUrl) {
              setAuthStatus({
                ...status,
                authenticated: false,
                hostName: status.hostName || hit.hostName || 'LanDrop 主机',
                authMode:
                  status.authMode || (hit.authMode === 'open' ? 'open' : 'trusted'),
                serverId: status.serverId || hit.serverId,
              });
              setAuthLoading(false);
              return;
            }
          } catch (_) {}
        }
      }

      // 1B. 所有历史地址都不可达（例如刚切换了共同 Wi-Fi/热点）-> 立即走原生 UDP/子网自动发现
      if (savedList.length > 0) {
        const recovered = await attemptLanAutoRediscover(true);
        if (recovered?.authenticated) {
          setAuthLoading(false);
          return;
        }
      }

      setAuthStatus({
        authenticated: false,
        isHost: false,
        authMode: 'trusted',
        hostName: 'LanDrop 主机',
      });
      setAuthLoading(false);
      return;
    }

    try {
      const status = await api.getAuthStatus();
      if (status.token) {
        setDeviceToken(status.token, status.hostName, status.serverId);
      }
      setAuthStatus(status);
      setCanOpenFolder(Boolean(status.canOpenFolder));
      if (status.authenticated) {
        setConnectionEpoch((n) => n + 1);
      }
    } catch (err: any) {
      setAuthStatus({
        authenticated: false,
        isHost: false,
        authMode: 'trusted',
        hostName: 'LanDrop 主机',
      });
      showToast(err.message || '连接电脑主机失败，请检查地址和 Wi-Fi');
    } finally {
      setAuthLoading(false);
    }
  }, [attemptLanAutoRediscover, showToast]);

  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  // 2. 加载核心数据（不再在首屏调用 /api/server-info 生成二维码）
  const loadBootstrap = useCallback(async () => {
    const seq = ++bootstrapSeqRef.current;
    try {
      const [catRes, convRes, devRes] = await Promise.all([
        api.getCategories(),
        api.getConversations(),
        api.getDevices(),
      ]);
      if (seq !== bootstrapSeqRef.current) return;

      setCategories(catRes.categories);
      setConversations(convRes.conversations);
      setDevices(devRes.devices);

      // 仅在桌面宽屏下默认选中首个对话；手机端停留在会话列表，避免隐藏 DOM 预加载图片
      const isDesktopViewport = window.innerWidth >= 768;
      if (isDesktopViewport && !activeConvIdRef.current && convRes.conversations.length > 0) {
        setActiveConvId(convRes.conversations[0].id);
      } else if (
        activeConvIdRef.current &&
        !convRes.conversations.some((c) => c.id === activeConvIdRef.current)
      ) {
        setActiveConvId(isDesktopViewport ? convRes.conversations[0]?.id || null : null);
        setMessages([]);
      }
    } catch (err: any) {
      if (seq !== bootstrapSeqRef.current) return;
      if (err.status === 401) {
        setDeviceToken('');
        checkAuth();
      }
    }
  }, [checkAuth]);

  useEffect(() => {
    if (authStatus?.authenticated) {
      setCanOpenFolder(Boolean(authStatus.canOpenFolder));
      loadBootstrap();
    }
  }, [authStatus?.authenticated, authStatus?.canOpenFolder, connectionEpoch, loadBootstrap]);

  // 3. 加载消息（支持保留分页历史与对象引用稳定性）
  const loadMessages = useCallback(
    async (convId: string, opts?: { mergeLatestOnly?: boolean }) => {
      const mergeLatest = Boolean(opts?.mergeLatestOnly);
      if (!mergeLatest) {
        setLoadingMessages(true);
      }
      try {
        const res = await api.getMessages(convId, { limit: PAGE_SIZE });
        if (activeConvIdRef.current !== convId) return;

        if (mergeLatest) {
          setMessages((prev) => {
            if (res.messages.length === 0) return [];
            if (prev.length === 0) return res.messages;
            const prevById = new Map(prev.map((m) => [m.id, m]));
            const incomingIds = new Set(res.messages.map((m) => m.id));
            // 保留已加载的更早分页消息 + 复用未变化对象的引用
            const mergedLatest = res.messages.map((m) => {
              const old = prevById.get(m.id);
              if (
                old &&
                old.content === m.content &&
                old.thumb_path === m.thumb_path &&
                old.file_size === m.file_size
              ) {
                return old;
              }
              return m;
            });
            if (res.hasMore === false) {
              if (
                mergedLatest.length === prev.length &&
                mergedLatest.every((m, idx) => m === prev[idx])
              ) {
                return prev;
              }
              return mergedLatest;
            }
            const oldestLatestTime = res.messages[0]?.created_at ?? Number.MAX_SAFE_INTEGER;
            const preservedOlder = prev.filter(
              (m) => !incomingIds.has(m.id) && m.created_at <= oldestLatestTime
            );
            const combined = [...preservedOlder, ...mergedLatest];
            if (
              combined.length === prev.length &&
              combined.every((m, idx) => m === prev[idx])
            ) {
              return prev;
            }
            return combined;
          });
          if (res.messages.length === 0 || res.hasMore === false) {
            setHasMoreMessages(false);
          }
        } else {
          setMessages(res.messages);
          setHasMoreMessages(
            typeof res.hasMore === 'boolean' ? res.hasMore : res.messages.length >= PAGE_SIZE
          );
        }
      } catch (err: any) {
        if (!mergeLatest) {
          showToast(err.message || '加载消息失败');
        }
      } finally {
        if (!mergeLatest && activeConvIdRef.current === convId) {
          setLoadingMessages(false);
        }
      }
    },
    [showToast]
  );

  const handleLoadMore = useCallback(async () => {
    const convId = activeConvIdRef.current;
    const currentMsgs = messagesRef.current;
    if (!convId || loadingMore || currentMsgs.length === 0) return;
    setLoadingMore(true);
    try {
      const oldest = currentMsgs[0];
      const res = await api.getMessages(convId, {
        limit: PAGE_SIZE,
        before: oldest.created_at,
        beforeId: oldest.id,
      });
      if (activeConvIdRef.current !== convId) return;
      if (res.messages.length === 0) {
        setHasMoreMessages(false);
      } else {
        setMessages((prev) => {
          const seen = new Set(prev.map((m) => m.id));
          const older = res.messages.filter((m) => !seen.has(m.id));
          return older.length > 0 ? [...older, ...prev] : prev;
        });
        setHasMoreMessages(
          typeof res.hasMore === 'boolean' ? res.hasMore : res.messages.length >= PAGE_SIZE
        );
      }
    } catch (err: any) {
      showToast(err.message || '加载更早消息失败');
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore, showToast]);

  useEffect(() => {
    if (authStatus?.authenticated && activeConvId) {
      // 切换对话时立刻清空旧对话残留，避免闪现
      setMessages([]);
      setHasMoreMessages(false);
      loadMessages(activeConvId);
      setUnreadCounts((prev) => {
        if (!prev[activeConvId]) return prev;
        const next = { ...prev };
        delete next[activeConvId];
        return next;
      });
    }
  }, [authStatus?.authenticated, activeConvId, connectionEpoch, loadMessages]);

  // 4. WebSocket 实时同步（Pong 超时检测 + 4001/4003 鉴权处理 + 切网/切前台自动发现续连）
  const forceReconnectRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (!authStatus?.authenticated) {
      setWsConnected(true);
      return;
    }

    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let pongTimer: number | null = null;
    let consecutiveFailures = 0;
    let hadDisconnected = false;
    let disposed = false;

    const clearHeartbeat = () => {
      if (pingTimer) {
        window.clearInterval(pingTimer);
        pingTimer = null;
      }
      if (pongTimer) {
        window.clearTimeout(pongTimer);
        pongTimer = null;
      }
    };

    const sendPingWithTimeout = () => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      if (pongTimer) return; // 已有正在等待的 pong
      try {
        ws.send(JSON.stringify({ type: 'ping' }));
        pongTimer = window.setTimeout(() => {
          pongTimer = null;
          // 半开僵死连接，立即主动断开以触发重连/局域网重发现
          try {
            ws?.close();
          } catch (_) {}
        }, 15000); // 大文件传输占满 Wi-Fi 时应答会变慢，太短会误判断线
      } catch {
        try {
          ws.close();
        } catch (_) {}
      }
    };

    const appendMessages = (incoming: Message[]) => {
      if (!incoming.length) return;
      const curConvId = activeConvIdRef.current;
      const forActive = incoming.filter((m) => m.conversation_id === curConvId);
      if (forActive.length > 0) {
        setMessages((prev) => {
          const seen = new Set(prev.map((m) => m.id));
          const added = forActive.filter((m) => !seen.has(m.id));
          return added.length > 0 ? [...prev, ...added] : prev;
        });
      }
      const unreadAdds: Record<string, number> = {};
      for (const m of incoming) {
        if (m.conversation_id !== curConvId) {
          unreadAdds[m.conversation_id] = (unreadAdds[m.conversation_id] || 0) + 1;
        }
      }
      if (Object.keys(unreadAdds).length > 0) {
        setUnreadCounts((prev) => {
          const next = { ...prev };
          for (const [cid, cnt] of Object.entries(unreadAdds)) {
            next[cid] = (next[cid] || 0) + cnt;
          }
          return next;
        });
      }
    };

    const connect = () => {
      if (disposed) return;
      if (reconnectTimer) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      clearHeartbeat();
      if (ws) {
        try {
          ws.onclose = null;
          ws.onerror = null;
          ws.onmessage = null;
          ws.close();
        } catch (_) {}
        ws = null;
      }

      const wsUrl = buildWsUrl();
      let socket: WebSocket;
      try {
        socket = new WebSocket(wsUrl);
      } catch {
        hadDisconnected = true;
        setWsConnected(false);
        reconnectTimer = window.setTimeout(connect, 2500);
        return;
      }
      ws = socket;

      socket.onopen = () => {
        if (disposed || ws !== socket) return;
        const shouldReconcile = hadDisconnected;
        hadDisconnected = false;
        consecutiveFailures = 0;
        setWsConnected(true);
        pingTimer = window.setInterval(() => {
          sendPingWithTimeout();
        }, 20000);
        if (shouldReconcile) {
          void loadBootstrap();
          if (activeConvIdRef.current) {
            lastResumeSyncRef.current = Date.now();
            void loadMessages(activeConvIdRef.current, { mergeLatestOnly: true });
          }
        }
      };

      socket.onmessage = (evt) => {
        if (disposed || ws !== socket) return;
        // 收到任意服务端数据即证明连接存活
        if (pongTimer) {
          window.clearTimeout(pongTimer);
          pongTimer = null;
        }
        try {
          const parsed = JSON.parse(evt.data);
          const { event, payload } = parsed;
          if (event === 'pong') return;
          if (event === 'message:created' && payload?.message) {
            appendMessages([payload.message]);
          } else if (event === 'messages:batch_created' && Array.isArray(payload?.messages)) {
            appendMessages(payload.messages);
          } else if (event === 'message:deleted') {
            if (payload?.conversationId === activeConvIdRef.current) {
              setMessages((prev) => prev.filter((m) => m.id !== payload.id));
            }
          } else if (event === 'conversation:cleared') {
            if (payload?.conversationId === activeConvIdRef.current) {
              setMessages([]);
              setHasMoreMessages(false);
            }
          } else if (event === 'conversations:updated' && Array.isArray(payload?.conversations)) {
            const nextConvs = payload.conversations as Conversation[];
            setConversations(nextConvs);
            if (
              activeConvIdRef.current &&
              !nextConvs.some((c) => c.id === activeConvIdRef.current)
            ) {
              setActiveConvId(null);
              setMessages([]);
              setHasMoreMessages(false);
              setMobileShowChat(false);
            }
          } else if (event === 'categories:updated' && Array.isArray(payload?.categories)) {
            setCategories(payload.categories);
          } else if (event === 'devices:updated' && Array.isArray(payload?.devices)) {
            setDevices(payload.devices);
          } else if (event === 'settings:updated' && payload) {
            const s = payload.settings || payload;
            setAuthStatus((prev) => {
              if (!prev) return prev;
              const nextHostName =
                typeof s.hostName === 'string' && s.hostName.trim()
                  ? s.hostName.trim()
                  : prev.hostName;
              const nextAuthMode =
                s.authMode === 'open' || s.authMode === 'trusted'
                  ? s.authMode
                  : prev.authMode;
              if (nextHostName === prev.hostName && nextAuthMode === prev.authMode) {
                return prev;
              }
              return { ...prev, hostName: nextHostName, authMode: nextAuthMode };
            });
          } else if (event === 'network:changed' && Array.isArray(payload?.addresses)) {
            const sid = payload.serverId || authStatusRef.current?.serverId;
            const curUrl = getServerBaseUrl();
            if (sid && curUrl) {
              let port = Number(payload.port) || 17890;
              try {
                const parsedUrl = new URL(curUrl);
                if (!payload.port && parsedUrl.port) port = Number(parsedUrl.port);
              } catch (_) {}
              const lanUrls = (payload.addresses as Array<string | { address?: string }>)
                .map((item) => (typeof item === 'string' ? item : item?.address || '').trim())
                .filter(Boolean)
                .map((ip) => `http://${ip}:${port}`);
              if (lanUrls.length > 0) {
                upsertSavedHost({
                  url: curUrl,
                  hostName: authStatusRef.current?.hostName,
                  serverId: sid,
                  knownUrls: lanUrls,
                });
              }
            }
          }
        } catch (_) {}
      };

      socket.onerror = () => {
        // onclose 会统一接管重连
      };

      socket.onclose = (e) => {
        if (ws !== socket) return;
        clearHeartbeat();
        if (e.code === 4001 || e.code === 4003) {
          setWsConnected(false);
          setDeviceToken('');
          showToast(e.code === 4003 ? '此设备已被电脑端移除信任，请重新配对' : '设备登录态已失效，请重新配对');
          checkAuth();
          return;
        }
        if (disposed) return;

        hadDisconnected = true;
        setWsConnected(false);
        consecutiveFailures += 1;

        // 安卓端第 2 次失败及之后每隔 3 次失败周期性触发局域网发现，兼容电脑切换 Wi-Fi 慢于手机的场景
        if (
          isNativeApp() &&
          consecutiveFailures >= 2 &&
          (consecutiveFailures - 2) % 3 === 0
        ) {
          void attemptLanAutoRediscover(false).then((recovered) => {
            if (!recovered && !disposed) {
              reconnectTimer = window.setTimeout(connect, 3000);
            }
          });
          return;
        }

        const delay = Math.min(2000 * Math.pow(1.4, Math.min(consecutiveFailures - 1, 4)), 8000);
        reconnectTimer = window.setTimeout(connect, delay);
      };
    };

    const syncActiveOnResume = () => {
      const convId = activeConvIdRef.current;
      if (!convId) return;
      const now = Date.now();
      if (now - lastResumeSyncRef.current < 500) return;
      lastResumeSyncRef.current = now;
      void loadMessages(convId, { mergeLatestOnly: true });
    };

    const triggerImmediateRecovery = (alsoRediscover = false) => {
      if (disposed) return;
      if (ws && ws.readyState === WebSocket.OPEN) {
        sendPingWithTimeout();
      } else if (ws && ws.readyState === WebSocket.CONNECTING) {
        // 正在握手中，避免打断当前连接
      } else {
        consecutiveFailures = 0;
        connect();
      }
      if (alsoRediscover && isNativeApp()) {
        void attemptLanAutoRediscover(false);
      }
    };

    forceReconnectRef.current = () => {
      if (isNativeApp()) {
        void attemptLanAutoRediscover(false).then((recovered) => {
          if (!recovered) triggerImmediateRecovery(false);
        });
      } else {
        triggerImmediateRecovery(false);
      }
    };

    connect();

    // 页面可见性变化 & 浏览器 online 事件
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && !disposed) {
        triggerImmediateRecovery(false);
        syncActiveOnResume();
      }
    };
    const onOnline = () => {
      if (!disposed) {
        triggerImmediateRecovery(true);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);

    // 原生 Android 切网回调（Wi-Fi 切换/热点切换立即感知）与 onResume
    const unsubNetwork = onNetworkChanged((info) => {
      if (disposed) return;
      if (!info.connected) {
        hadDisconnected = true;
        setWsConnected(false);
        return;
      }
      // 网络切好后先探活当前 socket，同时若已断线则立刻局域网重发现
      if (!ws || (ws.readyState !== WebSocket.OPEN && ws.readyState !== WebSocket.CONNECTING)) {
        void attemptLanAutoRediscover(false).then((recovered) => {
          if (!recovered && !disposed) connect();
        });
      } else if (ws.readyState === WebSocket.OPEN) {
        sendPingWithTimeout();
      }
    });

    const unsubResume = onAppResumed(() => {
      if (disposed) return;
      triggerImmediateRecovery(false);
      syncActiveOnResume();
    });

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      unsubNetwork();
      unsubResume();
      clearHeartbeat();
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (ws) {
        try {
          ws.onclose = null;
          ws.close();
        } catch (_) {}
      }
    };
  }, [
    authStatus?.authenticated,
    connectionEpoch,
    attemptLanAutoRediscover,
    checkAuth,
    loadBootstrap,
    loadMessages,
    showToast,
  ]);

  // 5. Android 系统返回键分层拦截栈（单次注册 + Ref 读取，无重新订阅空窗期，优先级严格对齐 z-index 层级）
  const backStackRef = useRef({
    confirmState,
    lightboxId,
    connectOpen,
    convModalOpen,
    catModalOpen,
    forwardingMsg,
    settingsOpen,
    transferDrawerOpen,
    mediaDrawerOpen,
    mobileShowChat,
    showToast,
  });
  backStackRef.current = {
    confirmState,
    lightboxId,
    connectOpen,
    convModalOpen,
    catModalOpen,
    forwardingMsg,
    settingsOpen,
    transferDrawerOpen,
    mediaDrawerOpen,
    mobileShowChat,
    showToast,
  };

  useEffect(() => {
    if (!isNativeApp()) return;
    return onBackButton(() => {
      // 若 PairingScreen 正在展示 QrScannerModal，由其自身接管返回键关闭扫码器
      if (document.querySelector('[data-qr-scanner="true"]')) {
        return;
      }
      const s = backStackRef.current;
      // z-[70]: 确认框
      if (s.confirmState) {
        setConfirmState(null);
        return;
      }
      // z-[60]: 原图灯箱
      if (s.lightboxId) {
        setLightboxId(null);
        setLightboxOverrideImages(null);
        return;
      }
      // z-50: 模态弹窗
      if (s.connectOpen) {
        setConnectOpen(false);
        return;
      }
      if (s.convModalOpen) {
        setConvModalOpen(false);
        return;
      }
      if (s.catModalOpen) {
        setCatModalOpen(false);
        return;
      }
      if (s.forwardingMsg) {
        setForwardingMsg(null);
        return;
      }
      if (s.settingsOpen) {
        setSettingsOpen(false);
        return;
      }
      // z-40: 侧边抽屉
      if (s.transferDrawerOpen) {
        setTransferDrawerOpen(false);
        return;
      }
      if (s.mediaDrawerOpen) {
        setMediaDrawerOpen(false);
        return;
      }
      // 基础视图：移动端聊天页返回会话列表
      if (s.mobileShowChat) {
        setMobileShowChat(false);
        return;
      }
      const now = Date.now();
      if (now - lastBackPressRef.current < 2000) {
        void moveToBackground();
      } else {
        lastBackPressRef.current = now;
        s.showToast('再按一次返回桌面');
      }
    });
  }, []);

  // 6. 全局搜索防抖
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q || !authStatus?.authenticated) {
      setSearchResults([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.searchMessages(q);
        setSearchResults(res.results);
      } catch (_) {}
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchQuery, authStatus?.authenticated]);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeConvId) || null,
    [conversations, activeConvId]
  );

  const imageMessages = useMemo(
    () => messages.filter((m) => m.type === 'image'),
    [messages]
  );

  // ---------- 稳定化交互回调 ----------
  const handleToggleDarkMode = useCallback(() => {
    setDarkMode((d) => !d);
  }, []);

  const handleBackMobile = useCallback(() => {
    setMobileShowChat(false);
  }, []);

  const handleOpenMediaDrawer = useCallback(() => {
    setMediaDrawerOpen(true);
  }, []);

  const handleOpenSettings = useCallback(() => {
    setSettingsOpen(true);
  }, []);

  const handleOpenTransfers = useCallback(() => {
    setTransferDrawerOpen(true);
  }, []);

  const handleOpenConnect = useCallback(() => {
    setConnectOpen(true);
  }, []);

  const handleManualReconnect = useCallback(() => {
    showToast(isNativeApp() ? '正在搜索局域网电脑并重连...' : '正在尝试重新连接...');
    forceReconnectRef.current();
  }, [showToast]);

  const handleHostSwitched = useCallback(() => {
    bootstrapSeqRef.current += 1;
    setConnectOpen(false);
    setSettingsOpen(false);
    setTransferDrawerOpen(false);
    setMediaDrawerOpen(false);
    setLightboxId(null);
    setLightboxOverrideImages(null);
    setMobileShowChat(false);
    setActiveConvId(null);
    setMessages([]);
    setConversations([]);
    setAuthStatus(null);
    void checkAuth();
  }, [checkAuth]);

  const handleSwitchToPairing = useCallback(() => {
    setConnectOpen(false);
    setSettingsOpen(false);
    setMediaDrawerOpen(false);
    setMobileShowChat(false);
    setPairingNotice('请选择或扫描局域网中的电脑进行连接');
    setAuthStatus({
      authenticated: false,
      isHost: false,
      authMode: 'trusted',
      hostName: 'LanDrop 主机',
    });
  }, []);

  const handlePaired = useCallback(
    (result?: { authStatus?: AuthStatus }) => {
      setPairingNotice(undefined);
      if (result?.authStatus?.authenticated) {
        setAuthStatus(result.authStatus);
        setCanOpenFolder(Boolean(result.authStatus.canOpenFolder));
        setAuthLoading(false);
        setConnectionEpoch((n) => n + 1);
      } else {
        void checkAuth();
      }
    },
    [checkAuth]
  );

  const handleSelectConversation = useCallback((id: string) => {
    setActiveConvId(id);
    setMobileShowChat(true);
    setMediaDrawerOpen(false);
  }, []);

  const handleCreateConversationClick = useCallback(() => {
    setEditingConv(null);
    setConvModalOpen(true);
  }, []);

  const handleEditConversationFromSidebar = useCallback((conv: Conversation) => {
    setEditingConv(conv);
    setConvModalOpen(true);
  }, []);

  const handleEditActiveConversation = useCallback(() => {
    if (!activeConversation) return;
    setEditingConv(activeConversation);
    setConvModalOpen(true);
  }, [activeConversation]);

  const handleSaveConversation = useCallback(
    async (payload: {
      name: string;
      icon: string;
      categoryId: string | null;
      description: string;
      pinned: boolean;
    }) => {
      if (editingConv) {
        await api.updateConversation(editingConv.id, payload);
        showToast('对话设置已更新');
      } else {
        const created = await api.createConversation(payload);
        setActiveConvId(created.id);
        setMobileShowChat(true);
        showToast(`已创建对话「${created.name}」`);
      }
    },
    [editingConv, showToast]
  );

  const handleTogglePin = useCallback(
    async (conv: Conversation) => {
      try {
        await api.updateConversation(conv.id, { pinned: !conv.pinned });
        showToast(conv.pinned ? '已取消置顶' : '已置顶对话');
      } catch (err: any) {
        showToast(err?.message || '操作失败，请检查网络连接');
      }
    },
    [showToast]
  );

  const handleDeleteConversation = useCallback(
    (conv: Conversation) => {
      setConfirmState({
        title: `删除对话「${conv.name}」`,
        description: '该对话下的所有聊天记录与未被转发引用的本地文件都将被清理，无法恢复。',
        confirmText: '确认删除',
        danger: true,
        onConfirm: async () => {
          await api.deleteConversation(conv.id);
          if (activeConvIdRef.current === conv.id) {
            setActiveConvId(null);
            setMessages([]);
            setMobileShowChat(false);
          }
          setConfirmState(null);
          showToast(`已删除对话「${conv.name}」`);
        },
      });
    },
    [showToast]
  );

  const handleClearConversation = useCallback(() => {
    if (!activeConversation) return;
    const conv = activeConversation;
    setConfirmState({
      title: `清空「${conv.name}」`,
      description: '确定清空此对话中的所有消息和文件吗？对话本身会保留。',
      confirmText: '确认清空',
      danger: true,
      onConfirm: async () => {
        await api.clearConversation(conv.id);
        setMessages([]);
        setHasMoreMessages(false);
        setConfirmState(null);
        showToast('已清空当前对话记录');
      },
    });
  }, [activeConversation, showToast]);

  const handleSendText = useCallback(async (text: string) => {
    const convId = activeConvIdRef.current;
    if (!convId) return;
    const res = await api.sendTextMessage(convId, text);
    if (res?.message && activeConvIdRef.current === convId) {
      setMessages((prev) =>
        prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]
      );
    }
  }, []);

  const handleCancelUpload = useCallback(() => {
    if (uploadAbortRef.current) {
      uploadAbortRef.current();
      uploadAbortRef.current = null;
      showToast('已取消上传');
    }
  }, [showToast]);

  const handleUploadFiles = useCallback(
    async (files: File[], caption: string) => {
      const convId = activeConvIdRef.current;
      if (!convId || files.length === 0) return;

      const totalBytes = files.reduce((sum, f) => sum + (f.size || 0), 0);
      const taskId = `upload-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      activeUploadIdRef.current = taskId;
      setUploadTask({
        id: taskId,
        fileCount: files.length,
        currentFileName: files[0]?.name,
        loadedBytes: 0,
        totalBytes,
        percent: 0,
        speedBytesPerSec: 0,
        status: 'preparing',
      });

      const handle = api.uploadFilesWithHandle(
        convId,
        files,
        caption,
        (percent, speedBytesPerSec, detail) => {
          if (activeUploadIdRef.current !== taskId) return;
          const name = files[detail?.fileIndex ?? 0]?.name;
          setUploadTask({
            id: taskId,
            fileCount: files.length,
            currentFileName:
              detail?.stage === 'retrying' ? `网络中断，正在第 ${detail.attempt} 次重试：${name}` : name,
            loadedBytes: detail?.loadedBytes ?? 0,
            totalBytes: detail?.totalBytes || totalBytes,
            percent,
            speedBytesPerSec,
            status: detail?.stage === 'preparing' ? 'preparing' : 'uploading',
          });
        }
      );

      uploadAbortRef.current = handle.abort;
      const appendSent = (sent?: Message[]) => {
        if (!sent?.length || activeConvIdRef.current !== convId) return;
        setMessages((prev) => {
          const seen = new Set(prev.map((m) => m.id));
          const added = sent.filter((m) => m.conversation_id === convId && !seen.has(m.id));
          return added.length > 0 ? [...prev, ...added] : prev;
        });
      };
      void setTransferActive(true);
      try {
        const res = await handle.promise;
        appendSent(res.messages);
        showToast(`成功发送 ${files.length} 个文件`);
      } catch (err: any) {
        appendSent(err?.uploadedMessages);
        const sentCount = err?.uploadedFiles?.length || 0;
        if (sentCount > 0 && !err?.aborted) {
          err.message = `已发送 ${sentCount}/${files.length} 个，其余失败：${err.message}`;
        }
        throw err;
      } finally {
        void setTransferActive(false);
        if (activeUploadIdRef.current === taskId) {
          activeUploadIdRef.current = null;
          uploadAbortRef.current = null;
          setUploadTask(null);
        }
      }
    },
    [showToast]
  );

  const handleDeleteMessage = useCallback(
    (msg: Message) => {
      const label =
        msg.type === 'text'
          ? '这条文字消息'
          : `「${msg.file_name || '该文件'}」`;
      setConfirmState({
        title: '删除消息',
        description: `确定删除${label}吗？未转发到其他对话的本地文件也会一并清理。`,
        confirmText: '删除',
        danger: true,
        onConfirm: async () => {
          await api.deleteMessage(msg.id);
          setMessages((prev) => prev.filter((m) => m.id !== msg.id));
          setConfirmState(null);
          showToast('消息已删除');
        },
      });
    },
    [showToast]
  );

  const handleOpenForward = useCallback((msg: Message) => {
    setForwardingMsg(msg);
  }, []);

  const handleOpenPreview = useCallback((msg: Message, galleryImages?: Message[]) => {
    setLightboxOverrideImages(galleryImages && galleryImages.length > 0 ? galleryImages : null);
    setLightboxId(msg.id);
  }, []);

  const handleLightboxChange = useCallback((id: string | null) => {
    setLightboxId(id);
    if (id === null) {
      setLightboxOverrideImages(null);
    }
  }, []);

  const handleForward = useCallback(
    async (targetConvId: string) => {
      if (!forwardingMsg) return;
      await api.forwardMessage(forwardingMsg.id, targetConvId);
      const target = conversations.find((c) => c.id === targetConvId);
      showToast(`已转发到「${target?.name || '目标对话'}」`);
    },
    [forwardingMsg, conversations, showToast]
  );

  const handleOpenFolder = useCallback(async () => {
    const convId = activeConvIdRef.current;
    if (!convId) return;
    try {
      const res = await api.openConversationFolder(convId);
      if (!res.ok) {
        showToast(res.message || `本地路径：${res.dir}`);
      }
    } catch (err: any) {
      showToast(err?.message || '打开目录失败');
    }
  }, [showToast]);

  const handleCreateCategory = useCallback(
    async (name: string, color: string) => {
      await api.createCategory(name, color);
      showToast(`已添加分类「${name}」`);
    },
    [showToast]
  );

  const handleDeleteCategory = useCallback(
    async (id: string) => {
      await api.deleteCategory(id);
      if (selectedCategoryId === id) setSelectedCategoryId('all');
      showToast('分类已删除');
    },
    [selectedCategoryId, showToast]
  );

  if (authLoading) {
    return (
      <div className="h-full w-full flex flex-col items-center justify-center gap-3 bg-slate-50 text-slate-500 text-sm px-6 text-center safe-top safe-bottom">
        <div className="w-8 h-8 rounded-full border-2 border-emerald-500 border-t-transparent animate-spin" />
        <div className="font-medium">
          {rediscovering ? '正在自动发现局域网电脑...' : '正在连接 LanDrop 控制台...'}
        </div>
      </div>
    );
  }

  if (!authStatus?.authenticated) {
    return (
      <>
        <PairingScreen
          authStatus={
            authStatus || {
              authenticated: false,
              isHost: false,
              authMode: 'trusted',
              hostName: 'LanDrop 主机',
            }
          }
          needServerUrl={isNativeApp()}
          onPaired={handlePaired}
          onToast={showToast}
          initialMessage={pairingNotice}
        />
        {toast && (
          <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[80] max-w-[90vw] safe-top pointer-events-none">
            <div className="px-4 py-2 rounded-full bg-slate-900 text-white text-xs font-medium shadow-lg text-center">
              {toast}
            </div>
          </div>
        )}
      </>
    );
  }

  return (
    <div className="h-full w-full flex flex-col bg-slate-100 overflow-hidden relative">
      {!wsConnected && (
        <div className="w-full px-3 py-2 bg-amber-500 text-white text-xs font-medium flex flex-wrap items-center justify-center gap-2 shrink-0 safe-top">
          <span>
            {rediscovering
              ? '正在自动扫描局域网寻找电脑新 IP...'
              : '局域网连接已断开（若刚切换 Wi-Fi，可点右侧自动重连）'}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleManualReconnect}
              disabled={rediscovering}
              className="px-2.5 py-1 rounded-md bg-white/20 hover:bg-white/30 active:bg-white/40 text-white font-semibold disabled:opacity-60"
            >
              {rediscovering ? '扫描中...' : '立即重连'}
            </button>
            <button
              type="button"
              onClick={handleOpenConnect}
              className="px-2.5 py-1 rounded-md bg-white text-amber-700 font-semibold"
            >
              切换电脑
            </button>
          </div>
        </div>
      )}

      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        {/* 左侧边栏：桌面端常驻，移动端未打开聊天时显示 */}
        <div
          className={`w-full md:w-80 lg:w-[340px] h-full shrink-0 ${
            mobileShowChat ? 'hidden md:block' : 'block'
          }`}
        >
          <Sidebar
            hostName={authStatus.hostName}
            currentDevice={authStatus.device}
            devices={devices}
            categories={categories}
            conversations={conversations}
            activeConversationId={activeConvId}
            selectedCategoryId={selectedCategoryId}
            unreadCounts={unreadCounts}
            searchQuery={searchQuery}
            searchResults={searchResults}
            darkMode={darkMode}
            wsConnected={wsConnected}
            suppressSafeTop={!wsConnected}
            activeTransferCount={activeTransferCount}
            onToggleDarkMode={handleToggleDarkMode}
            onSearchChange={setSearchQuery}
            onSelectConversation={handleSelectConversation}
            onSelectCategory={setSelectedCategoryId}
            onOpenConnect={handleOpenConnect}
            onOpenSettings={handleOpenSettings}
            onOpenTransfers={handleOpenTransfers}
            onReconnect={handleManualReconnect}
            onCreateConversation={handleCreateConversationClick}
            onEditConversation={handleEditConversationFromSidebar}
            onTogglePin={handleTogglePin}
            onDeleteConversation={handleDeleteConversation}
            onOpenCategoryManager={() => setCatModalOpen(true)}
          />
        </div>

        {/* 右侧主聊天区 */}
        <main
          className={`flex-1 h-full min-w-0 ${
            mobileShowChat ? 'block' : 'hidden md:block'
          }`}
        >
          <ChatArea
            conversation={activeConversation}
            messages={messages}
            loadingMessages={loadingMessages}
            hasMore={hasMoreMessages}
            loadingMore={loadingMore}
            currentDevice={authStatus.device}
            canOpenFolder={canOpenFolder}
            uploadTask={uploadTask}
            wsConnected={wsConnected}
            suppressSafeTop={!wsConnected}
            onBackMobile={handleBackMobile}
            onLoadMore={handleLoadMore}
            onSendText={handleSendText}
            onUploadFiles={handleUploadFiles}
            onCancelUpload={handleCancelUpload}
            onDeleteMessage={handleDeleteMessage}
            onForwardMessage={handleOpenForward}
            onOpenLightbox={handleOpenPreview}
            onOpenMediaDrawer={handleOpenMediaDrawer}
            onEditConversation={handleEditActiveConversation}
            onOpenFolder={handleOpenFolder}
            onClearMessages={handleClearConversation}
            onToast={showToast}
            onOpenTransfers={handleOpenTransfers}
            onOpenSettings={handleOpenSettings}
            onReconnect={handleManualReconnect}
          />
        </main>

        {/* 对话文件库抽屉 */}
        <MediaDrawer
          open={mediaDrawerOpen}
          conversationId={activeConvId || undefined}
          conversationName={activeConversation?.name || ''}
          messages={messages}
          onClose={() => setMediaDrawerOpen(false)}
          onPreviewImage={handleOpenPreview}
          onOpenSettings={handleOpenSettings}
          onToast={showToast}
        />

        {/* 传输任务抽屉（上传 + 下载实时进度/速度/取消/打开文件） */}
        <TransferDrawer
          open={transferDrawerOpen}
          onClose={() => setTransferDrawerOpen(false)}
          uploadTask={uploadTask}
          onCancelUpload={handleCancelUpload}
          onOpenSettings={() => {
            setTransferDrawerOpen(false);
            setSettingsOpen(true);
          }}
          onToast={showToast}
        />

        {/* 统一保存位置与体验设置 */}
        <SettingsModal
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          darkMode={darkMode}
          onToggleDarkMode={handleToggleDarkMode}
          onToast={showToast}
          onOpenConnect={handleOpenConnect}
        />

        {/* 连接与设备管理 */}
        <ConnectModal
          open={connectOpen}
          devices={devices}
          currentDeviceId={authStatus.device?.id}
          wsConnected={wsConnected}
          onClose={() => setConnectOpen(false)}
          onNotify={showToast}
          onDevicesChanged={loadBootstrap}
          onHostSwitched={handleHostSwitched}
          onSwitchToPairing={handleSwitchToPairing}
        />

        <ConversationModal
          open={convModalOpen}
          editing={editingConv}
          categories={categories}
          defaultCategoryId={selectedCategoryId}
          onClose={() => setConvModalOpen(false)}
          onSave={handleSaveConversation}
        />

        <CategoryModal
          open={catModalOpen}
          categories={categories}
          onClose={() => setCatModalOpen(false)}
          onCreate={handleCreateCategory}
          onDelete={handleDeleteCategory}
        />

        <ForwardModal
          message={forwardingMsg}
          conversations={conversations}
          onClose={() => setForwardingMsg(null)}
          onForward={handleForward}
        />

        <LightboxModal
          images={lightboxOverrideImages || imageMessages}
          activeId={lightboxId}
          onChange={handleLightboxChange}
          conversationName={activeConversation?.name || ''}
          onToast={showToast}
        />

        {/* 自定义移动端友好确认框（替代原生 window.confirm） */}
        <ConfirmModal
          open={Boolean(confirmState)}
          title={confirmState?.title || ''}
          description={confirmState?.description}
          confirmText={confirmState?.confirmText}
          danger={confirmState?.danger}
          onConfirm={() => confirmState?.onConfirm()}
          onCancel={() => setConfirmState(null)}
        />

        {/* 轻量顶部 Toast 提示（不遮挡输入栏，不使用高开销 backdrop-blur） */}
        {toast && (
          <div className="fixed top-14 left-1/2 -translate-x-1/2 z-[80] max-w-[90vw] safe-top pointer-events-none">
            <div className="px-4 py-2 rounded-full bg-slate-900 text-white text-xs font-medium shadow-lg text-center">
              {toast}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default App;
