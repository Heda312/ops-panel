import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";

type ToastKind = "success" | "error" | "info";

interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

interface ToastContextValue {
  pushToast: (kind: ToastKind, message: string) => void;
}

const ToastContext = createContext<ToastContextValue>({
  pushToast: () => undefined,
});

export function useToast() {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const pushToast = useCallback((kind: ToastKind, message: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const dismiss = (id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  return (
    <ToastContext.Provider value={{ pushToast }}>
      {children}
      <div
        className="fixed bottom-4 right-4 z-[500] flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)] pointer-events-none"
        aria-live="polite"
      >
        {toasts.map((toast) => {
          const icon =
            toast.kind === "success" ? (
              <CheckCircle2 className="w-4 h-4 text-voxel-green shrink-0" />
            ) : toast.kind === "error" ? (
              <AlertCircle className="w-4 h-4 text-lava-coral shrink-0" />
            ) : (
              <Info className="w-4 h-4 text-cube-blue shrink-0" />
            );
          const border =
            toast.kind === "error"
              ? "border-lava-coral"
              : toast.kind === "success"
                ? "border-voxel-green"
                : "border-cube-blue";
          return (
            <div
              key={toast.id}
              className={`pointer-events-auto voxel-card voxel-enter p-3.5 flex items-start gap-2.5 border-l-4 ${border}`}
            >
              {icon}
              <span className="text-sm font-semibold text-ink flex-1 leading-snug">
                {toast.message}
              </span>
              <button
                type="button"
                onClick={() => dismiss(toast.id)}
                className="text-ink-secondary hover:text-ink p-0.5 rounded"
                aria-label="Dismiss notification"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}
