import type { ReactNode } from "react";

export type BadgeTone = "green" | "blue" | "amber" | "coral" | "neutral";

interface VoxelBadgeProps {
  tone?: BadgeTone;
  children: ReactNode;
  mono?: boolean;
  className?: string;
}

const TONE_CLASSES: Record<BadgeTone, string> = {
  green: "bg-voxel-green-tint text-voxel-green-deep border-[#B8E8CB]",
  blue: "bg-cube-blue-tint text-[#255FC4] border-[#BFD6FB]",
  amber: "bg-sunny-amber-tint text-[#9E6408] border-[#F5D49B]",
  coral: "bg-lava-coral-tint text-[#B83D22] border-[#F6BEB1]",
  neutral: "bg-surface-muted text-ink-secondary border-border-voxel",
};

export function VoxelBadge({
  tone = "neutral",
  children,
  mono = false,
  className = "",
}: VoxelBadgeProps) {
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 text-xs font-semibold border rounded-badge shrink-0 whitespace-nowrap ${
        mono ? "font-metric" : ""
      } ${TONE_CLASSES[tone]} ${className}`}
    >
      {children}
    </span>
  );
}
