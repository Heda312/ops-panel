import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  Bot,
  Check,
  CheckCircle2,
  Copy,
  Edit3,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserCog,
  X,
  Zap,
} from "lucide-react";
import { api } from "../lib/api";
import { formatJakartaTime } from "../lib/time";
import type { ApiKeyItem, ApprovalItem, ConnectionItem, User } from "../lib/types";
import { EmptyState } from "../components/EmptyState";
import { SkeletonBlock } from "../components/SkeletonBlock";
import { useToast } from "../components/ToastProvider";
import { VoxelBadge } from "../components/VoxelBadge";
import { VoxelButton } from "../components/VoxelButton";
import { VoxelCard } from "../components/VoxelCard";

interface ConnectionsAccessProps {
  user: User;
  onOpenAddConnection: () => void;
  onEditConnection: (conn: ConnectionItem) => void;
  onPendingCountChange: (count: number) => void;
  onDataChanged?: () => void;
  refreshSignal: number;
}

const ALL_SCOPES = [
  { id: "read", label: "read", desc: "Tier 1: Overview, containers, logs, ports, tasks" },
  { id: "run_task", label: "run_task", desc: "Tier 2: Invoke allow_agent tasks" },
  { id: "docker_control", label: "docker_control", desc: "Tier 2: Restart containers (stop -> Tier 3)" },
  { id: "github_sync", label: "github_sync", desc: "Tier 2: Trigger GitHub sync checks" },
  { id: "manage_issues", label: "manage_issues", desc: "Tier 2: Open GitHub issues" },
];

export function ConnectionsAccess({
  user,
  onOpenAddConnection,
  onEditConnection,
  onPendingCountChange,
  onDataChanged,
  refreshSignal,
}: ConnectionsAccessProps) {
  const { pushToast } = useToast();
  const [connections, setConnections] = useState<ConnectionItem[]>([]);
  const [apiKeys, setApiKeys] = useState<ApiKeyItem[]>([]);
  const [approvals, setApprovals] = useState<ApprovalItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Create API Key state
  const [newKeyName, setNewKeyName] = useState("Hermes Agent");
  const [selectedScopes, setSelectedScopes] = useState<string[]>(["read", "run_task"]);
  const [createdPlaintextKey, setCreatedPlaintextKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);

  // Edit API Key inline state
  const [editingKeyId, setEditingKeyId] = useState<number | null>(null);
  const [editKeyName, setEditKeyName] = useState("");
  const [editKeyScopes, setEditKeyScopes] = useState<string[]>([]);
  const [editKeyActive, setEditKeyActive] = useState(true);

  // Change password state
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [changingPassword, setChangingPassword] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [cRes, kRes, aRes] = await Promise.all([
        api.getConnections(),
        api.getApiKeys().catch(() => [] as ApiKeyItem[]),
        api.getApprovals().catch(() => [] as ApprovalItem[]),
      ]);
      setConnections(cRes);
      setApiKeys(kRes);
      setApprovals(aRes);
      onPendingCountChange(aRes.filter((a) => a.status === "pending").length);
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Failed to load access settings");
    } finally {
      setLoading(false);
    }
  }, [onPendingCountChange, pushToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll, refreshSignal]);

  const handleTestConnection = async (conn: ConnectionItem) => {
    setBusyKey(`test:${conn.id}`);
    try {
      const res = await api.testConnection(conn.id);
      pushToast(
        res.ok ? "success" : "error",
        `${conn.name}: ${res.message}${res.latency_ms ? ` (${res.latency_ms}ms)` : ""}`,
      );
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Connection test failed");
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteConnection = async (conn: ConnectionItem) => {
    setBusyKey(`del-conn:${conn.id}`);
    try {
      await api.deleteConnection(conn.id);
      pushToast("success", `Deleted connection "${conn.name}"`);
      onDataChanged?.();
      void loadAll();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Delete connection failed");
    } finally {
      setBusyKey(null);
    }
  };

  const toggleScope = (scopeId: string) => {
    setSelectedScopes((prev) =>
      prev.includes(scopeId) ? prev.filter((s) => s !== scopeId) : [...prev, scopeId],
    );
  };

  const toggleEditKeyScope = (scopeId: string) => {
    setEditKeyScopes((prev) =>
      prev.includes(scopeId) ? prev.filter((s) => s !== scopeId) : [...prev, scopeId],
    );
  };

  const startEditKey = (key: ApiKeyItem) => {
    setEditingKeyId(key.id);
    setEditKeyName(key.name);
    setEditKeyScopes(key.scopes);
    setEditKeyActive(key.is_active);
  };

  const handleSaveApiKey = async (keyId: number) => {
    if (editKeyScopes.length === 0) {
      pushToast("error", "Select at least one permission scope");
      return;
    }
    setBusyKey(`save-key:${keyId}`);
    try {
      await api.updateApiKey(keyId, {
        name: editKeyName.trim(),
        scopes: editKeyScopes,
        is_active: editKeyActive,
      });
      pushToast("success", `Updated API key "${editKeyName.trim()}"`);
      setEditingKeyId(null);
      onDataChanged?.();
      void loadAll();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Failed to update API key");
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateApiKey = async (e: FormEvent) => {
    e.preventDefault();
    if (selectedScopes.length === 0) {
      pushToast("error", "Select at least one permission scope");
      return;
    }
    setBusyKey("create-key");
    try {
      const created = await api.createApiKey({
        name: newKeyName.trim(),
        scopes: selectedScopes,
      });
      setCreatedPlaintextKey(created.plaintext_key);
      setCopiedKey(false);
      pushToast("success", `Issued Scoped API Key "${created.name}"`);
      onDataChanged?.();
      void loadAll();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Failed to create API key");
    } finally {
      setBusyKey(null);
    }
  };

  const handleRevokeKey = async (key: ApiKeyItem) => {
    setBusyKey(`revoke:${key.id}`);
    try {
      await api.revokeApiKey(key.id);
      pushToast("success", `Revoked API key "${key.name}"`);
      if (editingKeyId === key.id) setEditingKeyId(null);
      onDataChanged?.();
      void loadAll();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Revoke failed");
    } finally {
      setBusyKey(null);
    }
  };

  const handleResolveApproval = async (id: number, decision: "approve" | "reject") => {
    setBusyKey(`approval:${id}`);
    try {
      const res = await api.resolveApproval(id, decision);
      pushToast(
        "success",
        `Approval #${id} ${decision === "approve" ? "approved" : "rejected"}${
          res.run_id ? ` (Run #${res.run_id})` : ""
        }`,
      );
      onDataChanged?.();
      void loadAll();
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Approval resolution failed");
    } finally {
      setBusyKey(null);
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    setChangingPassword(true);
    try {
      await api.changePassword(currentPassword, newPassword);
      setCurrentPassword("");
      setNewPassword("");
      pushToast("success", "Owner password updated");
    } catch (err) {
      pushToast("error", err instanceof Error ? err.message : "Password change failed");
    } finally {
      setChangingPassword(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <VoxelCard className="space-y-3">
          <SkeletonBlock className="h-7 w-48" />
          <SkeletonBlock className="h-28 w-full" />
        </VoxelCard>
      </div>
    );
  }

  const pendingApprovals = approvals.filter((a) => a.status === "pending");
  const openApiUrl = `${window.location.origin}/api/agent/openapi.json`;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-extrabold text-ink">Connections &amp; Access</h1>
          <p className="text-sm text-ink-secondary">
            Fernet-encrypted Connections Vault, Hermes Agent Scoped API Keys, Tier 3 Approvals, and
            owner account security.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <VoxelButton size="sm" variant="secondary" onClick={() => void loadAll()}>
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </VoxelButton>
          <VoxelButton size="sm" variant="primary" onClick={onOpenAddConnection}>
            <Plus className="w-3.5 h-3.5" />
            Add Connection
          </VoxelButton>
        </div>
      </div>

      {/* SECTION 1: Tier 3 Approval Queue */}
      <VoxelCard className="voxel-enter space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <ShieldAlert className="w-5 h-5 text-sunny-amber shrink-0" />
            <h2 className="text-lg font-extrabold text-ink">Tier 3 Approval Queue</h2>
            <VoxelBadge tone={pendingApprovals.length > 0 ? "amber" : "green"} mono>
              {pendingApprovals.length} pending
            </VoxelBadge>
          </div>
        </div>

        {approvals.length > 0 ? (
          <div className="space-y-3">
            {approvals.slice(0, 12).map((req) => (
              <div
                key={req.id}
                className={`p-4 rounded-control border-[1.5px] space-y-2 ${
                  req.status === "pending"
                    ? "bg-sunny-amber-tint/55 border-[#F5D49B]"
                    : "bg-surface border-border-voxel"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-metric font-bold text-sm text-ink">
                      #{req.id} &middot; {req.action_type}
                    </span>
                    <VoxelBadge
                      tone={
                        req.status === "pending"
                          ? "amber"
                          : req.status === "approved"
                            ? "green"
                            : "coral"
                      }
                      mono
                    >
                      {req.status}
                    </VoxelBadge>
                  </div>
                  <span className="text-xs font-metric text-ink-secondary">
                    Requested by {req.requested_by} &middot; {formatJakartaTime(req.created_at)}
                  </span>
                </div>
                {req.reason && <p className="text-xs text-ink">{req.reason}</p>}
                <pre className="p-2.5 rounded bg-surface-muted/70 border border-border-voxel font-metric text-[11px] overflow-x-auto">
                  {JSON.stringify(req.payload, null, 2)}
                </pre>
                {req.status === "pending" && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <VoxelButton
                      size="sm"
                      variant="primary"
                      disabled={busyKey === `approval:${req.id}`}
                      onClick={() => void handleResolveApproval(req.id, "approve")}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Approve &amp; Execute
                    </VoxelButton>
                    <VoxelButton
                      size="sm"
                      variant="danger"
                      disabled={busyKey === `approval:${req.id}`}
                      onClick={() => void handleResolveApproval(req.id, "reject")}
                    >
                      Reject
                    </VoxelButton>
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <EmptyState
            icon={ShieldCheck}
            title="Approval queue is clear"
            description="High-impact Hermes Agent calls (tasks requiring approval or destructive container stop actions) pause here for owner consent."
          />
        )}
      </VoxelCard>

      {/* SECTION 2: Asymmetric Split — Connections Vault (7/12) + Hermes Scoped API Keys (5/12) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <VoxelCard className="lg:col-span-7 min-w-0 voxel-enter space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap min-w-0">
              <Lock className="w-5 h-5 text-voxel-green shrink-0" />
              <h2 className="text-lg font-extrabold text-ink">Connections Vault</h2>
              <VoxelBadge tone="green">Fernet Encrypted</VoxelBadge>
            </div>
            <VoxelButton size="sm" variant="secondary" onClick={onOpenAddConnection}>
              <Plus className="w-3.5 h-3.5" />
              Add
            </VoxelButton>
          </div>

          {connections.length > 0 ? (
            <div className="divide-y divide-border-voxel">
              {connections.map((conn) => (
                <div key={conn.id} className="py-3.5 first:pt-0 last:pb-0 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span className="font-extrabold text-sm text-ink break-words">{conn.name}</span>
                      <VoxelBadge tone="blue" mono>
                        {conn.provider}
                      </VoxelBadge>
                      <VoxelBadge tone={conn.configured ? "green" : "coral"}>
                        {conn.configured ? "Configured" : "Key Error"}
                      </VoxelBadge>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <VoxelButton
                        size="sm"
                        variant="secondary"
                        disabled={busyKey === `test:${conn.id}`}
                        onClick={() => void handleTestConnection(conn)}
                      >
                        <Zap className="w-3.5 h-3.5 text-sunny-amber" />
                        Test Connection
                      </VoxelButton>
                      <VoxelButton
                        size="sm"
                        variant="secondary"
                        onClick={() => onEditConnection(conn)}
                        title="Edit connection"
                        aria-label={`Edit connection ${conn.name}`}
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </VoxelButton>
                      <VoxelButton
                        size="sm"
                        variant="ghost"
                        disabled={busyKey === `del-conn:${conn.id}`}
                        onClick={() => void handleDeleteConnection(conn)}
                        aria-label={`Delete connection ${conn.name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5 text-lava-coral" />
                      </VoxelButton>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {Object.entries(conn.masked_config).map(([k, v]) => (
                      <span
                        key={k}
                        className="max-w-full break-all px-2 py-0.5 rounded bg-surface-muted/70 border border-border-voxel font-metric text-[11px] text-ink-secondary"
                      >
                        {k}: <strong className="text-ink">{v}</strong>
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState
              icon={Lock}
              title="Vault is empty"
              description="Store Telegram bots, Discord webhooks, GitHub PATs, or Hermes Agent webhook endpoints encrypted with Fernet."
              actionLabel="Add Connection"
              onAction={onOpenAddConnection}
            />
          )}
        </VoxelCard>

        {/* Hermes Scoped API Keys */}
        <VoxelCard className="lg:col-span-5 min-w-0 voxel-enter space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Bot className="w-5 h-5 text-cube-blue shrink-0" />
              <h2 className="text-lg font-extrabold text-ink">Hermes API Keys</h2>
            </div>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(openApiUrl);
                pushToast("success", "Copied /api/agent/openapi.json URL");
              }}
              className="inline-flex items-center gap-1 text-xs font-bold font-metric text-cube-blue hover:underline shrink-0"
            >
              <Copy className="w-3 h-3" />
              OpenAPI JSON
            </button>
          </div>

          {createdPlaintextKey && (
            <div className="p-3.5 rounded-control bg-voxel-green-tint border border-[#B8E8CB] space-y-2">
              <div className="text-xs font-extrabold text-voxel-green-deep">
                Copy Key Now — Shown Once Only
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 px-2.5 py-1.5 rounded bg-surface border border-border-voxel font-metric text-[11px] break-all">
                  {createdPlaintextKey}
                </code>
                <VoxelButton
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    void navigator.clipboard.writeText(createdPlaintextKey);
                    setCopiedKey(true);
                  }}
                >
                  {copiedKey ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                </VoxelButton>
              </div>
            </div>
          )}

          <form
            onSubmit={handleCreateApiKey}
            className="p-3.5 rounded-control bg-surface-muted/50 border border-border-voxel space-y-3"
          >
            <div className="space-y-1">
              <label className="block text-xs font-bold text-ink">Key Label</label>
              <input
                required
                value={newKeyName}
                onChange={(e) => setNewKeyName(e.target.value)}
                className="voxel-input text-xs"
                placeholder="Hermes Agent"
              />
            </div>

            <div className="space-y-1.5">
              <span className="block text-xs font-bold text-ink">Granted Scopes</span>
              <div className="space-y-1.5">
                {ALL_SCOPES.map((sc) => (
                  <label
                    key={sc.id}
                    className="flex items-start gap-2 text-xs cursor-pointer select-none"
                  >
                    <input
                      type="checkbox"
                      checked={selectedScopes.includes(sc.id)}
                      onChange={() => toggleScope(sc.id)}
                      className="mt-0.5 accent-voxel-green"
                    />
                    <span>
                      <strong className="font-metric text-ink">{sc.label}</strong>
                      <span className="text-ink-secondary block text-[11px]">{sc.desc}</span>
                    </span>
                  </label>
                ))}
              </div>
            </div>

            <VoxelButton
              type="submit"
              size="sm"
              variant="primary"
              disabled={busyKey === "create-key"}
              className="w-full"
            >
              <KeyRound className="w-3.5 h-3.5" />
              Issue Scoped X-API-Key
            </VoxelButton>
          </form>

          {apiKeys.length > 0 && (
            <div className="divide-y divide-border-voxel border border-border-voxel rounded-control overflow-hidden">
              {apiKeys.map((k) => {
                const isEditing = editingKeyId === k.id;
                return (
                  <div key={k.id} className="p-3 bg-surface space-y-2">
                    {isEditing ? (
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-extrabold text-ink">
                            Edit API Key ({k.key_prefix}••••)
                          </span>
                          <button
                            type="button"
                            onClick={() => setEditingKeyId(null)}
                            className="p-1 rounded hover:bg-surface-muted text-ink-secondary"
                            aria-label="Cancel edit API key"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <input
                          required
                          value={editKeyName}
                          onChange={(e) => setEditKeyName(e.target.value)}
                          className="voxel-input text-xs"
                          placeholder="Key label"
                        />
                        <div className="flex flex-wrap gap-1.5">
                          {ALL_SCOPES.map((sc) => {
                            const active = editKeyScopes.includes(sc.id);
                            return (
                              <button
                                key={sc.id}
                                type="button"
                                onClick={() => toggleEditKeyScope(sc.id)}
                                className={`px-2 py-0.5 rounded-badge text-[11px] font-metric font-bold border ${
                                  active
                                    ? "bg-voxel-green-tint text-voxel-green-deep border-[#B8E8CB]"
                                    : "bg-surface-muted/60 text-ink-secondary border-border-voxel"
                                }`}
                              >
                                {sc.label}
                              </button>
                            );
                          })}
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink cursor-pointer">
                            <input
                              type="checkbox"
                              checked={editKeyActive}
                              onChange={(e) => setEditKeyActive(e.target.checked)}
                              className="accent-voxel-green"
                            />
                            {editKeyActive ? "Active" : "Disabled"}
                          </label>
                          <div className="flex items-center gap-1.5">
                            <VoxelButton
                              size="sm"
                              variant="ghost"
                              onClick={() => setEditingKeyId(null)}
                            >
                              Cancel
                            </VoxelButton>
                            <VoxelButton
                              size="sm"
                              variant="primary"
                              disabled={busyKey === `save-key:${k.id}`}
                              onClick={() => void handleSaveApiKey(k.id)}
                            >
                              Save
                            </VoxelButton>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0 flex-1 break-words flex items-center gap-1.5 flex-wrap">
                            <span className="font-bold text-xs text-ink">{k.name}</span>
                            <span className="font-metric text-[11px] text-ink-secondary">
                              {k.key_prefix}••••
                            </span>
                            {!k.is_active && (
                              <VoxelBadge tone="amber" mono>
                                disabled
                              </VoxelBadge>
                            )}
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <VoxelButton
                              size="sm"
                              variant="secondary"
                              onClick={() => startEditKey(k)}
                              title="Edit API Key"
                              aria-label={`Edit API key ${k.name}`}
                            >
                              <Edit3 className="w-3 h-3" />
                            </VoxelButton>
                            <VoxelButton
                              size="sm"
                              variant="ghost"
                              disabled={busyKey === `revoke:${k.id}`}
                              onClick={() => void handleRevokeKey(k)}
                              title="Revoke API Key"
                              aria-label={`Revoke API key ${k.name}`}
                            >
                              <Trash2 className="w-3.5 h-3.5 text-lava-coral" />
                            </VoxelButton>
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {k.scopes.map((sc) => (
                            <VoxelBadge key={sc} tone="blue" mono>
                              {sc}
                            </VoxelBadge>
                          ))}
                        </div>
                        <div className="text-[11px] font-metric text-ink-secondary">
                          Last used: {formatJakartaTime(k.last_used_at)}
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </VoxelCard>
      </div>

      {/* SECTION 3: Owner Account Settings */}
      <VoxelCard className="voxel-enter max-w-xl space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <UserCog className="w-5 h-5 text-ink-secondary shrink-0" />
          <h2 className="text-lg font-extrabold text-ink">Owner Account</h2>
          <VoxelBadge tone="neutral" mono>
            {user.username}
          </VoxelBadge>
        </div>

        <form onSubmit={handleChangePassword} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="block text-xs font-bold text-ink">Current Password</label>
              <input
                required
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="voxel-input text-sm"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-xs font-bold text-ink">New Password (min 8 chars)</label>
              <input
                required
                minLength={8}
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="voxel-input text-sm"
              />
            </div>
          </div>
          <VoxelButton type="submit" size="sm" variant="secondary" disabled={changingPassword}>
            <Lock className="w-3.5 h-3.5" />
            {changingPassword ? "Updating..." : "Update Password"}
          </VoxelButton>
        </form>
      </VoxelCard>
    </div>
  );
}
