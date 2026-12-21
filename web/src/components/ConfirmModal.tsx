import React, { useEffect, useState } from 'react';
import { AlertTriangle, HelpCircle, Loader2, X } from 'lucide-react';

export interface ConfirmModalProps {
  open: boolean;
  title: string;
  description?: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  loading?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  open,
  title,
  description,
  confirmText = '确认',
  cancelText = '取消',
  danger = false,
  loading = false,
  onConfirm,
  onCancel,
}) => {
  const [pending, setPending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const isBusy = Boolean(loading || pending);

  useEffect(() => {
    if (open) {
      setPending(false);
      setErrorMsg(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isBusy) {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, isBusy, onCancel]);

  if (!open) return null;

  const handleConfirm = async () => {
    if (isBusy) return;
    setErrorMsg(null);
    setPending(true);
    try {
      await onConfirm();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '操作失败，请重试';
      setErrorMsg(msg);
    } finally {
      setPending(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] bg-slate-900/50 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={() => {
        if (!isBusy) onCancel();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-modal-title"
    >
      <div
        className="w-full sm:max-w-sm bg-white rounded-t-3xl sm:rounded-3xl shadow-xl border border-slate-200 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 pt-5 pb-4">
          <div className="flex items-start gap-3.5">
            <div
              className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 ${
                danger
                  ? 'bg-rose-50 text-rose-600 border border-rose-200/70'
                  : 'bg-emerald-50 text-emerald-600 border border-emerald-200/70'
              }`}
            >
              {danger ? (
                <AlertTriangle className="w-5 h-5" />
              ) : (
                <HelpCircle className="w-5 h-5" />
              )}
            </div>

            <div className="min-w-0 flex-1 pt-0.5">
              <div className="flex items-start justify-between gap-2">
                <h3
                  id="confirm-modal-title"
                  className="font-bold text-slate-900 text-base leading-snug"
                >
                  {title}
                </h3>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={onCancel}
                  className="-mt-1 -mr-1.5 min-w-[44px] min-h-[44px] rounded-xl hover:bg-slate-100 text-slate-500 flex items-center justify-center disabled:opacity-40 cursor-pointer"
                  aria-label="关闭"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {description && (
                <p className="text-xs sm:text-sm text-slate-500 mt-1.5 leading-relaxed">
                  {description}
                </p>
              )}
            </div>
          </div>

          {errorMsg && (
            <div className="mt-3 px-3 py-2 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-600">
              {errorMsg}
            </div>
          )}
        </div>

        <div className="bg-slate-50 border-t border-slate-100 safe-bottom">
          <div className="px-5 py-3.5 flex items-center gap-2.5">
            <button
              type="button"
              disabled={isBusy}
              onClick={onCancel}
              className="flex-1 min-h-[44px] px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-sm font-medium transition disabled:opacity-50 cursor-pointer"
            >
              {cancelText}
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={handleConfirm}
              className={`flex-1 min-h-[44px] px-4 rounded-xl text-white text-sm font-semibold transition flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer ${
                danger
                  ? 'bg-rose-500 hover:bg-rose-600 active:bg-rose-700'
                  : 'bg-emerald-500 hover:bg-emerald-600 active:bg-emerald-700'
              }`}
            >
              {isBusy && <Loader2 className="w-4 h-4 animate-spin" />}
              {confirmText}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
