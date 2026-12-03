interface VoxelBarProps {
  label: string;
  valuePct: number;
  sublabel?: string;
  segments?: number;
  warnThreshold?: number;
  dangerThreshold?: number;
}

/**
 * Segmented voxel block progress bar for CPU, RAM, and Disk telemetry.
 */
export function VoxelBar({
  label,
  valuePct,
  sublabel,
  segments = 16,
  warnThreshold = 70,
  dangerThreshold = 85,
}: VoxelBarProps) {
  const clamped = Math.max(0, Math.min(100, valuePct));
  const filledCount = Math.round((clamped / 100) * segments);

  const fillColor =
    clamped >= dangerThreshold
      ? "bg-lava-coral border-[#C84E34]"
      : clamped >= warnThreshold
        ? "bg-sunny-amber border-[#C98311]"
        : "bg-voxel-green border-voxel-green-deep";

  const highlightColor =
    clamped >= dangerThreshold
      ? "bg-[#FF8C73]"
      : clamped >= warnThreshold
        ? "bg-[#FFCA66]"
        : "bg-voxel-mint";

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
        <span className="text-sm font-bold text-ink">{label}</span>
        <div className="flex items-baseline gap-2 shrink-0 ml-auto">
          {sublabel && <span className="text-xs text-ink-secondary font-metric">{sublabel}</span>}
          <span className="text-sm font-bold text-ink font-metric">{clamped.toFixed(1)}%</span>
        </div>
      </div>
      <div
        className="grid gap-1 p-1.5 rounded-control bg-surface-muted border border-border-voxel"
        style={{ gridTemplateColumns: `repeat(${segments}, minmax(0, 1fr))` }}
        role="progressbar"
        aria-valuenow={Math.round(clamped)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={label}
      >
        {Array.from({ length: segments }).map((_, idx) => {
          const isFilled = idx < filledCount;
          const isLead = isFilled && idx === filledCount - 1;
          return (
            <div
              key={idx}
              className={`h-3.5 rounded-[3px] border transition-opacity duration-200 ${
                isFilled
                  ? `${isLead ? highlightColor : fillColor} shadow-[0_2px_0_rgba(74,55,40,0.18)]`
                  : "bg-surface/70 border-border-voxel/60 opacity-60"
              }`}
            />
          );
        })}
      </div>
    </div>
  );
}
