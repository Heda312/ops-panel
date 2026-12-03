import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./lib/api";
import { resolveHostLanIp } from "./lib/host";
import { useI18n } from "./lib/i18n";
import {
  getInitialRoute,
  getRouteQueryParam,
  navigateToTab,
  parseCurrentRoute,
  setRouteQueryParam,
} from "./lib/router";
import { useSSE } from "./lib/sse";
import { formatCompactTime } from "./lib/time";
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
import { ServiceConfigModal } from "./components/ServiceConfigModal";
import { SkeletonBlock } from "./components/SkeletonBlock";
import { TaskFormModal, type TaskFormDraft } from "./components/TaskFormModal";
import { useToast } from "./components/ToastProvider";
import { VoxelCard } from "./components/VoxelCard";
import { Automations, type ExternalLiveRun } from "./pages/Automations";
import { ConnectionsAccess } from "./pages/ConnectionsAccess";
import { Docs } from "./pages/Docs";
import { Login } from "./pages/Login";
import { Overview } from "./pages/Overview";
import { ServicesPorts } from "./pages/ServicesPorts";

interface AutomationLiveEvent {
  type?: string;
  run_id?: number;
  status?: string;
  full_name?: string;
  ts?: string;
}

export function App() {
  const { pushToast } = useToast();
  const { t } = useI18n();
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [activeTab, setActiveTab] = useState<NavTab>(() => getInitialRoute().tab);

  const [selectedContainer, setSelectedContainer] = useState<ContainerItem | null>(null);
  const [pendingApprovals, setPendingApprovals] = useState(0);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [lastEventAt, setLastEventAt] = useState<string | null>(null);

  // Shared lookup caches for QuickAdd, TaskForm, and Ctrl+K Command Palette
  const [containers, setContainers] = useState<ContainerItem[]>([]);
  const [connections, setConnections] = useState<ConnectionItem[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [ports, setPorts] = useState<PortMapEntry[]>([]);
  const [lanIp, setLanIp] = useState<string>("");
  const [hostname, setHostname] = useState<string>("");

  // Modal & Edit states
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickAddKind, setQuickAddKind] = useState<QuickAddKind>("picker");
  const [editingMonitor, setEditingMonitor] = useState<MonitorItem | null>(null);
  const [editingRepo, setEditingRepo] = useState<GitHubRepoItem | null>(null);
  const [editingConnection, setEditingConnection] = useState<ConnectionItem | null>(null);
  const [editingService, setEditingService] = useState<ContainerItem | null>(null);

  const [taskModalOpen, setTaskModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<TaskItem | null>(null);
  const [taskDraft, setTaskDraft] = useState<TaskFormDraft | null>(null);
  const [externalLiveRun, setExternalLiveRun] = useState<ExternalLiveRun | null>(null);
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

  const getLoadedEntryScript = (): string | null => {
    const el = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]');
    return el?.getAttribute("src") ?? null;
  };

  const purgeStaleCachesAndReload = useCallback(async (versionTag: string) => {
    if (reloadingRef.current) return;
    const guardKey = "ops_panel_reloaded_version";
    try {
      if (window.sessionStorage.getItem(guardKey) === versionTag) {
        return;
      }
      window.sessionStorage.setItem(guardKey, versionTag);
    } catch {
      // Ignore storage failures
    }
    reloadingRef.current = true;
    pushToast("info", t("toast.updatedReload"));
    try {
      if ("caches" in window) {
        const keys = await window.caches.keys();
        await Promise.all(keys.map((k) => window.caches.delete(k)));
      }
      if ("serviceWorker" in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.update().catch(() => {})));
      }
    } catch {
      // Proceed with reload even if cache cleanup fails
    }
    window.setTimeout(() => window.location.reload(), 500);
  }, [pushToast, t]);

  // Check authentication and capture initial server boot/build fingerprint
  useEffect(() => {
    api
      .health()
      .then((h) => {
        serverFingerprintRef.current = {
          bootId: h.boot_id ?? null,
          buildId: h.build_id ?? null,
        };
        const loadedScript = getLoadedEntryScript();
        if (h.entry_script && loadedScript && loadedScript !== h.entry_script) {
          void purgeStaleCachesAndReload(h.build_id ?? h.entry_script);
        }
      })
      .catch(() => {
        // Non-fatal
      });

    api
      .me()
      .then((u) => setUser(u))
      .catch(() => setUser(null))
      .finally(() => setAuthChecked(true));
  }, [purgeStaleCachesAndReload]);

  const checkServerRestartOrRebuild = useCallback(async () => {
    if (reloadingRef.current) return;
    try {
      const h = await api.health();
      const loadedScript = getLoadedEntryScript();
      if (h.entry_script && loadedScript && loadedScript !== h.entry_script) {
        await purgeStaleCachesAndReload(h.build_id ?? h.entry_script);
        return;
      }
      const prev = serverFingerprintRef.current;
      if (prev.buildId && h.build_id && prev.buildId !== h.build_id) {
        await purgeStaleCachesAndReload(h.build_id);
        return;
      }
      if (prev.bootId && h.boot_id && prev.bootId !== h.boot_id) {
        serverFingerprintRef.current = {
          bootId: h.boot_id ?? null,
          buildId: h.build_id ?? null,
        };
        pushToast("info", t("toast.reconnected"));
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
      // Server still restarting; next reconnect will check again
    }
  }, [purgeStaleCachesAndReload, pushToast, t, triggerRefresh]);

  const handleEventsReady = useCallback((ev: AutomationLiveEvent) => {
    setLastEventAt(formatCompactTime(ev.ts));
  }, []);

  const handleAutomationEvent = useCallback(
    (ev: AutomationLiveEvent) => {
      setLastEventAt(formatCompactTime(ev.ts));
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
    enabled: Boolean(user),
    events: {
      ready: handleEventsReady,
      update: handleAutomationEvent,
    },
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

      const urlContainer = getRouteQueryParam("container");
      setSelectedContainer((prev) => {
        const targetName = urlContainer ?? prev?.name ?? null;
        if (!targetName) return null;
        return cRes.containers.find((c) => c.name === targetName) ?? prev;
      });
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
    setTaskDraft(null);
    setTaskModalOpen(true);
  };

  const openEditTask = (task: TaskItem) => {
    setEditingTask(task);
    setTaskDraft(null);
    setTaskModalOpen(true);
  };

  const resumeTaskDraft = () => {
    setTaskModalOpen(true);
  };

  const handleCloseTaskModal = () => {
    setTaskModalOpen(false);
    setTaskDraft(null);
  };

  const handleTaskSaved = () => {
    setTaskDraft(null);
    triggerRefresh();
  };

  const handleTaskTestRunStarted = (payload: {
    runId: number;
    label: string;
    draft: TaskFormDraft;
  }) => {
    setTaskDraft(payload.draft);
    setTaskModalOpen(false);
    if (activeTab !== "automations") {
      handleSelectTab("automations");
    }
    setExternalLiveRun({ id: payload.runId, label: payload.label, fromDraft: true });
    pushToast(
      "info",
      t("toast.testRunStarted", { name: payload.draft.name || "Draft Task", id: payload.runId }),
    );
    triggerRefresh();
  };

  const handleRunTaskFromPalette = async (task: TaskItem) => {
    try {
      const res = await api.runTask(task.id);
      pushToast("info", `Running "${task.name}" (Run #${res.run_id})`);
      handleSelectTab("automations");
      setExternalLiveRun({ id: res.run_id, label: task.name });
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
    pushToast("info", t("toast.signedOut"));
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

  const displayHost = resolveHostLanIp(lanIp);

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
          onEditService={setEditingService}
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
          externalLiveRun={externalLiveRun}
          onClearExternalLiveRun={() => setExternalLiveRun(null)}
          hasTaskDraft={Boolean(taskDraft)}
          onResumeTaskDraft={resumeTaskDraft}
          lastEventAt={lastEventAt}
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

      {activeTab === "docs" && <Docs displayHost={displayHost} onNavigate={handleSelectTab} />}

      <ContainerDrawer
        container={selectedContainer}
        lanIp={displayHost}
        onEditService={setEditingService}
        onClose={() => handleSelectContainer(null)}
        onRefresh={triggerRefresh}
      />

      <ServiceConfigModal
        container={editingService}
        lanIp={displayHost}
        onClose={() => setEditingService(null)}
        onSaved={triggerRefresh}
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
        initialDraft={taskDraft}
        lanIp={displayHost}
        connections={connections}
        containers={containers}
        onClose={handleCloseTaskModal}
        onSaved={handleTaskSaved}
        onTestRunStarted={handleTaskTestRunStarted}
      />

      <CommandPalette
        open={cmdOpen}
        onOpenChange={setCmdOpen}
        containers={containers}
        tasks={tasks}
        ports={ports}
        lanIp={displayHost}
        onNavigate={handleSelectTab}
        onSelectContainer={handleSelectContainer}
        onRunTask={(task) => void handleRunTaskFromPalette(task)}
        onOpenQuickAdd={() => openQuickAdd("picker")}
      />
    </AppShell>
  );
}
