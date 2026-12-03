import type { HTMLAttributes, ReactNode } from "react";

interface VoxelCardProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  flat?: boolean;
  padded?: boolean;
}

export function VoxelCard({
  children,
  flat = false,
  padded = true,
  className = "",
  ...rest
}: VoxelCardProps) {
  return (
    <div
      className={`min-w-0 ${flat ? "voxel-card-flat" : "voxel-card"} ${padded ? "p-4 sm:p-5" : ""} ${className}`}
      {...rest}
    >
      {children}
    </div>
  );
}
