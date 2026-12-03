import {
  Activity,
  Box,
  Command,
  KeyRound,
  LogOut,
  Plus,
  Server,
  Workflow,
} from "lucide-react";
import type { ReactNode } from "react";
import type { User } from "../lib/types";
import { VoxelButton } from "./VoxelButton";

export type NavTab = "overview" | "services" | "automations" | "connections";

interface AppShellProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  user: User;
  hostname: string;
  displayHost: string;
  pendingApprovalCount: number;
  onOpenQuickAdd: () => void;
  onOpenCommandPalette: () => void;
  onLogout: () => void;
  children: ReactNode;
}

const NAV_ITEMS: Array<{ id: NavTab; label: string; shortLabel: string; icon: typeof Activity }> = [
  { id: "overview", label: "Overview", shortLabel: "Overview", icon: Activity },
  { id: "services", label: "Services & Ports", shortLabel: "Services", icon: Server },
  { id: "automations", label: "Automations", shortLabel: "Automations", icon: Workflow },
  { id: "connections", label: "Connections & Access", shortLabel: "Access", icon: KeyRound },
];

export function AppShell({
  activeTab,
  onSelectTab,
  user,
  hostname,
  displayHost,
  pendingApprovalCount,
  onOpenQuickAdd,
  onOpenCommandPalette,
  onLogout,
  children,
}: AppShellProps) {
  const brandSubtitle =
    hostname && hostname !== displayHost ? `${hostname} · ${displayHost}` : displayHost;

  return (
    <div className="min-h-[100dvh] voxel-canvas-bg flex flex-col">
      {/* Top Sticky Bar (z-100) */}
      <header className="sticky top-0 z-[100] bg-surface/95 backdrop-blur-sm border-b-2 border-border-voxel shadow-[0_3px_0_var(--shadow-voxel)]">
        <div className="max-w-[1280px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          {/* Brand Block */}
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => onSelectTab("overview")}
              className="flex items-center gap-2.5 text-left group shrink-0"
            >
              <div className="w-9 h-9 rounded-control bg-voxel-green border-[1.5px] border-voxel-green-deep shadow-[0_3px_0_var(--green-deep)] flex items-center justify-center text-surface group-hover:-translate-y-0.5 transition-transform">
                <Box className="w-5 h-5" />
              </div>
              <div className="leading-tight min-w-0">
                <div className="text-base font-extrabold text-ink tracking-tight">Ops Panel</div>
                <div className="text-[11px] font-metric text-ink-secondary truncate max-w-[190px] sm:max-w-[240px]">
                  {brandSubtitle}
                </div>
              </div>
            </button>

            {/* Desktop 4-Menu Navigation */}
            <nav className="hidden xl:flex items-center gap-1 ml-4" aria-label="Primary navigation">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectTab(item.id)}
                    className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-control text-sm font-bold whitespace-nowrap shrink-0 transition-transform ${
                      active
                        ? "bg-voxel-green-tint text-voxel-green-deep border border-[#B8E8CB] shadow-[0_2px_0_#B8E8CB]"
                        : "text-ink-secondary hover:text-ink hover:bg-surface-muted/70 border border-transparent"
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                    {item.id === "connections" && pendingApprovalCount > 0 && (
                      <span className="ml-0.5 px-1.5 py-0.2 rounded-badge bg-sunny-amber text-surface font-metric text-[11px]">
                        {pendingApprovalCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Right Action Controls */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenCommandPalette}
              className="hidden sm:inline-flex items-center gap-2 px-3 py-1.5 rounded-control bg-surface-muted/70 hover:bg-surface-muted border border-border-voxel text-xs font-semibold text-ink-secondary transition-colors"
              title="Open Command Palette (Ctrl + K)"
            >
              <Command className="w-3.5 h-3.5" />
              <span>Search</span>
              <kbd className="px-1.5 py-0.5 rounded bg-surface border border-border-voxel font-metric text-[10px] text-ink">
                Ctrl K
              </kbd>
            </button>

            <VoxelButton size="sm" variant="primary" onClick={onOpenQuickAdd}>
              <Plus className="w-4 h-4" />
              <span className="hidden sm:inline">Quick Add</span>
            </VoxelButton>

            <div className="hidden md:flex items-center gap-2 pl-2 border-l border-border-voxel">
              <span className="text-xs font-bold text-ink-secondary font-metric">
                {user.username}
              </span>
              <button
                type="button"
                onClick={onLogout}
                className="p-2 rounded-control text-ink-secondary hover:text-lava-coral hover:bg-lava-coral-tint transition-colors"
                title="Sign out"
                aria-label="Sign out"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Mobile / Tablet / Laptop 4-Menu Strip (zero horizontal overflow < 1280px) */}
        <nav
          className="xl:hidden border-t border-border-voxel bg-surface px-2 py-1.5 grid grid-cols-4 gap-1"
          aria-label="Mobile navigation"
        >
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`relative flex flex-col sm:flex-row items-center justify-center sm:gap-1.5 py-1.5 px-1 sm:px-2 rounded-control text-[11px] sm:text-xs font-bold transition-colors min-w-0 ${
                  active
                    ? "bg-voxel-green-tint text-voxel-green-deep border border-[#B8E8CB]"
                    : "text-ink-secondary hover:bg-surface-muted/60 border border-transparent"
                }`}
              >
                <Icon className="w-4 h-4 mb-0.5 sm:mb-0 shrink-0" />
                <span className="truncate max-w-full sm:hidden">{item.shortLabel}</span>
                <span className="truncate max-w-full hidden sm:inline">{item.label}</span>
                {item.id === "connections" && pendingApprovalCount > 0 && (
                  <span className="sm:static absolute top-1 right-1.5 px-1 rounded-badge bg-sunny-amber text-surface font-metric text-[10px]">
                    {pendingApprovalCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Centered Content Containment */}
      <main className="flex-1 w-full max-w-[1280px] mx-auto px-4 sm:px-6 py-6 min-w-0">{children}</main>

      {/* Mobile Footer Sign Out */}
      <footer className="md:hidden border-t border-border-voxel bg-surface/80 px-4 py-3 flex items-center justify-between text-xs text-ink-secondary">
        <span className="font-metric">Signed in as {user.username}</span>
        <button
          type="button"
          onClick={onLogout}
          className="inline-flex items-center gap-1 font-bold text-lava-coral"
        >
          <LogOut className="w-3.5 h-3.5" />
          Sign out
        </button>
      </footer>
    </div>
  );
}
