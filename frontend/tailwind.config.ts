import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        canvas: "var(--bg-canvas)",
        surface: "var(--bg-surface)",
        "surface-muted": "var(--bg-surface-muted)",
        "border-voxel": "var(--border-voxel)",
        "shadow-voxel": "var(--shadow-voxel)",
        ink: "var(--text-primary)",
        "ink-secondary": "var(--text-secondary)",
        "voxel-green": "var(--green-primary)",
        "voxel-mint": "var(--green-mint)",
        "voxel-green-deep": "var(--green-deep)",
        "voxel-green-tint": "var(--green-tint)",
        "cube-blue": "var(--cube-blue)",
        "cube-blue-tint": "var(--cube-blue-tint)",
        "sunny-amber": "var(--sunny-amber)",
        "sunny-amber-tint": "var(--sunny-amber-tint)",
        "lava-coral": "var(--lava-coral)",
        "lava-coral-tint": "var(--lava-coral-tint)",
      },
      fontFamily: {
        sans: ["Nunito", "ui-sans-serif", "system-ui", "sans-serif"],
        mono: ["JetBrains Mono", "ui-monospace", "SFMono-Regular", "monospace"],
      },
      borderRadius: {
        card: "var(--radius-card)",
        control: "var(--radius-control)",
        badge: "var(--radius-badge)",
      },
      zIndex: {
        nav: "100",
        overlay: "200",
        drawer: "300",
        toast: "500",
      },
    },
  },
  plugins: [],
};

export default config;
