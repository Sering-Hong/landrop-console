import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDownUp,
  FolderPlus,
  Moon,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Settings,
  Settings2,
  Sun,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type { Category, Conversation, DeviceInfo, SearchResult } from '../types';
import { formatListTime } from '../utils';

interface Props {
  hostName: string;
  currentDevice?: DeviceInfo;
  devices: DeviceInfo[];
  categories: Category[];
  conversations: Conversation[];
  activeConversationId: string | null;
  selectedCategoryId: string;
  unreadCounts: Record<string, number>;
  searchQuery: string;
  searchResults: SearchResult[];
  darkMode: boolean;
  wsConnected?: boolean;
  suppressSafeTop?: boolean;
  activeTransferCount?: number;
  onToggleDarkMode: () => void;
  onSearchChange: (q: string) => void;
  onSelectConversation: (id: string) => void;
  onSelectCategory: (id: string) => void;
  onOpenConnect: () => void;
  onOpenSettings?: () => void;
  onOpenTransfers?: () => void;
  onReconnect?: () => void;
  onCreateConversation: () => void;
  onEditConversation: (conv: Conversation) => void;
  onTogglePin: (conv: Conversation) => void;
  onDeleteConversation: (conv: Conversation) => void;
  onOpenCategoryManager: () => void;
}

interface MenuAnchor {
  conv: Conversation;
  top: number;
  right: number;
  openUpward: boolean;
}

export const Sidebar: React.FC<Props> = ({
  hostName,
  currentDevice,
  devices,
  categories,
  conversations,
  activeConversationId,
  selectedCategoryId,
  unreadCounts,
  searchQuery,
  searchResults,
  darkMode,
  wsConnected = true,
  suppressSafeTop = false,
  activeTransferCount = 0,
  onToggleDarkMode,
  onSearchChange,
  onSelectConversation,
  onSelectCategory,
  onOpenConnect,
  onOpenSettings,
  onOpenTransfers,
  onReconnect,
  onCreateConversation,
  onEditConversation,
  onTogglePin,
  onDeleteConversation,
  onOpenCategoryManager,
}) => {
  const [menuAnchor, setMenuAnchor] = useState<MenuAnchor | null>(null);

  const onlineCount = useMemo(
    () => devices.filter((d) => d.online).length,
    [devices]
  );

  // 键盘 Esc 或窗口缩放时关闭菜单
  useEffect(() => {
    if (!menuAnchor) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuAnchor(null);
    };
    const handleResize = () => setMenuAnchor(null);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleResize);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleResize);
    };
  }, [menuAnchor]);

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return conversations.filter((c) => {
      if (selectedCategoryId !== 'all') {
        if (selectedCategoryId === 'uncategorized') {
          if (c.category_id) return false;
        } else if (c.category_id !== selectedCategoryId) {
          return false;
        }
      }
      if (q) {
        return (
          c.name.toLowerCase().includes(q) ||
          (c.description || '').toLowerCase().includes(q) ||
          (c.category_name || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [conversations, selectedCategoryId, searchQuery]);

  const formatPreview = (conv: Conversation) => {
    const m = conv.last_message;
    if (!m) return conv.description || '暂无消息，点击开始互传';
    if (m.type === 'image') return `[图片] ${m.file_name || ''}`;
    if (m.type === 'video') return `[视频] ${m.file_name || ''}`;
    if (m.type === 'audio') return `[音频] ${m.file_name || ''}`;
    if (m.type === 'file') return `[文件] ${m.file_name || ''}`;
    return m.content.replace(/\n/g, ' ');
  };

  const openConversationMenu = (e: React.MouseEvent<HTMLButtonElement>, conv: Conversation) => {
    e.stopPropagation();
    if (menuAnchor?.conv.id === conv.id) {
      setMenuAnchor(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const menuHeight = 148;
    const openUpward = rect.bottom + menuHeight > window.innerHeight - 12;
    const top = openUpward ? Math.max(12, rect.top - menuHeight - 6) : rect.bottom + 6;
    const right = Math.max(8, window.innerWidth - rect.right);
    setMenuAnchor({ conv, top, right, openUpward });
  };

  const isConnected = wsConnected !== false;
  const hasActiveTransfers = activeTransferCount > 0;

  return (
    <aside
      className="h-full flex flex-col bg-slate-50 border-r border-slate-200/80 select-none"
      onClick={() => menuAnchor && setMenuAnchor(null)}
    >
      {/* 顶部控制台栏 */}
      <div className={`bg-white border-b border-slate-200/70 ${suppressSafeTop ? '' : 'safe-top'}`}>
        <div className="px-3 sm:px-4 pt-3 pb-3">
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center text-white shadow-sm shrink-0">
                <Zap className="w-5 h-5 fill-white" />
              </div>
              <div className="min-w-0">
                <div className="font-bold text-slate-900 text-sm truncate flex items-center gap-1.5">
                  LanDrop
                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200/60">
                    PRO
                  </span>
                </div>
                {isConnected ? (
                  <div className="text-[11px] text-slate-500 truncate flex items-center gap-1.5 mt-0.5">
                    <span className="inline-block w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                    <span className="truncate">{currentDevice?.name || hostName}</span>
                    <span className="text-slate-300 shrink-0">·</span>
                    <span className="text-emerald-600 font-medium shrink-0">
                      {onlineCount} 台在线
                    </span>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onReconnect?.();
                    }}
                    className="text-[11px] text-amber-600 hover:underline truncate flex items-center gap-1 mt-0.5 cursor-pointer"
                    title="点击重新连接主机"
                  >
                    <span className="inline-block w-2 h-2 rounded-full bg-amber-500 shrink-0" />
                    <span className="truncate font-medium">连接已断开 · 点击重连</span>
                    <RefreshCw className="w-3 h-3 shrink-0" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
              {(hasActiveTransfers || onOpenTransfers) && (
                <button
                  type="button"
                  onClick={() => onOpenTransfers?.()}
                  title={hasActiveTransfers ? `传输队列（${activeTransferCount} 进行中）` : '传输队列'}
                  className={`min-w-[36px] min-h-[36px] flex items-center justify-center gap-1 rounded-xl text-xs font-medium transition-colors cursor-pointer ${
                    hasActiveTransfers
                      ? 'px-2.5 bg-emerald-500 hover:bg-emerald-600 text-white shadow-xs'
                      : 'p-2 hover:bg-slate-100 text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <ArrowDownUp className="w-4 h-4 shrink-0" />
                  {hasActiveTransfers && (
                    <span className="tabular-nums font-semibold">{activeTransferCount}</span>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={onOpenConnect}
                title="局域网扫码连接与设备管理"
                className="min-w-[36px] min-h-[36px] flex items-center justify-center gap-1.5 px-2 sm:px-2.5 py-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-medium transition-colors cursor-pointer"
              >
                <QrCode className="w-4 h-4 shrink-0" />
                <span className="hidden sm:inline">设备</span>
              </button>

              {onOpenSettings && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  title="保存目录与偏好设置"
                  className="min-w-[36px] min-h-[36px] flex items-center justify-center p-2 rounded-xl hover:bg-slate-100 text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
                >
                  <Settings className="w-4 h-4" />
                </button>
              )}

              <button
                type="button"
                onClick={onToggleDarkMode}
                title={darkMode ? '切换浅色模式' : '切换深色模式'}
                className="min-w-[36px] min-h-[36px] flex items-center justify-center p-2 rounded-xl hover:bg-slate-100 text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
              >
                {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>

              <button
                type="button"
                onClick={onCreateConversation}
                title="新建对话"
                className="min-w-[36px] min-h-[36px] flex items-center justify-center p-2 rounded-xl hover:bg-slate-100 text-slate-600 hover:text-slate-900 transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* 搜索框 */}
          <div className="mt-3 relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="搜索对话、文字或文件名..."
              className="w-full pl-9 pr-8 py-2 rounded-xl bg-slate-100/90 hover:bg-slate-100 focus:bg-white border border-transparent focus:border-emerald-400 outline-none text-xs text-slate-800 placeholder:text-slate-400 transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 分类标签筛选栏 */}
      <div className="px-3 py-2 bg-white/80 border-b border-slate-200/70 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
        <button
          type="button"
          data-active-pill={selectedCategoryId === 'all' ? 'true' : undefined}
          onClick={() => onSelectCategory('all')}
          className={`px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
            selectedCategoryId === 'all'
              ? 'bg-slate-900 text-white shadow-xs'
              : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70'
          }`}
        >
          全部 ({conversations.length})
        </button>

        {categories.map((cat) => {
          const active = selectedCategoryId === cat.id;
          return (
            <button
              type="button"
              key={cat.id}
              data-active-pill={active ? 'true' : undefined}
              onClick={() => onSelectCategory(cat.id)}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap flex items-center gap-1.5 transition-colors cursor-pointer ${
                active
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70'
              }`}
            >
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: cat.color }}
              />
              {cat.name}
            </button>
          );
        })}

        <button
          type="button"
          onClick={onOpenCategoryManager}
          title="管理分类"
          className="px-2 py-1 rounded-lg text-xs text-slate-500 hover:text-slate-800 hover:bg-slate-100 whitespace-nowrap flex items-center gap-1 transition-colors shrink-0 cursor-pointer"
        >
          <Settings2 className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 对话列表 & 全局消息搜索结果 */}
      <div
        className="flex-1 overflow-y-auto px-2 py-2 space-y-1"
        onScroll={() => menuAnchor && setMenuAnchor(null)}
      >
        {filteredConversations.length === 0 && searchResults.length === 0 ? (
          <div className="text-center py-12 px-4">
            <div className="text-sm text-slate-400 mb-3">当前分类下还没有对话</div>
            <button
              type="button"
              onClick={onCreateConversation}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-medium shadow-xs transition-colors cursor-pointer"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              新建一个对话
            </button>
          </div>
        ) : (
          filteredConversations.map((conv) => {
            const isActive = conv.id === activeConversationId;
            const unread = unreadCounts[conv.id] || 0;
            return (
              <div
                key={conv.id}
                onClick={() => onSelectConversation(conv.id)}
                className={`group relative flex items-center gap-3 px-3 py-2.5 rounded-2xl cursor-pointer transition-colors ${
                  isActive
                    ? 'bg-emerald-500/10 ring-1 ring-emerald-500/25'
                    : 'hover:bg-white'
                }`}
              >
                {/* 图标头像 */}
                <div
                  className={`relative w-11 h-11 rounded-2xl flex items-center justify-center text-xl shrink-0 transition-colors ${
                    isActive
                      ? 'bg-white shadow-xs'
                      : 'bg-white border border-slate-200/70'
                  }`}
                >
                  <span>{conv.icon || '💬'}</span>
                  {unread > 0 && (
                    <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-500 text-white text-[10px] font-bold flex items-center justify-center shadow-xs">
                      {unread > 99 ? '99+' : unread}
                    </span>
                  )}
                </div>

                {/* 中间信息 */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {conv.pinned && (
                        <Pin className="w-3 h-3 text-emerald-600 shrink-0 fill-emerald-600/20" />
                      )}
                      <span
                        className={`text-sm font-semibold truncate ${
                          isActive ? 'text-emerald-950' : 'text-slate-800'
                        }`}
                      >
                        {conv.name}
                      </span>
                    </div>
                    <span className="text-[11px] text-slate-400 shrink-0">
                      {formatListTime(conv.last_message_at)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2 mt-0.5">
                    <p className="text-xs text-slate-500 truncate">
                      {formatPreview(conv)}
                    </p>
                    {conv.category_name && (
                      <span
                        className="text-[10px] px-1.5 py-0.5 rounded-md font-medium shrink-0"
                        style={{
                          backgroundColor: `${conv.category_color || '#10b981'}18`,
                          color: conv.category_color || '#059669',
                        }}
                      >
                        {conv.category_name}
                      </span>
                    )}
                  </div>
                </div>

                {/* 更多操作按钮（移动端常驻可见，避免 hover 点不到） */}
                <button
                  type="button"
                  onClick={(e) => openConversationMenu(e, conv)}
                  className="opacity-100 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 min-w-[36px] min-h-[36px] flex items-center justify-center p-2 rounded-xl hover:bg-slate-200/70 active:bg-slate-200 text-slate-500 transition-colors shrink-0 cursor-pointer"
                  title="对话选项"
                >
                  <MoreHorizontal className="w-4 h-4" />
                </button>
              </div>
            );
          })
        )}

        {/* 全局消息匹配结果 */}
        {searchQuery.trim() && searchResults.length > 0 && (
          <div className="pt-3 mt-2 border-t border-slate-200/70">
            <div className="px-2.5 pb-1.5 text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
              匹配到的历史记录 ({searchResults.length})
            </div>
            <div className="space-y-1">
              {searchResults.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  onClick={() => onSelectConversation(item.conversation_id)}
                  className="w-full text-left px-3 py-2 rounded-xl hover:bg-white transition-colors cursor-pointer"
                >
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span className="font-medium text-slate-700 truncate">
                      {item.conversation_icon} {item.conversation_name}
                    </span>
                    <span className="shrink-0">{formatListTime(item.created_at)}</span>
                  </div>
                  <div className="text-xs text-slate-600 truncate mt-0.5">
                    {item.file_name || item.content}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* 底部新建对话快捷条 */}
      <div className="border-t border-slate-200/70 bg-white safe-bottom">
        <div className="p-2.5">
          <button
            type="button"
            onClick={onCreateConversation}
            className="w-full py-2.5 rounded-xl border border-dashed border-slate-300 hover:border-emerald-400 hover:bg-emerald-50/60 text-slate-600 hover:text-emerald-700 text-xs font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            新建分类对话
          </button>
        </div>
      </div>

      {/* 对话操作菜单：移动端使用固定底部 Action Sheet（永不裁切），桌面端使用智能定位 fixed 浮层 */}
      {menuAnchor && (
        <>
          {/* 移动端底部操作表 */}
          <div
            className="fixed inset-0 z-50 bg-slate-900/45 flex items-end sm:hidden"
            onClick={(e) => {
              e.stopPropagation();
              setMenuAnchor(null);
            }}
          >
            <div
              className="w-full bg-white rounded-t-2xl shadow-2xl border-t border-slate-200 safe-bottom"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-4 pt-3.5 pb-2.5 border-b border-slate-100 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-lg shrink-0">{menuAnchor.conv.icon || '💬'}</span>
                  <span className="text-sm font-semibold text-slate-900 truncate">
                    {menuAnchor.conv.name}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setMenuAnchor(null)}
                  className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-2 space-y-1 text-sm text-slate-700">
                <button
                  type="button"
                  onClick={() => {
                    const target = menuAnchor.conv;
                    setMenuAnchor(null);
                    onEditConversation(target);
                  }}
                  className="w-full px-3.5 py-3 rounded-xl text-left hover:bg-slate-50 active:bg-slate-100 flex items-center gap-3 transition-colors cursor-pointer"
                >
                  <Pencil className="w-4 h-4 text-slate-400 shrink-0" />
                  编辑名称/分类
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const target = menuAnchor.conv;
                    setMenuAnchor(null);
                    onTogglePin(target);
                  }}
                  className="w-full px-3.5 py-3 rounded-xl text-left hover:bg-slate-50 active:bg-slate-100 flex items-center gap-3 transition-colors cursor-pointer"
                >
                  <Pin className="w-4 h-4 text-slate-400 shrink-0" />
                  {menuAnchor.conv.pinned ? '取消置顶' : '置顶对话'}
                </button>
                <div className="my-1 border-t border-slate-100" />
                <button
                  type="button"
                  onClick={() => {
                    const target = menuAnchor.conv;
                    setMenuAnchor(null);
                    onDeleteConversation(target);
                  }}
                  className="w-full px-3.5 py-3 rounded-xl text-left hover:bg-rose-50 active:bg-rose-100 text-rose-600 flex items-center gap-3 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-4 h-4 shrink-0" />
                  删除对话
                </button>
              </div>
            </div>
          </div>

          {/* 桌面端智能定位弹出菜单（脱离 overflow-y-auto 容器避免底部截断） */}
          <div
            className="hidden sm:block fixed inset-0 z-50"
            onClick={(e) => {
              e.stopPropagation();
              setMenuAnchor(null);
            }}
          >
            <div
              style={{ top: menuAnchor.top, right: menuAnchor.right }}
              onClick={(e) => e.stopPropagation()}
              className="fixed z-50 w-40 bg-white rounded-xl shadow-xl border border-slate-200/80 py-1 text-xs text-slate-700"
            >
              <button
                type="button"
                onClick={() => {
                  const target = menuAnchor.conv;
                  setMenuAnchor(null);
                  onEditConversation(target);
                }}
                className="w-full px-3 py-2 text-left hover:bg-slate-50 flex items-center gap-2 transition-colors cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5 text-slate-400" />
                编辑名称/分类
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = menuAnchor.conv;
                  setMenuAnchor(null);
                  onTogglePin(target);
                }}
                className="w-full px-3 py-2 text-left hover:bg-slate-50 flex items-center gap-2 transition-colors cursor-pointer"
              >
                <Pin className="w-3.5 h-3.5 text-slate-400" />
                {menuAnchor.conv.pinned ? '取消置顶' : '置顶对话'}
              </button>
              <div className="my-1 border-t border-slate-100" />
              <button
                type="button"
                onClick={() => {
                  const target = menuAnchor.conv;
                  setMenuAnchor(null);
                  onDeleteConversation(target);
                }}
                className="w-full px-3 py-2 text-left hover:bg-rose-50 text-rose-600 flex items-center gap-2 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                删除对话
              </button>
            </div>
          </div>
        </>
      )}
    </aside>
  );
};
