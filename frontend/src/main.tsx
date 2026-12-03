import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/tokens.css";
import "./styles/global.css";
import { I18nProvider } from "./lib/i18n";
import { ToastProvider } from "./components/ToastProvider";
import { App } from "./App";

// Keep PWA Service Worker fresh on HTTPS origins and reload seamlessly when a new SW activates
if ("serviceWorker" in navigator) {
  let swRefreshing = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (swRefreshing) return;
    swRefreshing = true;
    window.location.reload();
  });

  const checkSwUpdate = () => {
    navigator.serviceWorker
      .getRegistrations()
      .then((regs) => {
        regs.forEach((reg) => {
          void reg.update().catch(() => {});
        });
      })
      .catch(() => {});
  };

  window.addEventListener("load", checkSwUpdate);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      checkSwUpdate();
    }
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nProvider>
      <ToastProvider>
        <App />
      </ToastProvider>
    </I18nProvider>
  </StrictMode>,
);
