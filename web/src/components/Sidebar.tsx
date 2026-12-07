import React, { useMemo, useState } from 'react';
import {
  FolderPlus,
  Moon,
  MoreHorizontal,
  Pencil,
  Pin,
  Plus,
  QrCode,
  Search,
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
  onToggleDarkMode: () => void;
  onSearchChange: (q: string) => void;
  onSelectConversation: (id: string) => void;
  onSelectCategory: (id: string) => void;
  onOpenConnect: () => void;
  onCreateConversation: () => void;
  onEditConversation: (conv: Conversation) => void;
  onTogglePin: (conv: Conversation) => void;
  onDeleteConversation: (conv: Conversation) => void;
  onOpenCategoryManager: () => void;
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
  onToggleDarkMode,
  onSearchChange,
  onSelectConversation,
  onSelectCategory,
  onOpenConnect,
  onCreateConversation,
  onEditConversation,
  onTogglePin,
  onDeleteConversation,
  onOpenCategoryManager,
}) => {
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);

  const onlineCount = useMemo(
    () => devices.filter((d) => d.online).length,
    [devices]
  );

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

  return (
    <aside
      className="h-full flex flex-col bg-slate-50 border-r border-slate-200/80 select-none"
      onClick={() => menuOpenId && setMenuOpenId(null)}
    >
      {/* 顶部控制台栏 */}
      <div className="px-4 pt-3.5 pb-3 bg-white border-b border-slate-200/70">
        <div className="flex items-center justify-between gap-2">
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
              <div className="text-[11px] text-slate-500 truncate flex items-center gap-1.5 mt-0.5">
                <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                <span className="truncate">{currentDevice?.name || hostName}</span>
                <span className="text-slate-300">·</span>
                <span className="text-emerald-600 font-medium shrink-0">
                  {onlineCount} 台在线
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={onOpenConnect}
              title="局域网扫码连接与设备管理"
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-medium transition cursor-pointer"
            >
              <QrCode className="w-4 h-4" />
              <span className="hidden sm:inline">设备</span>
            </button>
            <button
              onClick={onToggleDarkMode}
              title={darkMode ? '切换浅色模式' : '切换深色模式'}
              className="p-2 rounded-xl hover:bg-slate-100 text-slate-600 hover:text-slate-900 transition cursor-pointer"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              onClick={onCreateConversation}
              title="新建对话"
              className="p-2 rounded-xl hover:bg-slate-100 text-slate-600 hover:text-slate-900 transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 搜索框 */}
        <div className="mt-3 relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="搜索对话、文字或文件名..."
            className="w-full pl-9 pr-8 py-2 rounded-xl bg-slate-100/90 hover:bg-slate-100 focus:bg-white border border-transparent focus:border-emerald-400 outline-none text-xs text-slate-800 placeholder:text-slate-400 transition"
          />
          {searchQuery && (
            <button
              onClick={() => onSearchChange('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* 分类标签筛选栏 */}
      <div className="px-3 py-2 bg-white/80 border-b border-slate-200/70 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
        <button
          onClick={() => onSelectCategory('all')}
          className={`px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition cursor-pointer ${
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
              key={cat.id}
              onClick={() => onSelectCategory(cat.id)}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap flex items-center gap-1.5 transition cursor-pointer ${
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
          onClick={onOpenCategoryManager}
          title="管理分类"
          className="px-2 py-1 rounded-lg text-xs text-slate-500 hover:text-slate-800 hover:bg-slate-100 whitespace-nowrap flex items-center gap-1 transition shrink-0 cursor-pointer"
        >
          <Settings2 className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 对话列表 & 全局消息搜索结果 */}
      <div className="flex-1 overflow-y-auto px-2 py-2 space-y-1">
        {filteredConversations.length === 0 && searchResults.length === 0 ? (
          <div className="text-center py-12 px-4">
            <div className="text-sm text-slate-400 mb-3">当前分类下还没有对话</div>
            <button
              onClick={onCreateConversation}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-medium shadow-xs transition cursor-pointer"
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
                className={`group relative flex items-center gap-3 px-3 py-2.5 rounded-2xl cursor-pointer transition ${
                  isActive
                    ? 'bg-emerald-500/10 ring-1 ring-emerald-500/25'
                    : 'hover:bg-white hover:shadow-xs'
                }`}
              >
                {/* 图标头像 */}
                <div
                  className={`relative w-11 h-11 rounded-2xl flex items-center justify-center text-xl shrink-0 transition ${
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
                  onClick={(e) => {
                    e.stopPropagation();
                    setMenuOpenId(menuOpenId === conv.id ? null : conv.id);
                  }}
                  className="opacity-100 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 p-2 rounded-xl hover:bg-slate-200/70 active:bg-slate-200 text-slate-500 transition shrink-0 cursor-pointer"
                  title="对话选项"
                >
                  <MoreHorizontal className="w-4 h-4" />
                </button>

                {/* 下拉菜单 */}
                {menuOpenId === conv.id && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="absolute right-2 top-12 z-30 w-36 bg-white rounded-xl shadow-lg border border-slate-200/80 py-1 text-xs text-slate-700"
                  >
                    <button
                      onClick={() => {
                        setMenuOpenId(null);
                        onEditConversation(conv);
                      }}
                      className="w-full px-3 py-2 text-left hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                    >
                      <Pencil className="w-3.5 h-3.5 text-slate-400" />
                      编辑名称/分类
                    </button>
                    <button
                      onClick={() => {
                        setMenuOpenId(null);
                        onTogglePin(conv);
                      }}
                      className="w-full px-3 py-2 text-left hover:bg-slate-50 flex items-center gap-2 cursor-pointer"
                    >
                      <Pin className="w-3.5 h-3.5 text-slate-400" />
                      {conv.pinned ? '取消置顶' : '置顶对话'}
                    </button>
                    <div className="my-1 border-t border-slate-100" />
                    <button
                      onClick={() => {
                        setMenuOpenId(null);
                        onDeleteConversation(conv);
                      }}
                      className="w-full px-3 py-2 text-left hover:bg-rose-50 text-rose-600 flex items-center gap-2 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      删除对话
                    </button>
                  </div>
                )}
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
                  key={item.id}
                  onClick={() => onSelectConversation(item.conversation_id)}
                  className="w-full text-left px-3 py-2 rounded-xl hover:bg-white transition cursor-pointer"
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
      <div className="p-2.5 border-t border-slate-200/70 bg-white">
        <button
          onClick={onCreateConversation}
          className="w-full py-2 rounded-xl border border-dashed border-slate-300 hover:border-emerald-400 hover:bg-emerald-50/60 text-slate-600 hover:text-emerald-700 text-xs font-medium flex items-center justify-center gap-1.5 transition cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          新建分类对话
        </button>
      </div>
    </aside>
  );
};
