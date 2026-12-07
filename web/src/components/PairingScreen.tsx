import React, { useEffect, useState } from 'react';
import { Globe, Laptop, ShieldCheck, Smartphone, Wifi, Zap } from 'lucide-react';
import {
  api,
  getServerBaseUrl,
  isNativeApp,
  setDeviceToken,
  setServerBaseUrl,
} from '../api';
import type { AuthStatus } from '../types';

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
  const [serverUrl, setServerUrl] = useState(getServerBaseUrl() || '');
  const [deviceName, setDeviceName] = useState(
    authStatus.suggestedDeviceName || '我的手机'
  );
  const [pairCode, setPairCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // 若扫码链接自带 ?pair=xxxxxx，自动完成一次配对并记住设备
  useEffect(() => {
    if (showServerInput && !getServerBaseUrl()) return;
    const params = new URLSearchParams(window.location.search);
    const codeFromUrl = params.get('pair');
    if (codeFromUrl && codeFromUrl.trim()) {
      setPairCode(codeFromUrl.trim());
      (async () => {
        setLoading(true);
        setError('');
        try {
          const res = await api.pairDevice(
            codeFromUrl.trim(),
            authStatus.suggestedDeviceName || '我的手机'
          );
          setDeviceToken(res.token);
          window.history.replaceState({}, '', window.location.pathname);
          onPaired();
        } catch (err: any) {
          setError(err.message || '自动配对失败，请核对电脑端配对码');
        } finally {
          setLoading(false);
        }
      })();
    }
  }, [authStatus.suggestedDeviceName, onPaired, showServerInput]);

  // 支持直接粘贴完整扫码链接（自动提取地址与配对码）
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (showServerInput) {
      if (!serverUrl.trim()) {
        setError('请输入电脑端显示的局域网地址（例如 192.168.1.100:17890）');
        return;
      }
      setServerBaseUrl(serverUrl.trim());
    }

    setLoading(true);
    setError('');
    try {
      // 如果是开放局域网模式且没填配对码，直接试探 auth/status
      if (!pairCode.trim()) {
        const st = await api.getAuthStatus();
        if (st.authenticated) {
          if (st.token) setDeviceToken(st.token);
          onPaired();
          return;
        }
        setError('请输入电脑端显示的 6 位配对码');
        return;
      }

      const res = await api.pairDevice(pairCode.trim(), deviceName.trim() || '我的设备');
      setDeviceToken(res.token);
      if (window.location.search) {
        window.history.replaceState({}, '', window.location.pathname);
      }
      onPaired();
    } catch (err: any) {
      setError(err.message || '连接或配对失败，请确认手机与电脑在同一 Wi-Fi 下');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="h-full w-full flex items-center justify-center bg-gradient-to-br from-emerald-50 via-slate-50 to-teal-50 p-4 overflow-y-auto">
      <div className="w-full max-w-md bg-white rounded-3xl shadow-xl shadow-slate-200/70 border border-slate-100 p-6 sm:p-8">
        <div className="flex flex-col items-center text-center mb-6">
          <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center text-white shadow-lg shadow-emerald-500/25 mb-4">
            <Zap className="w-7 h-7 fill-white" />
          </div>
          <h1 className="text-xl font-bold text-slate-900">
            {showServerInput ? '连接到电脑端 LanDrop' : `连接到 ${authStatus.hostName}`}
          </h1>
          <p className="text-sm text-slate-500 mt-1.5 flex items-center gap-1.5">
            <Wifi className="w-4 h-4 text-emerald-500" />
            同 Wi-Fi 局域网安全直连 · 一次配对永久免密
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {showServerInput && (
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1.5">
                电脑端局域网地址（在电脑左上角「设备」中查看）
              </label>
              <div className="relative">
                <Globe className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={serverUrl}
                  onChange={(e) => handleServerUrlChange(e.target.value)}
                  placeholder="例如：192.168.1.100:17890"
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/15 outline-none text-sm font-mono transition"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1.5">
              给本设备起个名字（便于识别）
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
                className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/15 outline-none text-sm transition"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1.5">
              6 位配对码（开放模式可留空）
            </label>
            <input
              type="text"
              inputMode="numeric"
              value={pairCode}
              onChange={(e) => setPairCode(e.target.value.replace(/\s/g, ''))}
              placeholder="输入 6 位数字配对码"
              maxLength={8}
              className="w-full px-4 py-3 rounded-xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/15 outline-none text-center text-xl tracking-[0.35em] font-mono font-semibold transition"
            />
          </div>

          {error && (
            <div className="text-xs text-rose-600 bg-rose-50 border border-rose-100 rounded-xl px-3.5 py-2.5">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-3 rounded-xl bg-emerald-500 hover:bg-emerald-600 active:scale-[0.99] disabled:opacity-60 text-white font-semibold text-sm shadow-md shadow-emerald-500/25 transition flex items-center justify-center gap-2 cursor-pointer"
          >
            <ShieldCheck className="w-4 h-4" />
            {loading ? '正在连接并记住本设备...' : '信任并连接'}
          </button>
        </form>

        <p className="text-[11px] text-slate-400 text-center mt-5 leading-relaxed">
          {showServerInput
            ? '配对成功后将长期记住电脑地址与设备身份，下次打开 App 自动免密直连。'
            : '提示：配对成功后可将本网页「添加到主屏幕」，下次像 App 一样点开即用，无需重复扫码。'}
        </p>
      </div>
    </div>
  );
};
