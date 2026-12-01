import { useCallback, useEffect, useState } from "react";
import { api } from "./lib/api";
import type {
  ConnectionItem,
  ContainerItem,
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

export function App() {
  const { pushToast } = useToast();
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [activeTab, setActiveTab] = useState<NavTab>("overview");

  const [selectedContainer, setSelectedContainer] = useState<ContainerItem | null>(null);
  const [pendingApprovals, setPendingApprovals] = useState(0);
  const [refreshSignal, setRefreshSignal] = useState(0);

  // Shared lookup caches for QuickAdd, TaskForm, and Ctrl+K Command Palette
  const [containers, setContainers] = useState<ContainerItem[]>([]);
  const [connections, setConnections] = useState<ConnectionItem[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [ports, setPorts] = useState<PortMapEntry[]>([]);
  const [lanIp, setLanIp] = useState("192.168.1.6");

  // Modal states
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickAddKind, setQuickAddKind] = useState<QuickAddKind>("picker");
  const [taskModalOpen, setTaskModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<TaskItem | null>(null);
  const [cmdOpen, setCmdOpen] = useState(false);

  const triggerRefresh = useCallback(() => {
    setRefreshSignal((s) => s + 1);
  }, []);

  useEffect(() => {
    api
      .me()
      .then((u) => setUser(u))
      .catch(() => setUser(null))
      .finally(() => setAuthChecked(true));
  }, []);

  const loadSharedLookups = useCallback(async () => {
    if (!user) return;
    try {
      const [cRes, connRes, taskRes, portRes] = await Promise.all([
        api.getContainers(false).catch(() => ({ containers: [], docker_available: false, error: null })),
        api.getConnections().catch(() => [] as ConnectionItem[]),
        api.getTasks().catch(() => [] as TaskItem[]),
        api.getPorts().catch(() => ({ lan_ip: "192.168.1.6", docker_available: false, total: 0, ports: [] })),
      ]);
      setContainers(cRes.containers);
      setConnections(connRes);
      setTasks(taskRes);
      setPorts(portRes.ports);
      setLanIp(portRes.lan_ip);
    } catch {
      // Non-fatal lookup failure
    }
  }, [user]);

  useEffect(() => {
    void loadSharedLookups();
  }, [loadSharedLookups, refreshSignal]);

  const openQuickAdd = (kind: QuickAddKind = "picker") => {
    setQuickAddKind(kind);
    setQuickAddOpen(true);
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
      setActiveTab("automations");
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
    setSelectedContainer(null);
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

  return (
    <AppShell
      activeTab={activeTab}
      onSelectTab={setActiveTab}
      user={user}
      lanIp={lanIp}
      pendingApprovalCount={pendingApprovals}
      onOpenQuickAdd={() => openQuickAdd("picker")}
      onOpenCommandPalette={() => setCmdOpen(true)}
      onLogout={() => void handleLogout()}
    >
      {activeTab === "overview" && (
        <Overview
          onSelectContainer={setSelectedContainer}
          onNavigate={setActiveTab}
          onOpenQuickAdd={() => openQuickAdd("monitor")}
          onPendingCountChange={setPendingApprovals}
          refreshSignal={refreshSignal}
        />
      )}

      {activeTab === "services" && (
        <ServicesPorts
          onSelectContainer={setSelectedContainer}
          onOpenAddMonitor={() => openQuickAdd("monitor")}
          refreshSignal={refreshSignal}
        />
      )}

      {activeTab === "automations" && (
        <Automations
          onOpenNewTask={openNewTask}
          onEditTask={openEditTask}
          onOpenAddRepo={() => openQuickAdd("repo")}
          refreshSignal={refreshSignal}
        />
      )}

      {activeTab === "connections" && (
        <ConnectionsAccess
          user={user}
          onOpenAddConnection={() => openQuickAdd("connection")}
          onPendingCountChange={setPendingApprovals}
          refreshSignal={refreshSignal}
        />
      )}

      <ContainerDrawer
        container={selectedContainer}
        onClose={() => setSelectedContainer(null)}
        onRefresh={triggerRefresh}
      />

      <QuickAddModal
        open={quickAddOpen}
        initialKind={quickAddKind}
        connections={connections}
        containers={containers}
        tasks={tasks}
        onClose={() => setQuickAddOpen(false)}
        onOpenNewTask={openNewTask}
        onCreated={triggerRefresh}
      />

      <TaskFormModal
        open={taskModalOpen}
        editingTask={editingTask}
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
        onNavigate={setActiveTab}
        onSelectContainer={setSelectedContainer}
        onRunTask={(t) => void handleRunTaskFromPalette(t)}
        onOpenQuickAdd={() => openQuickAdd("picker")}
      />
    </AppShell>
  );
}
