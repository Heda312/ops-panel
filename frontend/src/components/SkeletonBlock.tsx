interface SkeletonBlockProps {
  className?: string;
}

/** Shimmer block skeleton — used everywhere instead of circular loading spinners. */
export function SkeletonBlock({ className = "h-6 w-full" }: SkeletonBlockProps) {
  return <div className={`voxel-skeleton ${className}`} aria-hidden="true" />;
}
