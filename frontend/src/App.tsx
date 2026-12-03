import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./lib/api";
import { resolveAccessHost } from "./lib/host";
import {
  getInitialRoute,
  getRouteQueryParam,
  navigateToTab,
  parseCurrentRoute,
  setRouteQueryParam,
} from "./lib/router";
import { useSSE } from "./lib/sse";
import type {
  ConnectionItem,
  ContainerItem,
  GitHubRepoItem,
  MonitorItem,
  PortMapEntry,
  TaskItem,
  User,
} from "./lib/types";
import { AppShell, type NavTab } from "./components/AppShell";
import { CommandPalette } from "./components/CommandPalette";
import { ContainerDrawer } from "./components/ContainerDrawer";
import { QuickAddModal, type QuickAddKind } from "./components/QuickAddModal";
import { SkeletonBlock } from "./components/SkeletonBlock";
import { TaskFormModal } from "./components/TaskFormModal";
import { useToast } from "./components/ToastProvider";
import { VoxelCard } from "./components/VoxelCard";
import { Automations } from "./pages/Automations";
import { ConnectionsAccess } from "./pages/ConnectionsAccess";
import { Login } from "./pages/Login";
import { Overview } from "./pages/Overview";
import { ServicesPorts } from "./pages/ServicesPorts";

interface AutomationLiveEvent {
  type?: string;
  run_id?: number;
  status?: string;
  full_name?: string;
}

export function App() {
  const { pushToast } = useToast();
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [activeTab, setActiveTab] = useState<NavTab>(() => getInitialRoute().tab);

  const [selectedContainer, setSelectedContainer] = useState<ContainerItem | null>(null);
  const [pendingApprovals, setPendingApprovals] = useState(0);
  const [refreshSignal, setRefreshSignal] = useState(0);

  // Shared lookup caches for QuickAdd, TaskForm, and Ctrl+K Command Palette
  const [containers, setContainers] = useState<ContainerItem[]>([]);
  const [connections, setConnections] = useState<ConnectionItem[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [ports, setPorts] = useState<PortMapEntry[]>([]);
  const [lanIp, setLanIp] = useState<string>(() => resolveAccessHost(null));
  const [hostname, setHostname] = useState<string>("");

  // Modal & Edit states
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickAddKind, setQuickAddKind] = useState<QuickAddKind>("picker");
  const [editingMonitor, setEditingMonitor] = useState<MonitorItem | null>(null);
  const [editingRepo, setEditingRepo] = useState<GitHubRepoItem | null>(null);
  const [editingConnection, setEditingConnection] = useState<ConnectionItem | null>(null);

  const [taskModalOpen, setTaskModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<TaskItem | null>(null);
  const [cmdOpen, setCmdOpen] = useState(false);

  // Server boot/build fingerprint for seamless auto-reload after ops-panel self-rebuild
  const serverFingerprintRef = useRef<{ bootId: string | null; buildId: string | null }>({
    bootId: null,
    buildId: null,
  });
  const reloadingRef = useRef(false);

  const triggerRefresh = useCallback(() => {
    setRefreshSignal((s) => s + 1);
  }, []);

  const handleSelectTab = useCallback((tab: NavTab) => {
    setActiveTab(tab);
    navigateToTab(tab, { preserveContainer: false });
  }, []);

  const handleSelectContainer = useCallback((container: ContainerItem | null) => {
    setSelectedContainer(container);
    setRouteQueryParam("container", container ? container.name : null);
    if (!container) {
      setRouteQueryParam("drawerTab", null);
    }
  }, []);

  // Sync browser Back/Forward navigation
  useEffect(() => {
    const onPopState = () => {
      const parsed = parseCurrentRoute();
      setActiveTab(parsed.tab);
      const cname = parsed.params.get("container");
      if (!cname) {
        setSelectedContainer(null);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // Check authentication and capture initial server boot/build fingerprint
  useEffect(() => {
    api
      .health()
      .then((h) => {
        serverFingerprintRef.current = {
          bootId: h.boot_id ?? null,
          buildId: h.build_id ?? null,
        };
      })
      .catch(() => {
        // Non-fatal
      });

    api
      .me()
      .then((u) => setUser(u))
      .catch(() => setUser(null))
      .finally(() => setAuthChecked(true));
  }, []);

  const checkServerRestartOrRebuild = useCallback(async () => {
    if (reloadingRef.current) return;
    try {
      const h = await api.health();
      const prev = serverFingerprintRef.current;
      if (prev.buildId && h.build_id && prev.buildId !== h.build_id) {
        reloadingRef.current = true;
        pushToast("info", "Ops Panel updated — reloading on current page...");
        window.setTimeout(() => window.location.reload(), 650);
        return;
      }
      if (prev.bootId && h.boot_id && prev.bootId !== h.boot_id) {
        serverFingerprintRef.current = {
          bootId: h.boot_id ?? null,
          buildId: h.build_id ?? null,
        };
        pushToast("info", "Ops Panel reconnected after restart — refreshing data");
        triggerRefresh();
        return;
      }
      if (!prev.bootId && h.boot_id) {
        serverFingerprintRef.current = {
          bootId: h.boot_id ?? null,
          buildId: h.build_id ?? null,
        };
      }
    } catch {
      // Server still restarting; next reconnect / poll will check again
    }
  }, [pushToast, triggerRefresh]);

  // Global SSE live automation/webhook listener (refreshes active views immediately on background changes)
  const handleAutomationEvent = useCallback(
    (ev: AutomationLiveEvent) => {
      if (
        ev.type === "run_started" ||
        ev.type === "run_finished" ||
        ev.type === "run_updated" ||
        ev.type === "github_webhook"
      ) {
        triggerRefresh();
      }
    },
    [triggerRefresh],
  );

  const handleEventsReconnect = useCallback(() => {
    void checkServerRestartOrRebuild();
    triggerRefresh();
  }, [checkServerRestartOrRebuild, triggerRefresh]);

  useSSE<AutomationLiveEvent>({
    url: user ? "/api/task-runs/events" : null,
    eventName: "update",
    enabled: Boolean(user),
    onMessage: handleAutomationEvent,
    onReconnect: handleEventsReconnect,
  });

  // Also detect server rebuilds when tab becomes visible again
  useEffect(() => {
    if (!user) return;
    const onFocus = () => {
      void checkServerRestartOrRebuild();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [user, checkServerRestartOrRebuild]);

  const loadSharedLookups = useCallback(async () => {
    if (!user) return;
    try {
      const [cRes, connRes, taskRes, portRes, metricsRes] = await Promise.all([
        api.getContainers(false).catch(() => ({ containers: [], docker_available: false, error: null })),
        api.getConnections().catch(() => [] as ConnectionItem[]),
        api.getTasks().catch(() => [] as TaskItem[]),
        api.getPorts().catch(() => ({ lan_ip: "", docker_available: false, total: 0, ports: [] })),
        api.getMetrics().catch(() => null),
      ]);
      setContainers(cRes.containers);
      setConnections(connRes);
      setTasks(taskRes);
      setPorts(portRes.ports);
      if (portRes.lan_ip) {
        setLanIp(portRes.lan_ip);
      } else if (metricsRes?.lan_ip) {
        setLanIp(metricsRes.lan_ip);
      }
      if (metricsRes?.hostname) {
        setHostname(metricsRes.hostname);
      }

      // Restore or keep synced ContainerDrawer if ?container=<name> is present in URL
      const urlContainer = getRouteQueryParam("container");
      if (urlContainer) {
        const match = cRes.containers.find((c) => c.name === urlContainer);
        if (match) {
          setSelectedContainer(match);
        }
      }
    } catch {
      // Non-fatal lookup failure
    }
  }, [user]);

  useEffect(() => {
    void loadSharedLookups();
  }, [loadSharedLookups, refreshSignal]);

  const openQuickAdd = (kind: QuickAddKind = "picker") => {
    setEditingMonitor(null);
    setEditingRepo(null);
    setEditingConnection(null);
    setQuickAddKind(kind);
    setQuickAddOpen(true);
  };

  const openEditMonitor = (monitor: MonitorItem) => {
    setEditingMonitor(monitor);
    setEditingRepo(null);
    setEditingConnection(null);
    setQuickAddKind("monitor");
    setQuickAddOpen(true);
  };

  const openEditRepo = (repo: GitHubRepoItem) => {
    setEditingMonitor(null);
    setEditingRepo(repo);
    setEditingConnection(null);
    setQuickAddKind("repo");
    setQuickAddOpen(true);
  };

  const openEditConnection = (conn: ConnectionItem) => {
    setEditingMonitor(null);
    setEditingRepo(null);
    setEditingConnection(conn);
    setQuickAddKind("connection");
    setQuickAddOpen(true);
  };

  const closeQuickAdd = () => {
    setQuickAddOpen(false);
    setEditingMonitor(null);
    setEditingRepo(null);
    setEditingConnection(null);
  };

  const openNewTask = () => {
    setEditingTask(null);
    setTaskModalOpen(true);
  };

  const openEditTask = (task: TaskItem) => {
    setEditingTask(task);
    setTaskModalOpen(true);
  };

  const handleRunTaskFromPalette = async (task: TaskItem) => {
    try {
      const res = await api.runTask(task.id);
      pushToast("info", `Running "${task.name}" (Run #${res.run_id})`);
      handleSelectTab("automations");
      triggerRefresh();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Failed to trigger task");
    }
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    setUser(null);
    handleSelectContainer(null);
    pushToast("info", "Signed out");
  };

  if (!authChecked) {
    return (
      <div className="min-h-[100dvh] voxel-canvas-bg flex items-center justify-center p-6">
        <VoxelCard className="w-full max-w-md space-y-4">
          <SkeletonBlock className="h-8 w-44" />
          <SkeletonBlock className="h-5 w-full" />
          <SkeletonBlock className="h-10 w-full" />
        </VoxelCard>
      </div>
    );
  }

  if (!user) {
    return <Login onSuccess={(u) => setUser(u)} />;
  }

  const displayHost = resolveAccessHost(lanIp);

  return (
    <AppShell
      activeTab={activeTab}
      onSelectTab={handleSelectTab}
      user={user}
      hostname={hostname}
      displayHost={displayHost}
      pendingApprovalCount={pendingApprovals}
      onOpenQuickAdd={() => openQuickAdd("picker")}
      onOpenCommandPalette={() => setCmdOpen(true)}
      onLogout={() => void handleLogout()}
    >
      {activeTab === "overview" && (
        <Overview
          onSelectContainer={handleSelectContainer}
          onNavigate={handleSelectTab}
          onOpenQuickAdd={() => openQuickAdd("monitor")}
          onPendingCountChange={setPendingApprovals}
          onDataChanged={triggerRefresh}
          refreshSignal={refreshSignal}
        />
      )}

      {activeTab === "services" && (
        <ServicesPorts
          onSelectContainer={handleSelectContainer}
          onOpenAddMonitor={() => openQuickAdd("monitor")}
          onEditMonitor={openEditMonitor}
          onDataChanged={triggerRefresh}
          refreshSignal={refreshSignal}
        />
      )}

      {activeTab === "automations" && (
        <Automations
          onOpenNewTask={openNewTask}
          onEditTask={openEditTask}
          onOpenAddRepo={() => openQuickAdd("repo")}
          onEditRepo={openEditRepo}
          onDataChanged={triggerRefresh}
          refreshSignal={refreshSignal}
        />
      )}

      {activeTab === "connections" && (
        <ConnectionsAccess
          user={user}
          onOpenAddConnection={() => openQuickAdd("connection")}
          onEditConnection={openEditConnection}
          onPendingCountChange={setPendingApprovals}
          onDataChanged={triggerRefresh}
          refreshSignal={refreshSignal}
        />
      )}

      <ContainerDrawer
        container={selectedContainer}
        lanIp={lanIp}
        onClose={() => handleSelectContainer(null)}
        onRefresh={triggerRefresh}
      />

      <QuickAddModal
        open={quickAddOpen}
        initialKind={quickAddKind}
        lanIp={displayHost}
        connections={connections}
        containers={containers}
        tasks={tasks}
        editingMonitor={editingMonitor}
        editingRepo={editingRepo}
        editingConnection={editingConnection}
        onClose={closeQuickAdd}
        onOpenNewTask={openNewTask}
        onSaved={triggerRefresh}
      />

      <TaskFormModal
        open={taskModalOpen}
        editingTask={editingTask}
        lanIp={displayHost}
        connections={connections}
        containers={containers}
        onClose={() => setTaskModalOpen(false)}
        onSaved={triggerRefresh}
      />

      <CommandPalette
        open={cmdOpen}
        onOpenChange={setCmdOpen}
        containers={containers}
        tasks={tasks}
        ports={ports}
        lanIp={lanIp}
        onNavigate={handleSelectTab}
        onSelectContainer={handleSelectContainer}
        onRunTask={(t) => void handleRunTaskFromPalette(t)}
        onOpenQuickAdd={() => openQuickAdd("picker")}
      />
    </AppShell>
  );
}
