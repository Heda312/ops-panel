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
      className={`${flat ? "voxel-card-flat" : "voxel-card"} ${padded ? "p-5" : ""} ${className}`}
      {...rest}
    >
      {children}
    </div>
  );
}
