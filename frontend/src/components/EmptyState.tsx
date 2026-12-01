import type { LucideIcon } from "lucide-react";
import { VoxelButton } from "./VoxelButton";

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  actionLabel,
  onAction,
}: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-8 px-4 rounded-card border-2 border-dashed border-border-voxel bg-surface-muted/40">
      <div className="w-11 h-11 rounded-control bg-surface border border-border-voxel shadow-[0_3px_0_var(--shadow-voxel)] flex items-center justify-center mb-3 text-ink-secondary">
        <Icon className="w-5 h-5" />
      </div>
      <h4 className="text-sm font-bold text-ink">{title}</h4>
      <p className="text-xs text-ink-secondary max-w-[34ch] mt-1">{description}</p>
      {actionLabel && onAction && (
        <VoxelButton size="sm" variant="primary" className="mt-4" onClick={onAction}>
          {actionLabel}
        </VoxelButton>
      )}
    </div>
  );
}
