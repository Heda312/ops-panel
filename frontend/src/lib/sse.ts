import { useEffect, useRef, useState } from "react";

export interface UseSSEOptions<T> {
  url: string | null;
  eventName?: string;
  enabled?: boolean;
  onMessage?: (data: T) => void;
  events?: Record<string, (data: T) => void>;
  onError?: (err: string) => void;
  onReconnect?: () => void;
}

/**
 * Managed EventSource hook supporting single or multiple named events over one connection,
 * with guaranteed unmount cleanup to prevent leaked SSE connections.
 */
export function useSSE<T>({
  url,
  eventName = "message",
  enabled = true,
  onMessage,
  events,
  onError,
  onReconnect,
}: UseSSEOptions<T>): { connected: boolean } {
  const [connected, setConnected] = useState(false);
  const onMessageRef = useRef(onMessage);
  const eventsRef = useRef(events);
  const onErrorRef = useRef(onError);
  const onReconnectRef = useRef(onReconnect);
  onMessageRef.current = onMessage;
  eventsRef.current = events;
  onErrorRef.current = onError;
  onReconnectRef.current = onReconnect;

  const eventNamesKey = events ? Object.keys(events).sort().join("|") : eventName;

  useEffect(() => {
    if (!url || !enabled) {
      setConnected(false);
      return;
    }

    const source = new EventSource(url, { withCredentials: true });
    let hadError = false;

    const handleOpen = () => {
      setConnected(true);
      if (hadError) {
        hadError = false;
        onReconnectRef.current?.();
      }
    };

    const handleErrorEvent = (ev: Event) => {
      hadError = true;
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
    source.addEventListener("error", handleErrorEvent);

    const boundListeners: Array<[string, EventListener]> = [];
    const names = eventNamesKey ? eventNamesKey.split("|") : [];

    for (const name of names) {
      const listener = (ev: Event) => {
        if (!(ev instanceof MessageEvent)) return;
        try {
          const parsed = JSON.parse(ev.data) as T;
          const mapHandler = eventsRef.current?.[name];
          if (mapHandler) {
            mapHandler(parsed);
          } else if (name === eventName) {
            onMessageRef.current?.(parsed);
          }
        } catch {
          // Ignore malformed frame
        }
      };
      source.addEventListener(name, listener);
      boundListeners.push([name, listener]);
    }

    return () => {
      source.removeEventListener("open", handleOpen);
      source.removeEventListener("error", handleErrorEvent);
      for (const [name, listener] of boundListeners) {
        source.removeEventListener(name, listener);
      }
      source.close();
      setConnected(false);
    };
  }, [url, eventName, eventNamesKey, enabled]);

  return { connected };
}
