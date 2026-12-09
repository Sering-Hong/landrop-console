import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  buildWsUrl,
  getSavedHosts,
  getServerBaseUrl,
  isNativeApp,
  probeHost,
  setDeviceToken,
  switchActiveHost,
  upsertSavedHost,
} from './api';
import { ChatArea } from './components/ChatArea';
import { MediaDrawer } from './components/MediaDrawer';
import {
  CategoryModal,
  ConnectModal,
  ConversationModal,
  ForwardModal,
  LightboxModal,
} from './components/Modals';
import { PairingScreen } from './components/PairingScreen';
import { Sidebar } from './components/Sidebar';
import type {
  AuthStatus,
  Category,
  Conversation,
  DeviceInfo,
  Message,
  SearchResult,
} from './types';

export function App() {
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('all');
  const [unreadCounts, setUnreadCounts] = useState<Record<string, number>>({});
  const [canOpenFolder, setCanOpenFolder] = useState(false);
  const [wsConnected, setWsConnected] = useState(true);
  const [darkMode, setDarkMode] = useState<boolean>(
    () => localStorage.getItem('landrop_dark_mode') === '1'
  );

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    localStorage.setItem('landrop_dark_mode', darkMode ? '1' : '0');
  }, [darkMode]);

  // 移动端双视图切换（列表 <-> 聊天）
  const [mobileShowChat, setMobileShowChat] = useState(false);

  // 搜索
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);

  // 上传进度
  const [uploading, setUploading] = useState<{
    percent: number;
    speed: number;
    count: number;
  } | null>(null);

  // 弹窗状态
  const [connectOpen, setConnectOpen] = useState(false);
  const [convModalOpen, setConvModalOpen] = useState(false);
  const [editingConv, setEditingConv] = useState<Conversation | null>(null);
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [mediaDrawerOpen, setMediaDrawerOpen] = useState(false);
  const [forwardingMsg, setForwardingMsg] = useState<Message | null>(null);
  const [lightboxId, setLightboxId] = useState<string | null>(null);

  // Toast 提示
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);

  const activeConvIdRef = useRef<string | null>(null);
  activeConvIdRef.current = activeConvId;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  // 1. 检查认证与设备状态（支持多台电脑自动故障切换，且断网不清空已存 token）
  const checkAuth = useCallback(async () => {
    setAuthLoading(true);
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
      const candidateUrls = [
        ...(currentUrl ? [currentUrl] : []),
        ...savedList.map((h) => h.url).filter((u) => u !== currentUrl),
      ];

      if (candidateUrls.length === 0) {
        setAuthStatus({
          authenticated: false,
          isHost: false,
          authMode: 'trusted',
          hostName: 'LanDrop 主机',
        });
        setAuthLoading(false);
        return;
      }

      // 依次探测当前电脑及其他已保存的电脑（例如 Windows 关机时自动切到在线的 Linux）
      for (const url of candidateUrls) {
        const alive = await probeHost(url, 1800);
        if (!alive) continue;
        switchActiveHost(url);
        try {
          const status = await api.getAuthStatus();
          if (status.authenticated) {
            if (status.token) {
              setDeviceToken(status.token, status.hostName || alive.hostName);
            } else {
              upsertSavedHost({ url, hostName: status.hostName || alive.hostName });
            }
            setAuthStatus(status);
            setAuthLoading(false);
            return;
          }
        } catch (_) {}
      }

      // 所有已记住的电脑都离线或需重新验证：展示主机选择/扫码页（保留已存记录）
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
        setDeviceToken(status.token, status.hostName);
      }
      setAuthStatus(status);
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
  }, [showToast]);

  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  // 2. 加载核心数据（首屏不生成二维码，大幅提速）
  const loadBootstrap = useCallback(async () => {
    try {
      const [catRes, convRes, devRes] = await Promise.all([
        api.getCategories(),
        api.getConversations(),
        api.getDevices(),
      ]);
      setCategories(catRes.categories);
      setConversations(convRes.conversations);
      setDevices(devRes.devices);

      if (authStatus?.isHost) {
        api
          .getServerInfo()
          .then((info) => setCanOpenFolder(info.canOpenFolder))
          .catch(() => {});
      }

      if (!activeConvIdRef.current && convRes.conversations.length > 0) {
        setActiveConvId(convRes.conversations[0].id);
      }
    } catch (err: any) {
      if (err.status === 401) {
        setDeviceToken('');
        checkAuth();
      }
    }
  }, [authStatus?.isHost, checkAuth]);

  useEffect(() => {
    if (authStatus?.authenticated) {
      loadBootstrap();
    }
  }, [authStatus?.authenticated, loadBootstrap]);

  // 3. 加载当前对话最新 40 条消息（避免一次性解码大量原图撑爆手机内存）
  const PAGE_SIZE = 40;
  const loadMessages = useCallback(async (convId: string) => {
    try {
      const res = await api.getMessages(convId, { limit: PAGE_SIZE });
      setMessages(res.messages);
      setHasMoreMessages(res.messages.length >= PAGE_SIZE);
    } catch (err: any) {
      showToast(err.message || '加载消息失败');
    }
  }, [showToast]);

  const handleLoadMore = useCallback(async () => {
    if (!activeConvId || loadingMore || messages.length === 0) return;
    setLoadingMore(true);
    try {
      const oldest = messages[0].created_at;
      const res = await api.getMessages(activeConvId, {
        limit: PAGE_SIZE,
        before: oldest,
      });
      if (res.messages.length === 0) {
        setHasMoreMessages(false);
      } else {
        setMessages((prev) => {
          const seen = new Set(prev.map((m) => m.id));
          const older = res.messages.filter((m) => !seen.has(m.id));
          return [...older, ...prev];
        });
        setHasMoreMessages(res.messages.length >= PAGE_SIZE);
      }
    } catch (err: any) {
      showToast(err.message || '加载更早消息失败');
    } finally {
      setLoadingMore(false);
    }
  }, [activeConvId, loadingMore, messages, showToast]);

  useEffect(() => {
    if (authStatus?.authenticated && activeConvId) {
      loadMessages(activeConvId);
      setUnreadCounts((prev) => {
        if (!prev[activeConvId]) return prev;
        const next = { ...prev };
        delete next[activeConvId];
        return next;
      });
    }
  }, [authStatus?.authenticated, activeConvId, loadMessages]);

  // 4. WebSocket 实时同步（含断线重连 + 心跳）
  useEffect(() => {
    if (!authStatus?.authenticated) return;

    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      const wsUrl = buildWsUrl();

      ws = new WebSocket(wsUrl);

      ws.onopen = () => {
        setWsConnected(true);
        pingTimer = window.setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 25000);
      };

      ws.onmessage = (evt) => {
        try {
          const { event, payload } = JSON.parse(evt.data);
          if (event === 'message:created') {
            const msg: Message = payload.message;
            if (msg.conversation_id === activeConvIdRef.current) {
              setMessages((prev) =>
                prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]
              );
            } else {
              setUnreadCounts((prev) => ({
                ...prev,
                [msg.conversation_id]: (prev[msg.conversation_id] || 0) + 1,
              }));
            }
          } else if (event === 'message:deleted') {
            if (payload.conversationId === activeConvIdRef.current) {
              setMessages((prev) => prev.filter((m) => m.id !== payload.id));
            }
          } else if (event === 'conversation:cleared') {
            if (payload.conversationId === activeConvIdRef.current) {
              setMessages([]);
            }
          } else if (event === 'conversations:updated') {
            setConversations(payload.conversations);
          } else if (event === 'categories:updated') {
            setCategories(payload.categories);
          } else if (event === 'devices:updated') {
            setDevices(payload.devices);
          }
        } catch (_) {}
      };

      ws.onclose = (e) => {
        if (pingTimer) window.clearInterval(pingTimer);
        if (e.code === 4003) {
          // 设备被电脑端撤销信任
          setDeviceToken('');
          checkAuth();
          return;
        }
        if (!disposed) {
          setWsConnected(false);
          reconnectTimer = window.setTimeout(connect, 2500);
        }
      };
    };

    connect();

    // 手机从后台切回前台时，立刻刷新可能僵死的 WebSocket 并同步最新消息
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && !disposed) {
        if (!ws || ws.readyState !== WebSocket.OPEN) {
          if (reconnectTimer) window.clearTimeout(reconnectTimer);
          connect();
        } else {
          try {
            ws.send(JSON.stringify({ type: 'ping' }));
          } catch {
            ws.close();
          }
        }
        if (activeConvIdRef.current) {
          loadMessages(activeConvIdRef.current);
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (pingTimer) window.clearInterval(pingTimer);
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [authStatus?.authenticated, checkAuth, loadMessages]);

  // 5. 全局搜索防抖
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

  // ---------- 交互处理 ----------
  const handleSelectConversation = (id: string) => {
    setActiveConvId(id);
    setMobileShowChat(true);
    setMediaDrawerOpen(false);
  };

  const handleSaveConversation = async (payload: {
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
  };

  const handleTogglePin = async (conv: Conversation) => {
    await api.updateConversation(conv.id, { pinned: !conv.pinned });
    showToast(conv.pinned ? '已取消置顶' : '已置顶对话');
  };

  const handleDeleteConversation = async (conv: Conversation) => {
    if (
      !confirm(
        `确定删除对话「${conv.name}」吗？该对话下的所有聊天记录与本地文件都将被清理。`
      )
    ) {
      return;
    }
    await api.deleteConversation(conv.id);
    if (activeConvId === conv.id) {
      const remaining = conversations.filter((c) => c.id !== conv.id);
      setActiveConvId(remaining[0]?.id || null);
      setMessages([]);
    }
    showToast(`已删除对话「${conv.name}」`);
  };

  const handleClearConversation = async () => {
    if (!activeConversation) return;
    if (
      !confirm(
        `确定清空「${activeConversation.name}」中的所有消息和文件吗？对话本身会保留。`
      )
    ) {
      return;
    }
    await api.clearConversation(activeConversation.id);
    setMessages([]);
    showToast('已清空当前对话记录');
  };

  const handleSendText = async (text: string) => {
    if (!activeConvId) return;
    await api.sendTextMessage(activeConvId, text);
  };

  const handleUploadFiles = async (files: File[], caption: string) => {
    if (!activeConvId || files.length === 0) return;
    setUploading({ percent: 0, speed: 0, count: files.length });
    try {
      await api.uploadFiles(activeConvId, files, caption, (percent, speed) => {
        setUploading({ percent, speed, count: files.length });
      });
      showToast(`成功发送 ${files.length} 个文件`);
    } finally {
      setUploading(null);
    }
  };

  const handleDeleteMessage = useCallback(async (msg: Message) => {
    await api.deleteMessage(msg.id);
    setMessages((prev) => prev.filter((m) => m.id !== msg.id));
  }, []);

  const handleOpenForward = useCallback((msg: Message) => {
    setForwardingMsg(msg);
  }, []);

  const handleOpenPreview = useCallback((msg: Message) => {
    setLightboxId(msg.id);
  }, []);

  const handleForward = async (targetConvId: string) => {
    if (!forwardingMsg) return;
    await api.forwardMessage(forwardingMsg.id, targetConvId);
    const target = conversations.find((c) => c.id === targetConvId);
    showToast(`已转发到「${target?.name || '目标对话'}」`);
  };

  const handleOpenFolder = async () => {
    if (!activeConvId) return;
    const res = await api.openConversationFolder(activeConvId);
    if (!res.ok) {
      showToast(res.message || `本地路径：${res.dir}`);
    }
  };

  if (authLoading) {
    return (
      <div className="h-full w-full flex items-center justify-center bg-slate-50 text-slate-400 text-sm">
        正在连接 LanDrop 控制台...
      </div>
    );
  }

  if (!authStatus?.authenticated) {
    return (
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
        onPaired={checkAuth}
      />
    );
  }

  return (
    <div className="h-full w-full flex flex-col bg-slate-100 overflow-hidden relative">
      {!wsConnected && (
        <div className="w-full px-3 py-1.5 bg-amber-500 text-white text-xs font-medium text-center shrink-0">
          局域网实时连接已断开，正在自动重连...（请检查 Wi-Fi 或电脑端状态）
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
          onToggleDarkMode={() => setDarkMode((d) => !d)}
          onSearchChange={setSearchQuery}
          onSelectConversation={handleSelectConversation}
          onSelectCategory={setSelectedCategoryId}
          onOpenConnect={() => setConnectOpen(true)}
          onCreateConversation={() => {
            setEditingConv(null);
            setConvModalOpen(true);
          }}
          onEditConversation={(conv) => {
            setEditingConv(conv);
            setConvModalOpen(true);
          }}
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
          hasMoreMessages={hasMoreMessages}
          loadingMore={loadingMore}
          currentDevice={authStatus.device}
          canOpenFolder={canOpenFolder}
          uploading={uploading}
          onBackMobile={() => setMobileShowChat(false)}
          onLoadMore={handleLoadMore}
          onSendText={handleSendText}
          onUploadFiles={handleUploadFiles}
          onDeleteMessage={handleDeleteMessage}
          onForwardMessage={handleOpenForward}
          onPreviewImage={handleOpenPreview}
          onOpenMediaDrawer={() => setMediaDrawerOpen(true)}
          onEditConversation={() => {
            if (!activeConversation) return;
            setEditingConv(activeConversation);
            setConvModalOpen(true);
          }}
          onOpenFolder={handleOpenFolder}
          onClearConversation={handleClearConversation}
          onNotify={showToast}
        />
      </main>

      {/* 对话文件库抽屉 */}
      <MediaDrawer
        open={mediaDrawerOpen}
        conversationName={activeConversation?.name || ''}
        messages={messages}
        onClose={() => setMediaDrawerOpen(false)}
        onPreviewImage={(msg) => setLightboxId(msg.id)}
      />

      {/* 弹窗集合 */}
      <ConnectModal
        open={connectOpen}
        devices={devices}
        currentDeviceId={authStatus.device?.id}
        onClose={() => setConnectOpen(false)}
        onNotify={showToast}
        onDevicesChanged={loadBootstrap}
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
        onCreate={async (name, color) => {
          await api.createCategory(name, color);
          showToast(`已添加分类「${name}」`);
        }}
        onDelete={async (id) => {
          await api.deleteCategory(id);
          if (selectedCategoryId === id) setSelectedCategoryId('all');
          showToast('分类已删除');
        }}
      />

      <ForwardModal
        message={forwardingMsg}
        conversations={conversations}
        onClose={() => setForwardingMsg(null)}
        onForward={handleForward}
      />

      <LightboxModal
        images={imageMessages}
        activeId={lightboxId}
        onChange={setLightboxId}
      />

      {/* 轻量 Toast 提示 */}
      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[60] px-4 py-2 rounded-full bg-slate-900/90 text-white text-xs font-medium shadow-lg backdrop-blur-xs pointer-events-none">
          {toast}
        </div>
      )}
      </div>
    </div>
  );
}

export default App;
