import {AlertTriangle, CheckCircle2, Info, X, XCircle} from 'lucide-react';
import {createContext, useCallback, useContext, useState, type ReactNode} from 'react';

type ToastKind = 'success' | 'error' | 'warning' | 'info';

interface ToastItem {
  id: string;
  kind: ToastKind;
  message: string;
}

interface ToastContextValue {
  notify: (message: string, kind?: ToastKind) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({children}: {children: ReactNode}) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const notify = useCallback(
    (message: string, kind: ToastKind = 'info') => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev.slice(-4), {id, kind, message}]);
      window.setTimeout(() => dismiss(id), kind === 'error' ? 6000 : 3800);
    },
    [dismiss]
  );

  return (
    <ToastContext.Provider value={{notify}}>
      {children}
      <div className="pointer-events-none fixed right-4 bottom-4 z-[90] flex w-full max-w-sm flex-col gap-2.5">
        {toasts.map((toast) => {
          const border =
            toast.kind === 'success'
              ? 'border-[#22c55e]/40'
              : toast.kind === 'error'
                ? 'border-[#ef4444]/40'
                : toast.kind === 'warning'
                  ? 'border-[#eab308]/40'
                  : 'border-[#3b82f6]/40';
          const Icon =
            toast.kind === 'success'
              ? CheckCircle2
              : toast.kind === 'error'
                ? XCircle
                : toast.kind === 'warning'
                  ? AlertTriangle
                  : Info;
          const iconColor =
            toast.kind === 'success'
              ? 'text-[#22c55e]'
              : toast.kind === 'error'
                ? 'text-[#ef4444]'
                : toast.kind === 'warning'
                  ? 'text-[#eab308]'
                  : 'text-[#3b82f6]';

          return (
            <div
              key={toast.id}
              role="status"
              className={`animate-toast-in pointer-events-auto flex items-start gap-3 rounded-xl border bg-[#1e2129] px-4 py-3 text-sm text-slate-100 shadow-2xl ${border}`}
            >
              <Icon size={18} className={`mt-0.5 shrink-0 ${iconColor}`} />
              <span className="flex-1 leading-snug">{toast.message}</span>
              <button
                type="button"
                onClick={() => dismiss(toast.id)}
                aria-label="Dismiss notification"
                className="rounded p-0.5 text-slate-400 transition-colors hover:bg-white/5 hover:text-white"
              >
                <X size={15} />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside ToastProvider');
  return ctx;
}
