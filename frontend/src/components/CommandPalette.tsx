import { useEffect } from "react";
import { Command } from "cmdk";
import {
  Activity,
  Box,
  ExternalLink,
  GitBranch,
  KeyRound,
  Play,
  Plus,
  Search,
  Server,
  Terminal,
  Workflow,
} from "lucide-react";
import { resolvePortUrl } from "../lib/host";
import type { ContainerItem, PortMapEntry, TaskItem } from "../lib/types";
import type { NavTab } from "./AppShell";

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  containers: ContainerItem[];
  tasks: TaskItem[];
  ports: PortMapEntry[];
  lanIp: string;
  onNavigate: (tab: NavTab) => void;
  onSelectContainer: (c: ContainerItem) => void;
  onRunTask: (task: TaskItem) => void;
  onOpenQuickAdd: () => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  containers,
  tasks,
  ports,
  lanIp,
  onNavigate,
  onSelectContainer,
  onRunTask,
  onOpenQuickAdd,
}: CommandPaletteProps) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        onOpenChange(!open);
      } else if (e.key === "Escape" && open) {
        onOpenChange(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onOpenChange]);

  if (!open) return null;

  const runAndClose = (fn: () => void) => {
    fn();
    onOpenChange(false);
  };

  return (
    <div className="fixed inset-0 z-[300] flex items-start justify-center pt-[12vh] px-4">
      <div
        className="fixed inset-0 bg-[#4A3728]/40 backdrop-blur-[1px]"
        onClick={() => onOpenChange(false)}
      />
      <div className="relative z-10 w-full max-w-xl voxel-card voxel-enter overflow-hidden">
        <Command label="Command Palette" className="w-full bg-surface">
          <div className="flex items-center gap-2.5 px-4 py-3 border-b border-border-voxel bg-canvas/70">
            <Search className="w-4 h-4 text-ink-secondary shrink-0" />
            <Command.Input
              autoFocus
              placeholder="Jump to log <container>, run <task>, port <number>, or issue..."
              className="w-full bg-transparent text-sm font-semibold text-ink placeholder:text-ink-secondary outline-none"
            />
            <kbd className="px-1.5 py-0.5 rounded bg-surface border border-border-voxel font-metric text-[10px] text-ink-secondary">
              ESC
            </kbd>
          </div>

          <Command.List className="max-h-[55vh] overflow-y-auto p-2 space-y-2">
            <Command.Empty className="py-8 text-center text-xs font-semibold text-ink-secondary">
              No matching commands, containers, tasks, or ports.
            </Command.Empty>

            <Command.Group
              heading="Navigation & Quick Actions"
              className="text-[11px] font-bold uppercase tracking-wider text-ink-secondary px-2 py-1"
            >
              <Command.Item
                value="overview home metrics"
                onSelect={() => runAndClose(() => onNavigate("overview"))}
                className="flex items-center gap-2.5 px-3 py-2 rounded-control text-sm font-semibold text-ink cursor-pointer aria-selected:bg-voxel-green-tint aria-selected:text-voxel-green-deep"
              >
                <Activity className="w-4 h-4" />
                Go to Overview
              </Command.Item>
              <Command.Item
                value="services ports docker monitors"
                onSelect={() => runAndClose(() => onNavigate("services"))}
                className="flex items-center gap-2.5 px-3 py-2 rounded-control text-sm font-semibold text-ink cursor-pointer aria-selected:bg-voxel-green-tint aria-selected:text-voxel-green-deep"
              >
                <Server className="w-4 h-4" />
                Go to Services &amp; Ports
              </Command.Item>
              <Command.Item
                value="automations tasks github issue create"
                onSelect={() => runAndClose(() => onNavigate("automations"))}
                className="flex items-center gap-2.5 px-3 py-2 rounded-control text-sm font-semibold text-ink cursor-pointer aria-selected:bg-voxel-green-tint aria-selected:text-voxel-green-deep"
              >
                <Workflow className="w-4 h-4" />
                Go to Automations &amp; Quick GitHub Issues
              </Command.Item>
              <Command.Item
                value="connections access vault api keys hermes approvals"
                onSelect={() => runAndClose(() => onNavigate("connections"))}
                className="flex items-center gap-2.5 px-3 py-2 rounded-control text-sm font-semibold text-ink cursor-pointer aria-selected:bg-voxel-green-tint aria-selected:text-voxel-green-deep"
              >
                <KeyRound className="w-4 h-4" />
                Go to Connections &amp; Access
              </Command.Item>
              <Command.Item
                value="quick add new monitor task repo connection"
                onSelect={() => runAndClose(onOpenQuickAdd)}
                className="flex items-center gap-2.5 px-3 py-2 rounded-control text-sm font-semibold text-ink cursor-pointer aria-selected:bg-voxel-green-tint aria-selected:text-voxel-green-deep"
              >
                <Plus className="w-4 h-4 text-voxel-green" />
                Open Quick Add Modal
              </Command.Item>
            </Command.Group>

            {containers.length > 0 && (
              <Command.Group
                heading="Container Live Logs"
                className="text-[11px] font-bold uppercase tracking-wider text-ink-secondary px-2 py-1"
              >
                {containers.map((c) => (
                  <Command.Item
                    key={c.id}
                    value={`log ${c.name} ${c.display_name} ${c.group}`}
                    onSelect={() => runAndClose(() => onSelectContainer(c))}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-control text-sm font-semibold text-ink cursor-pointer aria-selected:bg-voxel-green-tint aria-selected:text-voxel-green-deep"
                  >
                    <span className="inline-flex items-center gap-2 truncate">
                      <Terminal className="w-4 h-4 text-cube-blue shrink-0" />
                      <span className="truncate">log {c.display_name}</span>
                    </span>
                    <span className="font-metric text-xs text-ink-secondary">{c.status}</span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            {tasks.length > 0 && (
              <Command.Group
                heading="Run Dynamic Task"
                className="text-[11px] font-bold uppercase tracking-wider text-ink-secondary px-2 py-1"
              >
                {tasks.map((t) => (
                  <Command.Item
                    key={t.id}
                    value={`run ${t.name} ${t.action_type}`}
                    onSelect={() => runAndClose(() => onRunTask(t))}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-control text-sm font-semibold text-ink cursor-pointer aria-selected:bg-voxel-green-tint aria-selected:text-voxel-green-deep"
                  >
                    <span className="inline-flex items-center gap-2 truncate">
                      <Play className="w-4 h-4 text-voxel-green shrink-0" />
                      <span className="truncate">run {t.name}</span>
                    </span>
                    <span className="font-metric text-xs text-ink-secondary uppercase">
                      {t.action_type}
                    </span>
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            {ports.filter((p) => p.url).length > 0 && (
              <Command.Group
                heading="Open Listening Port"
                className="text-[11px] font-bold uppercase tracking-wider text-ink-secondary px-2 py-1"
              >
                {ports
                  .filter((p) => p.url)
                  .slice(0, 15)
                  .map((p) => (
                    <Command.Item
                      key={`${p.port}-${p.protocol}`}
                      value={`port ${p.port} ${p.service_name}`}
                      onSelect={() => {
                        const target = resolvePortUrl(p.port, lanIp, p.url);
                        if (target) {
                          runAndClose(() => window.open(target, "_blank", "noopener,noreferrer"));
                        }
                      }}
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-control text-sm font-semibold text-ink cursor-pointer aria-selected:bg-voxel-green-tint aria-selected:text-voxel-green-deep"
                    >
                      <span className="inline-flex items-center gap-2 truncate">
                        <Box className="w-4 h-4 text-cube-blue shrink-0" />
                        <span className="font-metric">:{p.port}</span>
                        <span className="truncate text-ink-secondary">{p.service_name}</span>
                      </span>
                      <ExternalLink className="w-3.5 h-3.5 text-ink-secondary shrink-0" />
                    </Command.Item>
                  ))}
              </Command.Group>
            )}

            <Command.Group
              heading="GitHub Ops"
              className="text-[11px] font-bold uppercase tracking-wider text-ink-secondary px-2 py-1"
            >
              <Command.Item
                value="issue github new quick issue"
                onSelect={() => runAndClose(() => onNavigate("automations"))}
                className="flex items-center gap-2.5 px-3 py-2 rounded-control text-sm font-semibold text-ink cursor-pointer aria-selected:bg-voxel-green-tint aria-selected:text-voxel-green-deep"
              >
                <GitBranch className="w-4 h-4 text-sunny-amber" />
                Open Quick GitHub Issues
              </Command.Item>
            </Command.Group>
          </Command.List>
        </Command>
      </div>
    </div>
  );
}
