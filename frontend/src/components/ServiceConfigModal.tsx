import { useEffect, useState, type FormEvent } from "react";
import { ExternalLink, Globe, RotateCcw, SlidersHorizontal, X } from "lucide-react";
import { api } from "../lib/api";
import { resolvePortUrl } from "../lib/host";
import { useI18n } from "../lib/i18n";
import type { ContainerItem } from "../lib/types";
import { useToast } from "./ToastProvider";
import { VoxelBadge } from "./VoxelBadge";
import { VoxelButton } from "./VoxelButton";

interface ServiceConfigModalProps {
  container: ContainerItem | null;
  lanIp: string;
  onClose: () => void;
  onSaved: () => void;
}

export function ServiceConfigModal({
  container,
  lanIp,
  onClose,
  onSaved,
}: ServiceConfigModalProps) {
  const { pushToast } = useToast();
  const { t } = useI18n();
  const [customUrl, setCustomUrl] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [groupName, setGroupName] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!container) return;
    setCustomUrl(container.override_custom_url ?? "");
    setDisplayName(container.override_display_name ?? "");
    setGroupName(container.override_group_name ?? "");
  }, [container]);

  useEffect(() => {
    if (!container) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [container, onClose]);

  if (!container) return null;

  const publishedPorts = container.ports.filter((p) => p.host_port);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await api.updateContainerConfig(container.name, {
        custom_url: customUrl.trim() || null,
        display_name: displayName.trim() || null,
        group_name: groupName.trim() || null,
      });
      pushToast("success", t("serviceModal.saved", { name: container.name }));
      onSaved();
      onClose();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Failed to save service config");
    } finally {
      setSubmitting(false);
    }
  };

  const handleReset = async () => {
    setSubmitting(true);
    try {
      await api.resetContainerConfig(container.name);
      pushToast("success", t("serviceModal.resetDone", { name: container.name }));
      onSaved();
      onClose();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Failed to reset service config");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[350] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
    >
      <div
        className="fixed inset-0 bg-[#4A3728]/40 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="relative z-10 w-full max-w-lg voxel-card voxel-enter overflow-hidden max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="px-5 py-4 border-b border-border-voxel bg-canvas/70 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <SlidersHorizontal className="w-4 h-4 text-voxel-green shrink-0" />
            <h2 className="text-base font-extrabold text-ink truncate">
              {t("serviceModal.title", { name: container.name })}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-control text-ink-secondary hover:text-ink hover:bg-surface-muted shrink-0"
            aria-label={t("common.close")}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-5 overflow-y-auto space-y-4">
          {/* Detected Container Metadata & Local LAN Ports */}
          <div className="p-3 rounded-control bg-surface-muted/60 border border-border-voxel space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="font-metric font-bold text-ink break-all">{container.name}</span>
              <VoxelBadge tone={container.status === "running" ? "green" : "coral"} mono>
                {container.status}
              </VoxelBadge>
            </div>
            <div className="font-metric text-[11px] text-ink-secondary break-all">
              {container.image}
            </div>
            <div className="pt-1 border-t border-border-voxel/70 space-y-1">
              <div className="text-[11px] font-bold text-ink-secondary">
                {t("serviceModal.detectedPorts")}
              </div>
              {publishedPorts.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {publishedPorts.map((p, idx) => {
                    const lanUrl = resolvePortUrl(p.host_port, lanIp, p.url);
                    return lanUrl ? (
                      <a
                        key={idx}
                        href={lanUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-badge bg-cube-blue-tint text-[#255FC4] border border-[#BFD6FB] font-metric text-[11px] font-semibold hover:brightness-95"
                      >
                        <span>{lanUrl.replace(/^http:\/\//, "")}</span>
                        <ExternalLink className="w-2.5 h-2.5" />
                      </a>
                    ) : null;
                  })}
                </div>
              ) : (
                <span className="text-[11px] text-ink-secondary">{t("serviceModal.noPorts")}</span>
              )}
            </div>
          </div>

          {/* Field 1: Custom Domain / Website URL */}
          <div>
            <label
              htmlFor="service-custom-url"
              className="block text-xs font-bold text-ink mb-1 inline-flex items-center gap-1.5"
            >
              <Globe className="w-3.5 h-3.5 text-voxel-green shrink-0" />
              <span>{t("serviceModal.customUrl")}</span>
            </label>
            <input
              id="service-custom-url"
              type="text"
              className="voxel-input text-sm font-metric"
              value={customUrl}
              onChange={(e) => setCustomUrl(e.target.value)}
              placeholder={t("serviceModal.customUrlPlaceholder")}
              autoFocus
            />
            <p className="text-[11px] text-ink-secondary mt-1 leading-relaxed">
              {t("serviceModal.customUrlHint")}
            </p>
            {container.label_custom_url && (
              <p className="text-[11px] font-metric text-cube-blue mt-1 break-all">
                {t("serviceModal.labelFallback", { url: container.label_custom_url })}
              </p>
            )}
          </div>

          {/* Field 2 & 3: Custom Display Name + Group */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="service-display-name" className="block text-xs font-bold text-ink mb-1">
                {t("serviceModal.displayName")}
              </label>
              <input
                id="service-display-name"
                type="text"
                className="voxel-input text-sm"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder={container.label_display_name ?? container.name}
              />
              <p className="text-[11px] text-ink-secondary mt-1">
                {t("serviceModal.displayNameHint")}
              </p>
            </div>
            <div>
              <label htmlFor="service-group-name" className="block text-xs font-bold text-ink mb-1">
                {t("serviceModal.groupName")}
              </label>
              <input
                id="service-group-name"
                type="text"
                className="voxel-input text-sm"
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder={container.label_group ?? container.group}
              />
              <p className="text-[11px] text-ink-secondary mt-1">
                {t("serviceModal.groupNameHint")}
              </p>
            </div>
          </div>

          {/* Footer Buttons */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-border-voxel">
            <div>
              {container.has_override && (
                <VoxelButton
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={submitting}
                  onClick={() => void handleReset()}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  {t("serviceModal.resetDefaults")}
                </VoxelButton>
              )}
            </div>
            <div className="flex items-center gap-2">
              <VoxelButton type="button" variant="ghost" onClick={onClose}>
                {t("common.cancel")}
              </VoxelButton>
              <VoxelButton type="submit" variant="primary" disabled={submitting}>
                {submitting ? t("common.saving") : t("common.saveChanges")}
              </VoxelButton>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
