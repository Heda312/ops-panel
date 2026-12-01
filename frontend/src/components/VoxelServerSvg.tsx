interface VoxelServerSvgProps {
  healthy: boolean;
  className?: string;
}

/**
 * Lightweight inline isometric voxel server island illustration.
 */
export function VoxelServerSvg({ healthy, className = "w-24 h-24" }: VoxelServerSvgProps) {
  const topGrass = healthy ? "#69E0A3" : "#F5C97B";
  const leftGrass = healthy ? "#43B869" : "#F5A623";
  const rightGrass = healthy ? "#2B8A4E" : "#C97E10";
  const ledColor = healthy ? "#69E0A3" : "#F26A4B";

  return (
    <svg
      viewBox="0 0 120 116"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      {/* Floating shadow */}
      <ellipse cx="60" cy="104" rx="40" ry="8" fill="#D8CEBC" opacity="0.65" />

      {/* Base island earth block */}
      <path d="M60 52L104 75L60 98L16 75L60 52Z" fill="#EBE3D5" stroke="#C9BDAA" strokeWidth="1.5" />
      <path d="M16 75L60 98V88L16 65V75Z" fill="#D8CEBC" />
      <path d="M104 75L60 98V88L104 65V75Z" fill="#C9BDAA" />

      {/* Grass top plate */}
      <path d="M60 44L104 67L60 90L16 67L60 44Z" fill={topGrass} stroke={rightGrass} strokeWidth="1.5" />
      <path d="M16 67L60 90V84L16 61V67Z" fill={leftGrass} />
      <path d="M104 67L60 90V84L104 61V67Z" fill={rightGrass} />

      {/* Server Rack Voxel Cube */}
      <path d="M60 14L88 29L60 44L32 29L60 14Z" fill="#FFFDF9" stroke="#C9BDAA" strokeWidth="1.5" />
      <path d="M32 29L60 44V74L32 59V29Z" fill="#F4EFE6" stroke="#C9BDAA" strokeWidth="1.5" />
      <path d="M88 29L60 44V74L88 59V29Z" fill="#EBE3D5" stroke="#C9BDAA" strokeWidth="1.5" />

      {/* Front panel rack slots */}
      <path d="M38 38L54 46.5V51L38 42.5V38Z" fill="#4A3728" />
      <path d="M38 48L54 56.5V61L38 52.5V48Z" fill="#4A3728" />
      {/* Status LED cubes */}
      <circle cx="42" cy="42.5" r="2.2" fill={ledColor} />
      <circle cx="42" cy="52.5" r="2.2" fill="#4D8BF5" />

      {/* Side docker mini cube */}
      <path d="M74 44L82 40V49L74 53V44Z" fill="#4D8BF5" opacity="0.9" />
      <path d="M74 55L82 51V58L74 62V55Z" fill={leftGrass} opacity="0.95" />
    </svg>
  );
}
