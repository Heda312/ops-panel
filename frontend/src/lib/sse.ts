import { useEffect, useRef, useState } from "react";

export interface UseSSEOptions<T> {
  url: string | null;
  eventName?: string;
  enabled?: boolean;
  onMessage: (data: T) => void;
  onError?: (err: string) => void;
}

/**
 * Managed EventSource hook with guaranteed unmount cleanup to prevent leaked SSE connections.
 */
export function useSSE<T>({
  url,
  eventName = "message",
  enabled = true,
  onMessage,
  onError,
}: UseSSEOptions<T>): { connected: boolean } {
  const [connected, setConnected] = useState(false);
  const onMessageRef = useRef(onMessage);
  const onErrorRef = useRef(onError);
  onMessageRef.current = onMessage;
  onErrorRef.current = onError;

  useEffect(() => {
    if (!url || !enabled) {
      setConnected(false);
      return;
    }

    const source = new EventSource(url, { withCredentials: true });

    const handleOpen = () => setConnected(true);
    const handleEvent = (ev: MessageEvent) => {
      try {
        const parsed = JSON.parse(ev.data) as T;
        onMessageRef.current(parsed);
      } catch {
        // Ignore malformed frame
      }
    };
    const handleErrorEvent = (ev: Event) => {
      if (ev instanceof MessageEvent && ev.data) {
        try {
          const parsed = JSON.parse(ev.data) as { error?: string };
          if (parsed.error) {
            onErrorRef.current?.(parsed.error);
          }
        } catch {
          onErrorRef.current?.("Stream interrupted");
        }
      }
      setConnected(false);
    };

    source.addEventListener("open", handleOpen);
    source.addEventListener(eventName, handleEvent);
    source.addEventListener("error", handleErrorEvent);

    return () => {
      source.removeEventListener("open", handleOpen);
      source.removeEventListener(eventName, handleEvent);
      source.removeEventListener("error", handleErrorEvent);
      source.close();
      setConnected(false);
    };
  }, [url, eventName, enabled]);

  return { connected };
}
