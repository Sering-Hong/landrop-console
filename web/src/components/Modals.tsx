import React, { useEffect, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Laptop,
  Pencil,
  Plus,
  RefreshCw,
  Shield,
  ShieldOff,
  Smartphone,
  Tablet,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import {
  api,
  getFileUrl,
  getSavedHosts,
  getServerBaseUrl,
  isNativeApp,
  switchActiveHost,
} from '../api';
import type {
  Category,
  Conversation,
  DeviceInfo,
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
} from '../utils';

/* ==================== 1. 连接与设备信任管理弹窗 ==================== */
interface ConnectModalProps {
  open: boolean;
  devices: DeviceInfo[];
  currentDeviceId?: string;
  onClose: () => void;
  onNotify: (msg: string) => void;
  onDevicesChanged: () => void;
}

export const ConnectModal: React.FC<ConnectModalProps> = ({
  open,
  devices,
  currentDeviceId,
  onClose,
  onNotify,
  onDevicesChanged,
}) => {
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [stats, setStats] = useState<ServerStats | null>(null);
  const [selectedIp, setSelectedIp] = useState<string>('');
  const [tab, setTab] = useState<'qr' | 'devices'>('qr');
  const [editingDeviceId, setEditingDeviceId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [copiedUrl, setCopiedUrl] = useState(false);

  const loadInfo = async (ip?: string) => {
    try {
      const [data, st] = await Promise.all([
        api.getServerInfo(ip),
        api.getStats(),
      ]);
      setInfo(data);
      setStats(st);
      setSelectedIp(data.selectedIp);
    } catch (err: any) {
      onNotify(err.message || '获取局域网信息失败');
    }
  };

  useEffect(() => {
    if (open) loadInfo(selectedIp || undefined);
  }, [open]);

  if (!open) return null;

  const handleIpChange = (ip: string) => {
    setSelectedIp(ip);
    loadInfo(ip);
  };

  const handleToggleAuthMode = async () => {
    if (!info) return;
    const nextMode = info.authMode === 'trusted' ? 'open' : 'trusted';
    await api.updateSettings({ authMode: nextMode });
    await loadInfo(selectedIp);
    onNotify(
      nextMode === 'trusted'
        ? '已开启信任设备模式（首次需扫码或输入配对码）'
        : '已切换为开放局域网模式（同 Wi-Fi 直接进入）'
    );
  };

  const handleRegenerateCode = async () => {
    await api.updateSettings({ regeneratePairCode: true });
    await loadInfo(selectedIp);
    onNotify('已刷新 6 位配对码（已配对设备不受影响）');
  };

  const handleSaveDeviceName = async (id: string) => {
    if (!editingName.trim()) return;
    await api.renameDevice(id, editingName.trim());
    setEditingDeviceId(null);
    onDevicesChanged();
    await loadInfo(selectedIp);
    onNotify('设备名称已更新');
  };

  const handleRevoke = async (dev: DeviceInfo) => {
    if (!confirm(`确定移除「${dev.name}」的信任授权吗？移除后该设备需重新扫码连接。`)) return;
    await api.revokeDevice(dev.id);
    onDevicesChanged();
    onNotify(`已移除设备「${dev.name}」`);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h3 className="font-bold text-slate-900 text-base">局域网连接与设备管理</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              手机连同一 Wi-Fi 扫码一次即可长期免密使用
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-xl hover:bg-slate-100 text-slate-500 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab 切换 */}
        <div className="px-5 pt-3 flex gap-2">
          <button
            onClick={() => setTab('qr')}
            className={`flex-1 py-2 rounded-xl text-xs font-semibold transition cursor-pointer ${
              tab === 'qr'
                ? 'bg-emerald-500 text-white shadow-xs'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70'
            }`}
          >
            扫码连接新设备
          </button>
          <button
            onClick={() => setTab('devices')}
            className={`flex-1 py-2 rounded-xl text-xs font-semibold transition cursor-pointer ${
              tab === 'devices'
                ? 'bg-emerald-500 text-white shadow-xs'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70'
            }`}
          >
            已信任设备 ({devices.length})
          </button>
        </div>

        <div className="p-5 overflow-y-auto flex-1">
          {tab === 'qr' && info && (
            <div className="space-y-4">
              {/* 网卡选择器（多网卡时显示） */}
              {info.addresses.length > 1 && (
                <div>
                  <label className="block text-xs font-medium text-slate-500 mb-1">
                    选择本机 Wi-Fi 局域网地址
                  </label>
                  <select
                    value={selectedIp}
                    onChange={(e) => handleIpChange(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs bg-slate-50 outline-none focus:border-emerald-500"
                  >
                    {info.addresses.map((a) => (
                      <option key={`${a.interface}-${a.address}`} value={a.address}>
                        {a.address} ({a.interface})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* 二维码卡片 */}
              <div className="flex flex-col sm:flex-row items-center gap-5 bg-slate-50 rounded-2xl p-4 border border-slate-200/70">
                <div className="bg-white p-2.5 rounded-2xl shadow-xs border border-slate-200/70 shrink-0">
                  <img
                    src={info.qrDataUrl}
                    alt="局域网扫码连接"
                    className="w-40 h-40 block"
                  />
                </div>

                <div className="flex-1 min-w-0 space-y-3 text-center sm:text-left">
                  <div>
                    <div className="text-xs font-semibold text-slate-700 flex items-center justify-center sm:justify-start gap-1.5">
                      <Wifi className="w-3.5 h-3.5 text-emerald-500" />
                      本机设备：{info.hostName}
                    </div>
                    <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
                      用手机相机或微信扫一扫，自动完成配对并永久记住本机，之后点开书签/桌面图标直接连。
                    </p>
                  </div>

                  {/* 局域网地址 */}
                  <div className="flex items-center gap-1.5 bg-white px-2.5 py-1.5 rounded-xl border border-slate-200">
                    <span className="text-xs font-mono text-slate-700 truncate flex-1">
                      {info.baseUrl}
                    </span>
                    <button
                      onClick={async () => {
                        await copyToClipboard(info.baseUrl);
                        setCopiedUrl(true);
                        onNotify('已复制局域网地址');
                        setTimeout(() => setCopiedUrl(false), 1500);
                      }}
                      className="p-1 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer"
                      title="复制地址"
                    >
                      {copiedUrl ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>

                  {/* 配对码（仅电脑主机可见与刷新） */}
                  {info.isHost && info.authMode === 'trusted' && info.pairCode && (
                    <div className="flex items-center justify-between bg-emerald-50 border border-emerald-200/70 rounded-xl px-3 py-2">
                      <div>
                        <div className="text-[10px] text-emerald-700">6 位配对码</div>
                        <div className="text-lg font-mono font-bold tracking-widest text-emerald-900">
                          {info.pairCode}
                        </div>
                      </div>
                      <button
                        onClick={handleRegenerateCode}
                        className="p-1.5 rounded-lg hover:bg-emerald-100 text-emerald-700 cursor-pointer"
                        title="刷新配对码"
                      >
                        <RefreshCw className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* 本地存储统计 */}
              {stats && (
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="p-2.5 rounded-2xl bg-slate-50 border border-slate-200/70">
                    <div className="text-sm font-bold text-slate-800">{stats.conversationCount}</div>
                    <div className="text-[11px] text-slate-400">对话数</div>
                  </div>
                  <div className="p-2.5 rounded-2xl bg-slate-50 border border-slate-200/70">
                    <div className="text-sm font-bold text-slate-800">{stats.fileCount}</div>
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
              <div className="flex items-center justify-between p-3.5 rounded-2xl border border-slate-200 bg-white">
                <div className="flex items-center gap-2.5">
                  {info.authMode === 'trusted' ? (
                    <Shield className="w-5 h-5 text-emerald-600 shrink-0" />
                  ) : (
                    <ShieldOff className="w-5 h-5 text-amber-500 shrink-0" />
                  )}
                  <div>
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
                    onClick={handleToggleAuthMode}
                    className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-medium text-slate-700 shrink-0 cursor-pointer"
                  >
                    切换
                  </button>
                )}
              </div>

              {isNativeApp() && (
                <div className="space-y-2 pt-1 border-t border-slate-100">
                  {getSavedHosts().length > 1 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold text-slate-500">
                        一键切换已记住的其他电脑（免重新登录）
                      </div>
                      {getSavedHosts()
                        .filter((h) => h.url !== getServerBaseUrl())
                        .map((h) => (
                          <button
                            key={h.url}
                            onClick={() => {
                              switchActiveHost(h.url);
                              window.location.reload();
                            }}
                            className="w-full px-3 py-2.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-medium flex items-center justify-between cursor-pointer"
                          >
                            <span className="truncate flex items-center gap-1.5">
                              <Laptop className="w-3.5 h-3.5 shrink-0" />
                              切换到：{h.hostName}
                            </span>
                            <span className="text-[10px] font-mono text-emerald-600 shrink-0">
                              {h.url.replace(/^https?:\/\//, '')}
                            </span>
                          </button>
                        ))}
                    </div>
                  )}

                  <button
                    onClick={() => {
                      // 仅打开主机选择/扫码页，绝不清空已保存的多台电脑 token
                      sessionStorage.setItem('landrop_open_picker', '1');
                      window.location.reload();
                    }}
                    className="w-full py-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-xs font-medium text-slate-600 cursor-pointer"
                  >
                    扫码连接新电脑 / 管理我的电脑列表
                  </button>
                </div>
              )}
            </div>
          )}

          {tab === 'devices' && (
            <div className="space-y-2.5">
              {devices.map((dev) => {
                const isEditing = editingDeviceId === dev.id;
                const isCurrent = dev.id === currentDeviceId;
                return (
                  <div
                    key={dev.id}
                    className="p-3 rounded-2xl border border-slate-200/80 bg-slate-50/70 flex items-center justify-between gap-3"
                  >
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
                              onKeyDown={(e) =>
                                e.key === 'Enter' && handleSaveDeviceName(dev.id)
                              }
                              autoFocus
                              className="w-full px-2 py-1 text-xs rounded-lg border border-emerald-400 bg-white outline-none"
                            />
                            <button
                              onClick={() => handleSaveDeviceName(dev.id)}
                              className="px-2 py-1 rounded-lg bg-emerald-500 text-white text-xs cursor-pointer"
                            >
                              保存
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5">
                            <span className="text-sm font-semibold text-slate-800 truncate">
                              {dev.name}
                            </span>
                            {dev.is_host && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 font-medium">
                                本机主机
                              </span>
                            )}
                            {isCurrent && !dev.is_host && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 font-medium">
                                当前设备
                              </span>
                            )}
                          </div>
                        )}
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          {dev.online ? '在线' : `上次活跃 ${formatShortTime(dev.last_seen_at)}`}
                          {dev.ip ? ` · ${dev.ip}` : ''}
                        </div>
                      </div>
                    </div>

                    {!isEditing && (
                      <div className="flex items-center gap-1 shrink-0">
                        {(info?.isHost || isCurrent) && (
                          <button
                            onClick={() => {
                              setEditingDeviceId(dev.id);
                              setEditingName(dev.name);
                            }}
                            className="p-1.5 rounded-lg hover:bg-white text-slate-500 hover:text-slate-800 cursor-pointer"
                            title="重命名设备"
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                        )}
                        {info?.isHost && !dev.is_host && (
                          <button
                            onClick={() => handleRevoke(dev)}
                            className="p-1.5 rounded-lg hover:bg-rose-50 text-slate-400 hover:text-rose-600 cursor-pointer"
                            title="移除信任"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

/* ==================== 2. 新建/编辑对话弹窗 ==================== */
interface ConversationModalProps {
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

  useEffect(() => {
    if (open) {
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

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      await onSave({
        name: name.trim(),
        icon,
        categoryId: categoryId || null,
        description: description.trim(),
        pinned,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[85dvh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between shrink-0">
          <h3 className="font-bold text-slate-900 text-base">
            {editing ? '编辑对话设置' : '新建传输对话'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl hover:bg-slate-100 text-slate-500 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto flex-1">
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
                  className={`h-9 rounded-xl text-lg flex items-center justify-center transition cursor-pointer ${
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
              autoFocus
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-emerald-500 outline-none text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1.5">
              所属分类
            </label>
            <select
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-emerald-500 outline-none text-sm"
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
              className="w-full px-3.5 py-2 rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-emerald-500 outline-none text-xs"
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={pinned}
              onChange={(e) => setPinned(e.target.checked)}
              className="rounded border-slate-300 text-emerald-500 focus:ring-emerald-500"
            />
            置顶此对话到列表顶部
          </label>
        </div>

        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-100 flex justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-xs font-medium text-slate-600 hover:bg-slate-200/60 cursor-pointer"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={saving || !name.trim()}
            className="px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
          >
            {saving ? '保存中...' : editing ? '保存修改' : '立即创建'}
          </button>
        </div>
      </form>
    </div>
  );
};

/* ==================== 3. 分类管理弹窗 ==================== */
interface CategoryModalProps {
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

  if (!open) return null;

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    await onCreate(name.trim(), color);
    setName('');
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[85dvh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between shrink-0">
          <h3 className="font-bold text-slate-900 text-base">管理对话分类</h3>
          <button
            onClick={onClose}
            className="p-1.5 rounded-xl hover:bg-slate-100 text-slate-500 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto flex-1">
          <form onSubmit={handleAdd} className="space-y-3">
            <div className="flex gap-2">
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="输入新分类名称（如：学习资料）"
                maxLength={20}
                className="flex-1 px-3.5 py-2 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 outline-none text-xs"
              />
              <button
                type="submit"
                disabled={!name.trim()}
                className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                添加
              </button>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-slate-500">标签色：</span>
              {CATEGORY_COLORS.map((c) => (
                <button
                  type="button"
                  key={c}
                  onClick={() => setColor(c)}
                  className={`w-5 h-5 rounded-full transition cursor-pointer ${
                    color === c ? 'ring-2 ring-offset-2 ring-slate-800 scale-110' : ''
                  }`}
                  style={{ backgroundColor: c }}
                />
              ))}
            </div>
          </form>

          <div className="space-y-1.5 max-h-60 overflow-y-auto pt-2 border-t border-slate-100">
            {categories.map((cat) => (
              <div
                key={cat.id}
                className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-50"
              >
                <div className="flex items-center gap-2">
                  <span
                    className="w-3 h-3 rounded-full"
                    style={{ backgroundColor: cat.color }}
                  />
                  <span className="text-xs font-medium text-slate-800">
                    {cat.name}
                  </span>
                </div>
                <button
                  onClick={() => onDelete(cat.id)}
                  className="p-1 rounded-lg hover:bg-rose-50 text-slate-400 hover:text-rose-600 cursor-pointer"
                  title="删除分类（不会删除其中的对话）"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

/* ==================== 4. 转发消息弹窗 ==================== */
interface ForwardModalProps {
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
  if (!message) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <h3 className="font-bold text-slate-900 text-sm">转发到其他对话</h3>
          <button
            onClick={onClose}
            className="p-1 rounded-xl hover:bg-slate-100 text-slate-500 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-3 max-h-80 overflow-y-auto space-y-1">
          {conversations
            .filter((c) => c.id !== message.conversation_id)
            .map((c) => (
              <button
                key={c.id}
                onClick={async () => {
                  await onForward(c.id);
                  onClose();
                }}
                className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-emerald-50 text-left transition cursor-pointer"
              >
                <span className="text-lg">{c.icon || '💬'}</span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-slate-800 truncate">
                    {c.name}
                  </div>
                  {c.category_name && (
                    <div className="text-[11px] text-slate-400">{c.category_name}</div>
                  )}
                </div>
              </button>
            ))}
        </div>
      </div>
    </div>
  );
};

/* ==================== 5. 原图全屏灯箱 ==================== */
interface LightboxModalProps {
  images: Message[];
  activeId: string | null;
  onChange: (id: string | null) => void;
}

export const LightboxModal: React.FC<LightboxModalProps> = ({
  images,
  activeId,
  onChange,
}) => {
  const index = images.findIndex((m) => m.id === activeId);
  const current = index >= 0 ? images[index] : null;

  useEffect(() => {
    if (!current) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onChange(null);
      if (e.key === 'ArrowLeft' && index > 0) onChange(images[index - 1].id);
      if (e.key === 'ArrowRight' && index < images.length - 1)
        onChange(images[index + 1].id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current, index, images, onChange]);

  if (!current) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/90 flex flex-col items-center justify-center p-4"
      onClick={() => onChange(null)}
    >
      <div
        className="absolute top-4 inset-x-4 flex items-center justify-between text-white"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="text-xs sm:text-sm truncate max-w-[65%]">
          <span className="font-medium">{current.file_name}</span>
          <span className="text-white/60 ml-2">
            {formatFileSize(current.file_size)} · {index + 1}/{images.length}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <a
            href={getFileUrl(current.id, true)}
            download={current.file_name || undefined}
            className="px-3 py-1.5 rounded-xl bg-white/15 hover:bg-white/25 text-xs font-medium flex items-center gap-1.5"
          >
            <Download className="w-4 h-4" />
            下载原图
          </a>
          <button
            onClick={() => onChange(null)}
            className="p-2 rounded-xl bg-white/15 hover:bg-white/25 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {index > 0 && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            onChange(images[index - 1].id);
          }}
          className="absolute left-4 top-1/2 -translate-y-1/2 p-2.5 rounded-full bg-white/15 hover:bg-white/25 text-white cursor-pointer"
        >
          <ChevronLeft className="w-6 h-6" />
        </button>
      )}

      <img
        src={getFileUrl(current.id)}
        alt={current.file_name || ''}
        onClick={(e) => e.stopPropagation()}
        className="max-h-[82vh] max-w-[92vw] object-contain rounded-lg shadow-2xl"
      />

      {index < images.length - 1 && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            onChange(images[index + 1].id);
          }}
          className="absolute right-4 top-1/2 -translate-y-1/2 p-2.5 rounded-full bg-white/15 hover:bg-white/25 text-white cursor-pointer"
        >
          <ChevronRight className="w-6 h-6" />
        </button>
      )}
    </div>
  );
};
