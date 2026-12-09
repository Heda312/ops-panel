import { useMemo, useState } from "react";
import {
  Activity,
  BookOpen,
  Bot,
  Check,
  Command,
  Copy,
  Cpu,
  Database,
  GitBranch,
  Globe,
  HardDrive,
  KeyRound,
  Layers,
  Server,
  ShieldCheck,
  Sparkles,
  Terminal,
  Workflow,
  Wrench,
} from "lucide-react";
import { useI18n } from "../lib/i18n";
import { getRouteQueryParam, setRouteQueryParam } from "../lib/router";
import type { NavTab } from "../components/AppShell";
import { useToast } from "../components/ToastProvider";
import { VoxelBadge } from "../components/VoxelBadge";
import { VoxelButton } from "../components/VoxelButton";
import { VoxelCard } from "../components/VoxelCard";
import {
  buildDocsDataset,
  type DocSectionId,
  type FieldDocRow,
  type RuntimeFlowStep,
  type UseCaseCard,
} from "./docsContent";

interface DocsProps {
  displayHost: string;
  onNavigate: (tab: NavTab) => void;
}

const VALID_SECTIONS = new Set<DocSectionId>([
  "quickstart",
  "services",
  "tasks",
  "backups",
  "github",
  "vault",
  "shortcuts",
]);

function FieldTable({ rows, isId }: { rows: FieldDocRow[]; isId: boolean }) {
  return (
    <div className="overflow-x-auto border border-border-voxel rounded-control">
      <table className="w-full min-w-[540px] text-left border-collapse text-xs">
        <thead>
          <tr className="bg-surface-muted/80 text-ink-secondary font-bold border-b border-border-voxel">
            <th className="py-2 px-3">{isId ? "Kolom / Tipe" : "Field / Type"}</th>
            <th className="py-2 px-3">{isId ? "Status" : "Required"}</th>
            <th className="py-2 px-3">{isId ? "Contoh Isi" : "Example"}</th>
            <th className="py-2 px-3">{isId ? "Kegunaan" : "Usage"}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border-voxel">
          {rows.map((r) => (
            <tr key={r.field} className="bg-surface align-top">
              <td className="py-2 px-3 font-bold text-ink whitespace-nowrap">{r.field}</td>
              <td className="py-2 px-3 whitespace-nowrap">
                <VoxelBadge tone={r.required ? "green" : "neutral"} mono>
                  {r.required ? (isId ? "Wajib" : "Required") : isId ? "Opsional" : "Optional"}
                </VoxelBadge>
              </td>
              <td className="py-2 px-3 font-metric text-[11px] text-cube-blue break-all">
                {r.example}
              </td>
              <td className="py-2 px-3 text-ink-secondary leading-relaxed">{r.desc}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RuntimeFlowList({
  title,
  steps,
}: {
  title: string;
  steps: RuntimeFlowStep[];
}) {
  return (
    <div className="p-4 rounded-control bg-canvas/75 border-[1.5px] border-border-voxel space-y-3">
      <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-voxel-green-deep">
        <Cpu className="w-4 h-4 shrink-0" />
        <span>{title}</span>
      </div>
      <div className="space-y-2.5">
        {steps.map((item) => (
          <div
            key={item.step}
            className="flex items-start gap-3 p-2.5 rounded-control bg-surface border border-border-voxel"
          >
            <span className="w-6 h-6 rounded-badge bg-voxel-green text-surface font-metric font-extrabold text-xs flex items-center justify-center shrink-0 shadow-[0_2px_0_var(--green-deep)]">
              {item.step}
            </span>
            <div className="min-w-0 space-y-0.5">
              <div className="font-extrabold text-xs text-ink">{item.title}</div>
              <p className="text-xs text-ink-secondary leading-relaxed">{item.detail}</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function UseCaseGrid({
  title,
  items,
}: {
  title: string;
  items: UseCaseCard[];
}) {
  return (
    <div className="space-y-2.5">
      <div className="flex items-center gap-1.5 text-sm font-extrabold text-ink">
        <Sparkles className="w-4 h-4 text-sunny-amber shrink-0" />
        <h3>{title}</h3>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {items.map((uc) => (
          <div
            key={uc.title}
            className="p-3.5 rounded-control bg-surface-muted/45 border-[1.5px] border-border-voxel shadow-[0_2px_0_var(--shadow-voxel)] space-y-2 flex flex-col"
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <VoxelBadge tone="blue" mono>
                {uc.badge}
              </VoxelBadge>
            </div>
            <div className="font-extrabold text-xs text-ink leading-snug">{uc.title}</div>
            <p className="text-[11px] text-ink-secondary leading-relaxed">{uc.scenario}</p>
            <ol className="list-decimal pl-4 space-y-1 text-[11px] text-ink leading-relaxed pt-1 border-t border-border-voxel/70">
              {uc.steps.map((s, idx) => (
                <li key={idx}>{s}</li>
              ))}
            </ol>
          </div>
        ))}
      </div>
    </div>
  );
}

function CodeBlock({ code, label }: { code: string; label?: string }) {
  const { pushToast } = useToast();
  const { lang } = useI18n();
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard.writeText(code);
    setCopied(true);
    pushToast("success", lang === "id" ? "Kode disalin" : "Snippet copied");
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="space-y-1">
      {label && <div className="text-[11px] font-bold text-ink-secondary">{label}</div>}
      <div className="relative">
        <pre className="voxel-console p-3 pr-10 text-[11px] overflow-x-auto whitespace-pre">
          {code}
        </pre>
        <button
          type="button"
          onClick={handleCopy}
          className="absolute top-2 right-2 p-1.5 rounded bg-surface/15 hover:bg-surface/25 text-[#FFFDF9]"
          aria-label="Copy snippet"
          title={lang === "id" ? "Salin" : "Copy"}
        >
          {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
        </button>
      </div>
    </div>
  );
}

export function Docs({ displayHost, onNavigate }: DocsProps) {
  const { lang } = useI18n();
  const isId = lang === "id";

  const [section, setSection] = useState<DocSectionId>(() => {
    const fromUrl = getRouteQueryParam("section") as DocSectionId | null;
    return fromUrl && VALID_SECTIONS.has(fromUrl) ? fromUrl : "quickstart";
  });

  const handleSelectSection = (next: DocSectionId) => {
    setSection(next);
    setRouteQueryParam("section", next);
  };

  const data = useMemo(() => buildDocsDataset(isId, displayHost), [isId, displayHost]);

  const sections: Array<{ id: DocSectionId; label: string; icon: typeof BookOpen }> = [
    {
      id: "quickstart",
      label: isId ? "Arsitektur, Runtime & Mulai Cepat" : "Architecture, Runtime & Quick Start",
      icon: Activity,
    },
    {
      id: "services",
      label: isId ? "Overview, Docker, Port & Monitor" : "Overview, Docker, Ports & Monitors",
      icon: Server,
    },
    {
      id: "tasks",
      label: isId ? "Dynamic Task, Vault & Pipeline" : "Dynamic Tasks, Vault & Pipelines",
      icon: Workflow,
    },
    {
      id: "backups",
      label: isId ? "Database Backup & Artifacts" : "Database Backups & Artifacts",
      icon: Database,
    },
    {
      id: "github",
      label: isId ? "GitHub Auto-Deploy & Issues" : "GitHub Auto-Deploy & Issues",
      icon: GitBranch,
    },
    {
      id: "vault",
      label: isId ? "Vault (9 Provider) & Hermes Agent" : "Vault (9 Providers) & Hermes Agent",
      icon: KeyRound,
    },
    {
      id: "shortcuts",
      label: isId ? "Pintasan, SSE & Troubleshooting" : "Shortcuts, SSE & Troubleshooting",
      icon: Command,
    },
  ];

  const dockerLabelsSnippet = `labels:
  panel.name: "Ollama LLM"
  panel.group: "AI"
  panel.url: "https://ollama.example.com"
  panel.health_url: "http://${displayHost}:11434/api/tags"
  panel.github_repo: "owner/repo"
  panel.ignore: "false"`;

  const rcloneSnippet = `# 1. Jalankan di komputer/laptop lokal Anda (atau server dengan browser):
rclone config

# 2. Tampilkan blok konfigurasi remote (mis. bernama 'gdrive'):
rclone config show gdrive

# Contoh hasil yang ditempel ke Connections Vault (provider: rclone_remote):
[gdrive]
type = drive
scope = drive
token = {"access_token":"...","refresh_token":"..."}`;

  const shellVaultSnippet = `# Contoh Shell Task yang menautkan:
# - Vault 'App Secrets' (custom_secret, env_prefix: CF_)
# - Vault 'Google Drive' (rclone_remote -> otomatis set $RCLONE_CONFIG)

set -e
echo "Syncing media archive to Google Drive..."
rclone sync /backups/media "$GOOGLE_DRIVE_REMOTE_NAME:$GOOGLE_DRIVE_BASE_PATH/media" --fast-list

echo "Purging Cloudflare cache..."
curl -fsS -X POST "https://api.cloudflare.com/client/v4/zones/$CF_ZONE_ID/purge_cache" \\
  -H "Authorization: Bearer $CF_API_TOKEN" \\
  -H "Content-Type: application/json" \\
  --data '{"purge_everything":true}'`;

  const webhookTaskSnippet = `# Memicu task bertipe trigger 'webhook' dari n8n, CI, atau server luar:
curl -X POST "${window.location.origin}/api/hooks/task/<TASK_ID>" \\
  -H "X-Webhook-Token: whk_<TOKEN_SATU_KALI>"`;

  const openApiUrl = `${window.location.origin}/api/agent/openapi.json`;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-2xl font-extrabold text-ink">
              {isId ? "Panduan Lengkap & Alur Runtime Ops Panel" : "Complete Guide & Runtime Reference"}
            </h1>
            <VoxelBadge tone="green" mono>
              {isId ? "ID" : "EN"}
            </VoxelBadge>
          </div>
          <p className="text-sm text-ink-secondary">
            {isId
              ? "Dokumentasi menyeluruh arsitektur, alur runtime tiap modul, 9 provider Vault, backup database multi-destinasi, pipeline, serta studi kasus praktis."
              : "End-to-end reference covering system architecture, per-module runtime flows, 9 Vault providers, multi-destination DB backups, pipelines, and practical use cases."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <VoxelButton size="sm" variant="secondary" onClick={() => onNavigate("connections")}>
            <KeyRound className="w-3.5 h-3.5" />
            {isId ? "Buka Vault" : "Open Vault"}
          </VoxelButton>
          <VoxelButton size="sm" variant="secondary" onClick={() => onNavigate("automations")}>
            <Workflow className="w-3.5 h-3.5" />
            {isId ? "Ke Otomasi" : "Open Automations"}
          </VoxelButton>
          <VoxelButton size="sm" variant="primary" onClick={() => onNavigate("overview")}>
            <Activity className="w-3.5 h-3.5" />
            {isId ? "Ke Ringkasan" : "Overview"}
          </VoxelButton>
        </div>
      </div>

      {/* Asymmetric 4/12 Sticky Sidebar + 8/12 Content */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <VoxelCard className="lg:col-span-4 lg:sticky lg:top-24 min-w-0 space-y-2">
          <div className="flex items-center gap-2 pb-2 border-b border-border-voxel">
            <BookOpen className="w-4 h-4 text-voxel-green shrink-0" />
            <span className="text-xs font-extrabold uppercase tracking-wider text-ink-secondary">
              {isId ? "Daftar Bab Panduan" : "Guide Chapters"}
            </span>
          </div>
          <div className="space-y-1">
            {sections.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectSection(item.id)}
                  className={`w-full text-left flex items-center gap-2.5 px-3 py-2 rounded-control text-xs font-bold border transition-colors ${
                    active
                      ? "bg-voxel-green-tint text-voxel-green-deep border-[#B8E8CB] shadow-[0_2px_0_#B8E8CB]"
                      : "bg-transparent text-ink-secondary border-transparent hover:bg-surface-muted/70 hover:text-ink"
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>
          <div className="pt-2 border-t border-border-voxel text-[11px] text-ink-secondary leading-relaxed">
            {isId
              ? "Tip: Ganti bahasa ID/EN lewat tombol bahasa di bilah atas kapan saja."
              : "Tip: Switch EN/ID anytime using the language toggle in the top bar."}
          </div>
        </VoxelCard>

        <div className="lg:col-span-8 min-w-0 space-y-6">
          {/* 1. QUICKSTART & ARCHITECTURE */}
          {section === "quickstart" && (
            <VoxelCard className="voxel-enter space-y-5">
              <div className="flex items-center gap-2">
                <Activity className="w-5 h-5 text-voxel-green shrink-0" />
                <h2 className="text-lg font-extrabold text-ink">
                  {isId
                    ? "Arsitektur Modular Monolith & Peta Runtime"
                    : "Modular Monolith Architecture & Runtime Map"}
                </h2>
              </div>

              <p className="text-sm text-ink-secondary leading-relaxed">
                {isId
                  ? "Seluruh Ops Panel dikemas dalam 2 container saja — tanpa PostgreSQL, tanpa Redis/Celery, dan tanpa stack monitoring berat. Container ops-panel (FastAPI + React PWA + SQLite WAL + CLI backup/SSH/rclone) berjalan pada network_mode: host agar dapat menjangkau LAN maupun jaringan luar, didampingi docker-socket-proxy di 127.0.0.1:2375 sebagai batas keamanan Docker."
                  : "Ops Panel runs as a lean 2-container modular monolith — zero external PostgreSQL, Redis, or Celery sprawl. The ops-panel container (FastAPI + React PWA + SQLite WAL + backup/SSH/rclone clients) runs with network_mode: host to reach LAN and external networks, paired with docker-socket-proxy on 127.0.0.1:2375."}
              </p>

              {/* Volume & Container Runtime Box */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="p-3.5 rounded-control bg-voxel-green-tint/55 border border-[#B8E8CB] space-y-1.5">
                  <div className="font-extrabold text-voxel-green-deep">
                    1. ops-panel (App Container)
                  </div>
                  <ul className="list-disc pl-4 space-y-1 text-ink leading-relaxed">
                    <li>
                      <code className="font-metric">./data:/data</code> — SQLite WAL (
                      <code className="font-metric">panel.db</code>) &amp;{" "}
                      <code className="font-metric">deploy-logs/</code>
                    </li>
                    <li>
                      <code className="font-metric">./backups:/backups</code> —{" "}
                      {isId ? "Penyimpanan lokal arsip backup database" : "Local database backup archive root"}
                    </li>
                    <li>
                      <code className="font-metric">./scripts:/app/scripts</code> —{" "}
                      {isId ? "Script custom & wrapper deploy SSH" : "Custom scripts & SSH deploy wrapper"}
                    </li>
                    <li>
                      <code className="font-metric">/proc</code> &amp;{" "}
                      <code className="font-metric">/sys</code> (<code className="font-metric">:ro</code>) —{" "}
                      {isId ? "Telemetri hardware asli host Linux" : "Read-only Linux host hardware telemetry"}
                    </li>
                  </ul>
                </div>

                <div className="p-3.5 rounded-control bg-cube-blue-tint/55 border border-[#BFD6FB] space-y-1.5">
                  <div className="font-extrabold text-[#255FC4]">
                    2. ops-docker-proxy (Security Sidecar)
                  </div>
                  <ul className="list-disc pl-4 space-y-1 text-ink leading-relaxed">
                    <li>
                      Bind khusus loopback <code className="font-metric">127.0.0.1:2375</code>
                    </li>
                    <li>
                      {isId ? "Dibuka:" : "Allowed:"}{" "}
                      <code className="font-metric">CONTAINERS=1, INFO=1, EVENTS=1, POST=1</code>
                    </li>
                    <li>
                      {isId ? "Diblokir:" : "Blocked:"}{" "}
                      <code className="font-metric">EXEC=0, IMAGES=0, SECRETS=0, SWARM=0, SYSTEM=0</code>
                    </li>
                    <li>
                      {isId
                        ? "CLI terpasang: git, curl, ssh/sshpass, pg_dump, mariadb-dump, sqlite3, rclone, rsync, gzip."
                        : "Bundled CLIs: git, curl, ssh/sshpass, pg_dump, mariadb-dump, sqlite3, rclone, rsync, gzip."}
                    </li>
                  </ul>
                </div>
              </div>

              {/* Background Scheduler & SSE Loops */}
              <div className="space-y-2">
                <h3 className="text-sm font-extrabold text-ink">
                  {isId
                    ? "Peta Background Loop & Real-Time Stream (Saat Container Hidup)"
                    : "Background Loops & Real-Time Streams (Active at Runtime)"}
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                  {data.architectureLoops.map((loop) => (
                    <div
                      key={loop.name}
                      className="p-3 rounded-control bg-surface-muted/50 border border-border-voxel space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="font-extrabold text-ink">{loop.name}</span>
                        <VoxelBadge tone="blue" mono>
                          {loop.cadence}
                        </VoxelBadge>
                      </div>
                      <p className="text-[11px] text-ink-secondary leading-relaxed">{loop.detail}</p>
                    </div>
                  ))}
                </div>
              </div>

              {/* 5-Step Setup Order */}
              <div className="space-y-2">
                <h3 className="text-sm font-extrabold text-ink">
                  {isId ? "Urutan Setup yang Disarankan (5 Langkah)" : "Recommended Setup Order (5 Steps)"}
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {[
                    {
                      step: "01",
                      title: isId ? "Isi Connections Vault" : "Populate Connections Vault",
                      desc: isId
                        ? "Simpan koneksi Database, SSH, rclone Cloud, Custom Secret, GitHub PAT, serta Telegram/Discord lalu klik Uji Koneksi."
                        : "Store Database, SSH, rclone Cloud, Custom Secrets, GitHub PAT, and Telegram/Discord entries and verify via Test Connection.",
                      tab: "connections" as NavTab,
                    },
                    {
                      step: "02",
                      title: isId ? "Atur Layanan, Domain & Monitor" : "Configure Services, Domains & Monitors",
                      desc: isId
                        ? "Cek container auto-discovery, atur Domain Kustom jika di balik reverse proxy, lalu tambahkan Monitor HTTP/TCP untuk layanan penting."
                        : "Inspect auto-discovered containers, assign Custom Domains for reverse-proxied apps, and add HTTP/TCP monitors.",
                      tab: "services" as NavTab,
                    },
                    {
                      step: "03",
                      title: isId ? "Buat Backup Database & Pipeline" : "Create Database Backups & Pipelines",
                      desc: isId
                        ? "Buka Otomasi -> Task Baru -> pilih Quick Starter Template (PostgreSQL/MySQL/SQLite Backup, SSH Remote, atau Pipeline) -> jalankan Test Run."
                        : "Open Automations -> New Task -> pick a Quick Starter Template (DB Backup, SSH Remote, or Pipeline) and verify via Test Run.",
                      tab: "automations" as NavTab,
                    },
                    {
                      step: "04",
                      title: isId ? "Tautkan Repo GitHub & Webhook" : "Link GitHub Repos & Webhooks",
                      desc: isId
                        ? "Pasangkan Deploy Task ke Repo GitHub dan masukkan Webhook URL + HMAC Secret agar setiap git push memicu auto-rebuild."
                        : "Attach a Deploy Task to each GitHub repo and add the Webhook URL + HMAC Secret so every push auto-rebuilds.",
                      tab: "automations" as NavTab,
                    },
                    {
                      step: "05",
                      title: isId ? "Hubungkan Hermes Agent (Opsional)" : "Connect Hermes Agent (Optional)",
                      desc: isId
                        ? "Terbitkan Scoped API Key, import /api/agent/openapi.json, dan centang allow_agent (+ Tier 3 Approval) hanya pada task yang diizinkan."
                        : "Issue a Scoped API Key, import /api/agent/openapi.json, and enable allow_agent (+ Tier 3 Approval) only on trusted tasks.",
                      tab: "connections" as NavTab,
                    },
                  ].map((card) => (
                    <div
                      key={card.step}
                      onClick={() => onNavigate(card.tab)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onNavigate(card.tab);
                        }
                      }}
                      className="p-3.5 rounded-control border-[1.5px] border-border-voxel bg-surface hover:bg-canvas/70 cursor-pointer space-y-1.5 shadow-[0_2px_0_var(--shadow-voxel)]"
                    >
                      <div className="flex items-center gap-2">
                        <VoxelBadge tone="green" mono>
                          {card.step}
                        </VoxelBadge>
                        <span className="font-extrabold text-sm text-ink">{card.title}</span>
                      </div>
                      <p className="text-xs text-ink-secondary leading-relaxed">{card.desc}</p>
                    </div>
                  ))}
                </div>
              </div>
            </VoxelCard>
          )}

          {/* 2. OVERVIEW, DOCKER SERVICES, PORTS & MONITORS */}
          {section === "services" && (
            <VoxelCard className="voxel-enter space-y-5">
              <div className="flex items-center gap-2">
                <Globe className="w-5 h-5 text-voxel-green shrink-0" />
                <h2 className="text-lg font-extrabold text-ink">
                  {isId
                    ? "Overview, Layanan Docker, Auto Port Map & Monitor LAN"
                    : "Overview, Docker Services, Auto Port Map & LAN Monitors"}
                </h2>
              </div>

              <RuntimeFlowList
                title={
                  isId
                    ? "Alur Runtime: Ringkasan (Overview) & Host Telemetry SSE"
                    : "Runtime Flow: Overview & Host Telemetry SSE"
                }
                steps={data.overviewFlow}
              />

              <RuntimeFlowList
                title={
                  isId
                    ? "Alur Runtime: Docker Auto-Discovery, Port Map & Container Drawer"
                    : "Runtime Flow: Docker Auto-Discovery, Port Map & Container Drawer"
                }
                steps={data.dockerFlow}
              />

              <RuntimeFlowList
                title={
                  isId
                    ? "Alur Runtime: Manual LAN / External Monitors (HTTP & TCP)"
                    : "Runtime Flow: Manual LAN / External Monitors (HTTP & TCP)"
                }
                steps={data.monitorFlow}
              />

              <div className="p-4 rounded-control bg-voxel-green-tint/70 border border-[#B8E8CB] space-y-2 text-xs text-ink">
                <div className="font-extrabold text-voxel-green-deep">
                  {isId
                    ? "Mapping IP LAN Host vs Domain Website Layanan"
                    : "Host LAN IP Mapping vs Custom Service Domains"}
                </div>
                <ul className="list-disc pl-4 space-y-1.5 leading-relaxed">
                  <li>
                    <strong>
                      {isId ? "Link port default selalu pakai IP LAN host" : "Default port links always use host LAN IP"}
                    </strong>{" "}
                    (<code className="font-metric">{`http://${displayHost}:<port>`}</code>) —{" "}
                    {isId
                      ? "tidak mengikuti domain reverse proxy tempat Ops Panel dibuka."
                      : "never inheriting the reverse-proxy domain where Ops Panel is hosted."}
                  </li>
                  <li>
                    <strong>
                      {isId ? "Override UI di SQLite:" : "UI Overrides in SQLite:"}
                    </strong>{" "}
                    {isId
                      ? "Klik tombol Ubah (ikon pensil) pada kartu container untuk menyimpan Domain Kustom, Nama Tampilan, dan Grup yang otomatis menimpa label Docker."
                      : "Click Edit on any container card to persist Custom Domain URL, Display Name, and Group in SQLite above Docker labels."}
                  </li>
                </ul>
              </div>

              <UseCaseGrid
                title={isId ? "Use Case Layanan & Monitoring" : "Services & Monitoring Use Cases"}
                items={data.serviceUseCases}
              />

              <div className="space-y-2">
                <h3 className="text-sm font-extrabold text-ink">
                  {isId ? "Panduan Kolom Monitor LAN" : "Manual LAN Monitor Field Reference"}
                </h3>
                <FieldTable rows={data.monitorFields} isId={isId} />
              </div>

              <div className="space-y-2">
                <h3 className="text-sm font-extrabold text-ink">
                  {isId
                    ? "Label Opsional Docker (docker-compose.yml)"
                    : "Optional Docker Labels (docker-compose.yml)"}
                </h3>
                <CodeBlock code={dockerLabelsSnippet} />
              </div>
            </VoxelCard>
          )}

          {/* 3. DYNAMIC TASK ENGINE, VAULT INJECTION, SSH & PIPELINE */}
          {section === "tasks" && (
            <VoxelCard className="voxel-enter space-y-5">
              <div className="flex items-center gap-2">
                <Workflow className="w-5 h-5 text-voxel-green shrink-0" />
                <h2 className="text-lg font-extrabold text-ink">
                  {isId
                    ? "Dynamic Task Engine, Vault Secret Injection & Multi-Step Pipeline"
                    : "Dynamic Task Engine, Vault Secret Injection & Multi-Step Pipelines"}
                </h2>
              </div>

              <RuntimeFlowList
                title={
                  isId
                    ? "Alur Runtime: Eksekusi Task, Injeksi Secret Vault & Sensor Log"
                    : "Runtime Flow: Task Execution, Vault Injection & Real-Time Log Redaction"
                }
                steps={data.taskFlow}
              />

              {/* 6 Action Types Summary */}
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5 text-xs">
                {[
                  {
                    badge: "SHELL",
                    tone: "green" as const,
                    desc: isId
                      ? "Jalankan bash/python/rclone/curl di ops-panel dengan injeksi multi-Vault + env_vars + timeout wajib."
                      : "Run bash/python/rclone/curl inside ops-panel with multi-Vault secrets, env_vars & mandatory timeout.",
                  },
                  {
                    badge: "DB BACKUP",
                    tone: "green" as const,
                    desc: isId
                      ? "Builder terstruktur PostgreSQL, MySQL/MariaDB, SQLite ke Local, rclone, SFTP & Telegram + retensi."
                      : "Guided PostgreSQL, MySQL/MariaDB & SQLite backup to Local, rclone, SFTP & Telegram + retention.",
                  },
                  {
                    badge: "SSH REMOTE",
                    tone: "blue" as const,
                    desc: isId
                      ? "Eksekusi perintah jarak jauh di VPS/server Linux luar via OpenSSH dengan key 0600 atau sshpass."
                      : "Execute scripts on external Linux/VPS hosts over OpenSSH using ephemeral 0600 keys or sshpass.",
                  },
                  {
                    badge: "PIPELINE",
                    tone: "amber" as const,
                    desc: isId
                      ? "Rangkai hingga 20 langkah berurutan (db_backup -> shell -> ssh -> http -> docker) dalam satu jadwal."
                      : "Chain up to 20 sequential steps (db_backup -> shell -> ssh -> http -> docker) under one trigger.",
                  },
                  {
                    badge: "HTTP",
                    tone: "blue" as const,
                    desc: isId
                      ? "Request REST/webhook dengan substitusi {{vault.token}}, {{vault.<id>.<key>}}, dan {{env.KEY}}."
                      : "REST/webhook calls with {{vault.token}}, {{vault.<id>.<key>}}, and {{env.KEY}} substitution.",
                  },
                  {
                    badge: "DOCKER",
                    tone: "neutral" as const,
                    desc: isId
                      ? "Start, stop, atau restart container Docker aman melalui docker-socket-proxy."
                      : "Start, stop, or restart discovered Docker containers safely through docker-socket-proxy.",
                  },
                ].map((act) => (
                  <div
                    key={act.badge}
                    className="p-3 rounded-control bg-surface-muted/50 border border-border-voxel space-y-1.5"
                  >
                    <VoxelBadge tone={act.tone} mono>
                      {act.badge}
                    </VoxelBadge>
                    <p className="text-[11px] text-ink-secondary leading-relaxed">{act.desc}</p>
                  </div>
                ))}
              </div>

              <UseCaseGrid
                title={
                  isId
                    ? "Use Case Otomasi Fleksibel (Shell, SSH, Pipeline & Event)"
                    : "Flexible Automation Use Cases (Shell, SSH, Pipeline & Events)"
                }
                items={data.taskUseCases}
              />

              <div className="space-y-2">
                <h3 className="text-sm font-extrabold text-ink flex items-center gap-1.5">
                  <KeyRound className="w-4 h-4 text-voxel-green shrink-0" />
                  {isId
                    ? "Peta Variabel Environment Hasil Injeksi Vault"
                    : "Injected Environment Variables Map (Vault Bindings)"}
                </h3>
                <FieldTable rows={data.vaultInjectionMap} isId={isId} />
              </div>

              <div className="space-y-2">
                <h3 className="text-sm font-extrabold text-ink">
                  {isId ? "Panduan Lengkap Kolom Form Task" : "Task Form Field Reference"}
                </h3>
                <FieldTable rows={data.taskFields} isId={isId} />
              </div>

              <CodeBlock
                label={
                  isId
                    ? "Contoh Shell Task dengan Bound Vault Secrets (rclone + custom_secret tanpa hardcode token):"
                    : "Example Shell Task with Bound Vault Secrets (rclone + custom_secret, zero hardcoded tokens):"
                }
                code={shellVaultSnippet}
              />

              <CodeBlock
                label={
                  isId
                    ? "Contoh Pemicu Inbound Webhook Task (dari n8n / CI / cron luar):"
                    : "Example Inbound Webhook Task Trigger (from n8n / CI / external cron):"
                }
                code={webhookTaskSnippet}
              />
            </VoxelCard>
          )}

          {/* 4. DATABASE BACKUPS, MULTI-DESTINATION, RETENTION & ARTIFACTS */}
          {section === "backups" && (
            <VoxelCard className="voxel-enter space-y-5">
              <div className="flex items-center gap-2">
                <Database className="w-5 h-5 text-voxel-green shrink-0" />
                <h2 className="text-lg font-extrabold text-ink">
                  {isId
                    ? "Database Backup Multi-Destinasi, Retensi & Artifacts Viewer"
                    : "Multi-Destination Database Backups, Retention & Artifacts Viewer"}
                </h2>
              </div>

              <p className="text-sm text-ink-secondary leading-relaxed">
                {isId
                  ? "Fitur db_backup memungkinkan backup otomatis dari database di server lokal, jaringan LAN, maupun VPS/cloud eksternal — mendukung PostgreSQL, MySQL/MariaDB, dan SQLite. Karena container ops-panel membawa client CLI (pg_dump, mariadb-dump, sqlite3, rclone, rsync, ssh, sshpass) sekaligus mendukung mode SSH remote, kamu bisa memilih dump langsung atau lewat terowongan SSH."
                  : "The db_backup action automates snapshots from local, LAN, or external VPS/cloud databases — supporting PostgreSQL, MySQL/MariaDB, and SQLite. Because ops-panel bundles pg_dump, mariadb-dump, sqlite3, rclone, rsync, ssh, and sshpass while also supporting SSH remote execution, you can dump directly or over SSH."}
              </p>

              <RuntimeFlowList
                title={
                  isId
                    ? "Alur Runtime: Dump -> SHA-256 -> Multi-Destinasi -> Retensi -> Artifacts"
                    : "Runtime Flow: Dump -> SHA-256 -> Multi-Destination -> Retention -> Artifacts"
                }
                steps={data.backupFlow}
              />

              {/* Security guarantee box for DB backups */}
              <div className="p-4 rounded-control bg-voxel-green-tint/70 border border-[#B8E8CB] space-y-1.5 text-xs text-ink">
                <div className="font-extrabold text-voxel-green-deep flex items-center gap-1.5">
                  <HardDrive className="w-4 h-4 shrink-0" />
                  {isId
                    ? "Jaminan Keamanan & Integritas Backup"
                    : "Backup Security & Integrity Guarantees"}
                </div>
                <ul className="list-disc pl-4 space-y-1 leading-relaxed">
                  <li>
                    {isId
                      ? "Password DB TIDAK PERNAH ditulis di argumen CLI: PostgreSQL memakai env PGPASSWORD, MySQL/MariaDB memakai env MYSQL_PWD."
                      : "Database passwords are NEVER placed in CLI arguments: PostgreSQL uses PGPASSWORD env and MySQL/MariaDB uses MYSQL_PWD env."}
                  </li>
                  <li>
                    {isId
                      ? "SQLite lokal memakai API Python sqlite3.backup() yang aman terhadap database aktif (WAL mode) tanpa mengunci transaksi."
                      : "Local SQLite uses Python's sqlite3.backup() API for WAL-safe atomic snapshots without locking live traffic."}
                  </li>
                  <li>
                    {isId
                      ? "Endpoint Unduh (/api/backups/{id}/download) hanya melayani file yang tercatat di tabel backup_artifacts (anti path traversal)."
                      : "Downloads (/api/backups/{id}/download) strictly validate catalog records in backup_artifacts to prevent arbitrary path traversal."}
                  </li>
                </ul>
              </div>

              <UseCaseGrid
                title={isId ? "4 Use Case Nyata Backup Database" : "4 Real-World Database Backup Use Cases"}
                items={data.backupUseCases}
              />

              <div className="space-y-2">
                <h3 className="text-sm font-extrabold text-ink">
                  {isId ? "Panduan Pengisian Kolom Database Backup" : "Database Backup Field Reference"}
                </h3>
                <FieldTable rows={data.backupFields} isId={isId} />
              </div>

              <CodeBlock
                label={
                  isId
                    ? "Cara Cepat Menyiapkan rclone.conf untuk Google Drive / OneDrive / Cloudflare R2 / S3:"
                    : "Quick Guide: Generating rclone.conf for Google Drive / OneDrive / Cloudflare R2 / S3:"
                }
                code={rcloneSnippet}
              />
            </VoxelCard>
          )}

          {/* 5. GITHUB AUTO-DEPLOY & QUICK ISSUES */}
          {section === "github" && (
            <VoxelCard className="voxel-enter space-y-5">
              <div className="flex items-center gap-2">
                <GitBranch className="w-5 h-5 text-cube-blue shrink-0" />
                <h2 className="text-lg font-extrabold text-ink">
                  {isId
                    ? "GitHub Auto-Deploy, Local Path, Actions CI & Quick Issues"
                    : "GitHub Auto-Deploy, Local Path, Actions CI & Quick Issues"}
                </h2>
              </div>

              <RuntimeFlowList
                title={
                  isId
                    ? "Alur Runtime: HMAC Webhook -> Host Deploy Gate -> Self-Rebuild Reconciliation"
                    : "Runtime Flow: HMAC Webhook -> Host Deploy Gate -> Self-Rebuild Reconciliation"
                }
                steps={data.githubFlow}
              />

              <div className="p-4 rounded-control bg-cube-blue-tint/70 border border-[#BFD6FB] space-y-2 text-xs text-ink">
                <div className="font-extrabold text-[#255FC4] flex items-center gap-1.5">
                  <Terminal className="w-4 h-4 shrink-0" />
                  {isId
                    ? "Kapan kolom Local Path diisi vs dikosongkan?"
                    : "When should you fill Local Path vs leave it empty?"}
                </div>
                <ul className="list-disc pl-4 space-y-1.5 leading-relaxed">
                  <li>
                    <strong>
                      {isId
                        ? "Isi Local Path jika folder git ter-mount ke dalam container ops-panel"
                        : "Fill Local Path when the git folder is mounted inside ops-panel"}
                    </strong>{" "}
                    {isId
                      ? "(mis. ./project:/srv/project). Dipakai untuk git rev-parse HEAD (badge Behind N commits) atau git pull langsung bila Deploy Task kosong."
                      : "(e.g. ./project:/srv/project). Used for git rev-parse HEAD (Behind N commits badge) or direct git pull when no Deploy Task is set."}
                  </li>
                  <li>
                    <strong>
                      {isId
                        ? "Kosongkan Local Path jika deploy lewat SSH Deploy Task (deploy_project.sh)"
                        : "Leave Local Path blank when deploying via SSH Deploy Task (deploy_project.sh)"}
                    </strong>{" "}
                    {isId
                      ? "karena proyek berada di host Linux. Setelah deploy selesai, host_deploy_gate.sh otomatis mengembalikan head_sha untuk menyinkronkan status."
                      : "because the project lives on the host. host_deploy_gate.sh reports head_sha back automatically after each deploy."}
                  </li>
                </ul>
              </div>

              <UseCaseGrid
                title={isId ? "Use Case Mini Git-Ops" : "Mini Git-Ops Use Cases"}
                items={data.githubUseCases}
              />

              <div className="space-y-2">
                <h3 className="text-sm font-extrabold text-ink">
                  {isId ? "Panduan Pengisian Kolom GitHub Repo" : "GitHub Repo Field Reference"}
                </h3>
                <FieldTable rows={data.repoFields} isId={isId} />
              </div>

              <CodeBlock
                label={
                  isId
                    ? "Contoh Perintah Shell Deploy Task (disarankan timeout 300–600 detik):"
                    : "Example Shell Deploy Task Command (recommended timeout 300–600s):"
                }
                code="sh /app/scripts/deploy_project.sh ops-panel master"
              />
            </VoxelCard>
          )}

          {/* 6. UNIVERSAL CONNECTIONS VAULT & HERMES AGENT */}
          {section === "vault" && (
            <VoxelCard className="voxel-enter space-y-5">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-voxel-green shrink-0" />
                <h2 className="text-lg font-extrabold text-ink">
                  {isId
                    ? "Universal Connections Vault (9 Provider), Hermes Agent & Keamanan"
                    : "Universal Connections Vault (9 Providers), Hermes Agent & Security"}
                </h2>
              </div>

              <RuntimeFlowList
                title={
                  isId
                    ? "Alur Runtime: Keamanan Berlapis (Web UI, Fernet Vault & Hermes 3-Tier)"
                    : "Runtime Flow: Defense-in-Depth Security (Web UI, Fernet Vault & Hermes 3-Tier)"
                }
                steps={data.securityFlow}
              />

              <div className="space-y-2">
                <h3 className="text-sm font-extrabold text-ink">
                  {isId
                    ? "Daftar Lengkap 9 Tipe Penyedia Connections Vault"
                    : "Complete Reference: 9 Connections Vault Providers"}
                </h3>
                <FieldTable rows={data.vaultFields} isId={isId} />
              </div>

              <div className="p-4 rounded-control bg-surface-muted/60 border border-border-voxel space-y-2 text-xs">
                <div className="font-extrabold text-ink inline-flex items-center gap-1.5">
                  <Bot className="w-4 h-4 text-cube-blue" />
                  {isId ? "Model Izin 3-Tier Hermes Agent (/api/agent/*)" : "Hermes Agent 3-Tier Permission Model (/api/agent/*)"}
                </div>
                <ul className="list-disc pl-4 space-y-1 text-ink-secondary leading-relaxed">
                  <li>
                    <strong className="text-ink font-metric">Tier 1 (read):</strong>{" "}
                    {isId
                      ? "Baca ringkasan hemat token (/overview), status container, log error, port map, monitor, repo GitHub, dan daftar task allow_agent."
                      : "Token-efficient /overview, container status, error logs, port map, monitors, GitHub repos, and allowlisted tasks."}
                  </li>
                  <li>
                    <strong className="text-ink font-metric">
                      Tier 2 (run_task, docker_control, github_sync, manage_issues):
                    </strong>{" "}
                    {isId
                      ? "Jalankan task tersimpan dengan allow_agent=true (termasuk db_backup/ssh/pipeline yang diizinkan), restart container, sync repo, atau buat GitHub Issue. Eksekusi shell bebas DILARANG KERAS."
                      : "Invoke saved allow_agent=true tasks (including allowlisted db_backup/ssh/pipeline), restart containers, sync repos, or open issues. Arbitrary shell execution is strictly forbidden."}
                  </li>
                  <li>
                    <strong className="text-ink font-metric">Tier 3 (Approval Queue — HTTP 202):</strong>{" "}
                    {isId
                      ? "Task dengan requires_approval=true atau stop container tertahan di antrean persetujuan dan hanya dieksekusi setelah pemilik klik Setujui & Jalankan."
                      : "Tasks marked requires_approval=true or container stops pause in the approval queue until the owner clicks Approve & Execute."}
                  </li>
                </ul>
              </div>

              <UseCaseGrid
                title={isId ? "Use Case Integrasi Hermes Agent" : "Hermes Agent Integration Use Cases"}
                items={data.agentUseCases}
              />

              <CodeBlock
                label={
                  isId
                    ? "Import OpenAPI Schema Khusus Hermes Agent (kirim header X-API-Key):"
                    : "Dedicated Hermes Agent OpenAPI Schema (pass header X-API-Key):"
                }
                code={`curl -H "X-API-Key: <YOUR_SCOPED_KEY>" ${openApiUrl}`}
              />
            </VoxelCard>
          )}

          {/* 7. SHORTCUTS, SSE & TROUBLESHOOTING */}
          {section === "shortcuts" && (
            <VoxelCard className="voxel-enter space-y-5">
              <div className="flex items-center gap-2">
                <Command className="w-5 h-5 text-cube-blue shrink-0" />
                <h2 className="text-lg font-extrabold text-ink">
                  {isId
                    ? "Pintasan, Live SSE, PWA & Panduan Troubleshooting"
                    : "Shortcuts, Live SSE, PWA & Troubleshooting"}
                </h2>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-ink-secondary leading-relaxed">
                <div className="p-3 rounded-control bg-surface-muted/50 border border-border-voxel space-y-1">
                  <div className="font-extrabold text-ink flex items-center gap-1.5">
                    <Command className="w-3.5 h-3.5 text-cube-blue" />
                    Command Palette (Ctrl + K / Cmd + K)
                  </div>
                  <p>
                    {isId
                      ? "Lompat instan dari halaman mana pun ke Live Logs container, buka Website Layanan, jalankan Dynamic Task, buka Port Aktif, pindah halaman, atau ganti bahasa ID/EN."
                      : "Jump from anywhere to container Live Logs, Service Websites, Dynamic Tasks, Listening Ports, pages, or toggle EN/ID language."}
                  </p>
                </div>

                <div className="p-3 rounded-control bg-surface-muted/50 border border-border-voxel space-y-1">
                  <div className="font-extrabold text-ink flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-voxel-green" />
                    {isId ? "Sinkron Live SSE & Rute URL Terjaga" : "Live SSE Sync & Preserved Routes"}
                  </div>
                  <p>
                    {isId
                      ? "Seluruh stream SSE menampilkan stempel waktu ringkas HH:MM:SS (WIB). Reload (F5) atau selesai self-rebuild tetap mempertahankan halaman, filter, repo terpilih, dan Drawer yang terbuka."
                      : "All SSE streams stamp compact HH:MM:SS times. Browser reloads (F5) or self-rebuilds preserve your exact route, filters, selected repo, and open Container Drawer."}
                  </p>
                </div>
              </div>

              <div className="space-y-2.5">
                <div className="flex items-center gap-1.5 text-sm font-extrabold text-ink">
                  <Wrench className="w-4 h-4 text-sunny-amber shrink-0" />
                  <h3>
                    {isId ? "Troubleshooting Masalah Umum" : "Common Troubleshooting"}
                  </h3>
                </div>
                <div className="space-y-2.5">
                  {data.troubleshooting.map((item) => (
                    <div
                      key={item.symptom}
                      className="p-3.5 rounded-control bg-surface border border-border-voxel space-y-1 text-xs"
                    >
                      <div className="font-extrabold text-ink">{item.symptom}</div>
                      <div className="text-ink-secondary">
                        <strong className="text-ink">
                          {isId ? "Penyebab:" : "Cause:"}
                        </strong>{" "}
                        {item.cause}
                      </div>
                      <div className="text-voxel-green-deep">
                        <strong>{isId ? "Solusi:" : "Fix:"}</strong> {item.fix}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <CodeBlock
                label={
                  isId
                    ? "Perintah rebuild container saat paket CLI baru / update Dockerfile diterapkan:"
                    : "Rebuild command after Dockerfile / CLI package updates:"
                }
                code={`docker compose up -d --build
docker compose ps
curl -s http://127.0.0.1:8090/api/health`}
              />
            </VoxelCard>
          )}
        </div>
      </div>
    </div>
  );
}
