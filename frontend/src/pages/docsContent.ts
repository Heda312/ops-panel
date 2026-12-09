export type DocSectionId =
  | "quickstart"
  | "services"
  | "tasks"
  | "backups"
  | "github"
  | "vault"
  | "shortcuts";

export interface FieldDocRow {
  field: string;
  required: boolean;
  example: string;
  desc: string;
}

export interface RuntimeFlowStep {
  step: string;
  title: string;
  detail: string;
}

export interface UseCaseCard {
  badge: string;
  title: string;
  scenario: string;
  steps: string[];
}

export interface TroubleshootingItem {
  symptom: string;
  cause: string;
  fix: string;
}

export interface DocsDataset {
  architectureLoops: Array<{ name: string; cadence: string; detail: string }>;
  overviewFlow: RuntimeFlowStep[];
  dockerFlow: RuntimeFlowStep[];
  monitorFlow: RuntimeFlowStep[];
  taskFlow: RuntimeFlowStep[];
  backupFlow: RuntimeFlowStep[];
  githubFlow: RuntimeFlowStep[];
  securityFlow: RuntimeFlowStep[];
  taskFields: FieldDocRow[];
  vaultInjectionMap: FieldDocRow[];
  backupFields: FieldDocRow[];
  repoFields: FieldDocRow[];
  monitorFields: FieldDocRow[];
  vaultFields: FieldDocRow[];
  serviceUseCases: UseCaseCard[];
  taskUseCases: UseCaseCard[];
  backupUseCases: UseCaseCard[];
  githubUseCases: UseCaseCard[];
  agentUseCases: UseCaseCard[];
  troubleshooting: TroubleshootingItem[];
}

export function buildDocsDataset(isId: boolean, displayHost: string): DocsDataset {
  const architectureLoops = isId
    ? [
        {
          name: "Host Telemetry SSE",
          cadence: "Tiap 2 detik (on-demand)",
          detail:
            "Membaca CPU total/per-core, RAM, disk root, suhu CPU (/host/sys/class/hwmon & thermal), RX/TX jaringan, dan uptime via psutil (/host/proc:ro) selama tab Ringkasan terbuka.",
        },
        {
          name: "LAN Monitor Runner",
          cadence: "Tick APScheduler tiap 10 detik",
          detail:
            "Mengecek monitor HTTP/TCP yang jatuh tempo sesuai interval_sec masing-masing. Saat status berubah ke DOWN, langsung mendorong alert ke Notifier Vault & Hermes Webhook.",
        },
        {
          name: "System Watchdog",
          cadence: "Tick APScheduler tiap 30 detik",
          detail:
            "Memantau disk >= DISK_ALERT_THRESHOLD_PCT (default 85%, cooldown 30 menit) dan transisi container exited/dead/unhealthy. Alert dikirim lengkap dengan 15 baris log error terakhir + memicu task system_event.",
        },
        {
          name: "Run Reconciler",
          cadence: "Tick APScheduler tiap 3 detik",
          detail:
            "Menyinkronkan file handoff ./data/deploy-logs/run-<id>.{log,meta} setelah host_deploy_gate.sh selesai (termasuk saat ops-panel me-rebuild dirinya sendiri) serta membersihkan run yatim.",
        },
        {
          name: "GitHub Sync Background",
          cadence: "Tiap 7 menit (konfigurabel)",
          detail:
            "Mengambil remote HEAD SHA, menghitung behind_count terhadap SHA lokal, dan menyegarkan status GitHub Actions terakhir lalu menyimpannya di SQLite.",
        },
        {
          name: "Dynamic Cron Scheduler",
          cadence: "Hot-Reload Instan (Asia/Jakarta)",
          detail:
            "Setiap create/edit/toggle/delete task bertipe cron langsung memperbarui job di APScheduler in-memory tanpa perlu restart container.",
        },
      ]
    : [
        {
          name: "Host Telemetry SSE",
          cadence: "Every 2 seconds (on-demand)",
          detail:
            "Reads total/per-core CPU, RAM, root disk, CPU temperature (/host/sys/class/hwmon & thermal), network RX/TX, and uptime via psutil (/host/proc:ro) while Overview is open.",
        },
        {
          name: "LAN Monitor Runner",
          cadence: "APScheduler tick every 10s",
          detail:
            "Probes due HTTP/TCP monitors according to each monitor's interval_sec. On UP->DOWN transition, immediately dispatches alerts to Vault Notifiers & Hermes Webhooks.",
        },
        {
          name: "System Watchdog",
          cadence: "APScheduler tick every 30s",
          detail:
            "Watches root disk >= DISK_ALERT_THRESHOLD_PCT (default 85%, 30m cooldown) and container exited/dead/unhealthy transitions. Sends alerts with last 15 error lines and triggers system_event tasks.",
        },
        {
          name: "Run Reconciler",
          cadence: "APScheduler tick every 3s",
          detail:
            "Reconciles ./data/deploy-logs/run-<id>.{log,meta} handoff files after host_deploy_gate.sh completes (even across ops-panel self-rebuilds) and recovers interrupted runs.",
        },
        {
          name: "GitHub Background Sync",
          cadence: "Every 7 minutes (configurable)",
          detail:
            "Fetches remote HEAD SHA, computes behind_count against local SHA, and refreshes latest GitHub Actions workflow status cached in SQLite.",
        },
        {
          name: "Dynamic Cron Scheduler",
          cadence: "Instant Hot-Reload (TZ-aware)",
          detail:
            "Every create/edit/toggle/delete on a cron task updates APScheduler jobs in-memory immediately with zero container restart.",
        },
      ];

  const overviewFlow: RuntimeFlowStep[] = isId
    ? [
        {
          step: "1",
          title: "Koneksi SSE Metrik & Event Global",
          detail:
            "Saat login berhasil, browser membuka EventSource ke /api/task-runs/events (sinkron live seluruh halaman) dan /api/system/metrics/stream saat tab Ringkasan aktif.",
        },
        {
          step: "2",
          title: "Deteksi Hardware & IP LAN Otomatis",
          detail:
            "Backend membaca /host/proc, /host/sys, dan interface jaringan host (LAN_IP=auto) untuk mendeteksi IP LAN aktif (mengabaikan loopback & bridge Docker) serta model perangkat.",
        },
        {
          step: "3",
          title: "Agregasi Status Insiden",
          detail:
            "GET /api/system/overview menggabungkan container bermasalah, monitor DOWN, repo GitHub tertinggal, antrean approval Tier 3, dan 5 riwayat eksekusi terakhir dalam satu payload.",
        },
        {
          step: "4",
          title: "Auto-Reload Pasca Self-Rebuild",
          detail:
            "Frontend memantau boot_id dan build_id dari /api/health saat reconnect SSE atau fokus tab; bila bundle baru terdeteksi, cache PWA dibersihkan lalu halaman dimuat ulang di rute terakhir.",
        },
      ]
    : [
        {
          step: "1",
          title: "Live Metrics & Global Event SSE",
          detail:
            "After sign-in, the browser maintains an EventSource to /api/task-runs/events (cross-page live sync) plus /api/system/metrics/stream while Overview is open.",
        },
        {
          step: "2",
          title: "Automatic Hardware & LAN IP Detection",
          detail:
            "The backend inspects /host/proc, /host/sys, and host network interfaces (LAN_IP=auto) to resolve the primary LAN IPv4 (ignoring loopback/Docker bridges) and hardware model.",
        },
        {
          step: "3",
          title: "Unified Incident Aggregation",
          detail:
            "GET /api/system/overview aggregates unhealthy containers, down LAN monitors, behind GitHub repos, Tier 3 approvals, and recent runs into one fast overview snapshot.",
        },
        {
          step: "4",
          title: "Seamless Self-Rebuild Auto-Reload",
          detail:
            "On SSE reconnect or tab focus, the frontend compares boot_id and build_id from /api/health; if a new bundle is deployed, stale PWA caches clear and the current URL reloads smoothly.",
        },
      ];

  const dockerFlow: RuntimeFlowStep[] = isId
    ? [
        {
          step: "1",
          title: "Proxy Keamanan Docker (127.0.0.1:2375)",
          detail:
            "ops-panel tidak pernah me-mount /var/run/docker.sock langsung. Semua query container lewat tecnativa/docker-socket-proxy (CONTAINERS=1, INFO=1, EVENTS=1, POST=1; EXEC=0, IMAGES=0, SECRETS=0).",
        },
        {
          step: "2",
          title: "Discovery Label & Override SQLite",
          detail:
            "Label panel.name, panel.group, panel.url, panel.health_url, panel.github_repo, dan panel.ignore diparsing lalu ditimpa (override) dengan pengaturan UI di tabel service_configs.",
        },
        {
          step: "3",
          title: "Auto Port Map Gabungan",
          detail:
            "port_scanner.py menggabungkan port container Docker yang diekspos dengan socket host aktif (psutil.net_connections) lalu mengurutkannya naik beserta link http://<LAN_IP>:<port> atau Domain Kustom.",
        },
        {
          step: "4",
          title: "Live Logs On-Demand & Env Masking",
          detail:
            "Klik kartu container membuka Drawer: tab Live Logs melakukan streaming docker logs -f via SSE tanpa menyimpannya ke SQLite; tab Env menyamarkan semua key mengandung KEY/SECRET/TOKEN/PASS/PWD/CREDENTIAL.",
        },
      ]
    : [
        {
          step: "1",
          title: "Docker Security Proxy (127.0.0.1:2375)",
          detail:
            "ops-panel never mounts /var/run/docker.sock directly. All calls flow through tecnativa/docker-socket-proxy (CONTAINERS=1, INFO=1, EVENTS=1, POST=1; EXEC=0, IMAGES=0, SECRETS=0).",
        },
        {
          step: "2",
          title: "Label Parsing & SQLite Overrides",
          detail:
            "Optional panel.* Docker labels are parsed and merged with per-container UI overrides saved in SQLite (service_configs: custom domain URL, display name, and group).",
        },
        {
          step: "3",
          title: "Merged Auto Port Map",
          detail:
            "port_scanner.py merges published Docker ports with active host listening sockets (psutil.net_connections), sorted ascending with direct http://<LAN_IP>:<port> or Custom Domain links.",
        },
        {
          step: "4",
          title: "On-Demand Live Logs & Env Masking",
          detail:
            "Clicking a card opens the Drawer: Live Logs streams docker logs -f over SSE without storing logs in SQLite; Inspect Env automatically masks KEY/SECRET/TOKEN/PASS/PWD/CREDENTIAL values.",
        },
      ];

  const monitorFlow: RuntimeFlowStep[] = isId
    ? [
        {
          step: "1",
          title: "Penjadwalan Interval",
          detail:
            "Background loop tiap 10 detik memilih monitor aktif yang selisih waktu dari last_checked_at >= interval_sec (atau klik tombol Cek untuk probe instan).",
        },
        {
          step: "2",
          title: "Eksekusi Probe HTTP / TCP",
          detail:
            "Tipe HTTP melakukan request httpx async dan mencocokkan kode respons dengan expected_status. Tipe TCP membuka koneksi socket async ke host:port dalam batas timeout_sec.",
        },
        {
          step: "3",
          title: "Update Latensi & Transisi Status",
          detail:
            "Hasil status (up/down) dan last_latency_ms ditulis ke SQLite. Bila status berpindah ke DOWN, notifier mengirim peringatan ke koneksi Vault terpilih + semua Hermes Webhook.",
        },
      ]
    : [
        {
          step: "1",
          title: "Interval Scheduling",
          detail:
            "Every 10s, the runner picks enabled monitors whose elapsed time since last_checked_at >= interval_sec (or run immediately via the Probe button).",
        },
        {
          step: "2",
          title: "Async HTTP / TCP Probe",
          detail:
            "HTTP monitors verify response status against expected_status via httpx; TCP monitors open an async socket to host:port bounded by timeout_sec.",
        },
        {
          step: "3",
          title: "Latency Tracking & Down Alerts",
          detail:
            "Status (up/down) and last_latency_ms persist to SQLite. On transition to DOWN, alerts dispatch to the chosen Vault notifier and all configured Hermes Webhooks.",
        },
      ];

  const taskFlow: RuntimeFlowStep[] = isId
    ? [
        {
          step: "1",
          title: "Pemicu Masuk (5 Jalur Trigger)",
          detail:
            "Task dipicu dari Manual (Run Now / Test Run), Cron APScheduler (hot-reload zona WIB), Inbound Webhook (POST /api/hooks/task/{id} + header X-Webhook-Token), System Event (disk_high / container_down), atau Hermes Agent (khusus allow_agent=true).",
        },
        {
          step: "2",
          title: "VaultExecutionContext & File Kunci 0600",
          detail:
            "secret_injector.py mendekripsi seluruh Vault Connection yang di-bind, membuat folder sementara privat (chmod 0700), menulis file kunci SSH / rclone.conf berizin 0600, lalu menyuntikkan env var + custom env_vars ke proses.",
        },
        {
          step: "3",
          title: "Eksekusi Aksi & Batas Timeout Wajib",
          detail:
            "Menjalankan salah satu dari 6 aksi (shell, db_backup, ssh, pipeline, http, docker). Setiap subprocess wajib dibatasi timeout_sec (1–3600 detik) dan dihentikan bersih dengan SIGTERM -> SIGKILL bila menggantung.",
        },
        {
          step: "4",
          title: "Redaksi Rahasia Real-Time & Live SSE",
          detail:
            "Setiap baris stdout/stderr melewati redact_secrets() sebelum dikirim ke SSE Live Output maupun disimpan ke task_runs.output_tail (maks. 10 KB), sehingga password/token selalu tersensor sebagai [REDACTED].",
        },
        {
          step: "5",
          title: "Pembersihan Otomatis & Smart Notifier",
          detail:
            "Blok finally menghapus seluruh file kunci & temp dir 0700 secara permanen. Bila status cocok dengan notify_on (fail_only / always), notifikasi dikirim beserta 15 baris log error terakhir.",
        },
      ]
    : [
        {
          step: "1",
          title: "5 Trigger Entry Points",
          detail:
            "Triggered via Manual (Run Now / Test Run), hot-reloaded Cron (APScheduler), Inbound Webhook (POST /api/hooks/task/{id} + X-Webhook-Token), System Event (disk_high / container_down), or Hermes Agent (allow_agent=true only).",
        },
        {
          step: "2",
          title: "VaultExecutionContext & Ephemeral 0600 Files",
          detail:
            "secret_injector.py decrypts bound Vault connections, creates a private 0700 temp directory, writes 0600 SSH key / rclone.conf files, and injects Vault env vars + custom env_vars.",
        },
        {
          step: "3",
          title: "Action Runner & Mandatory Timeout Kill",
          detail:
            "Executes any of the 6 actions (shell, db_backup, ssh, pipeline, http, docker). Subprocesses enforce timeout_sec (1–3600s) and terminate hung process groups via SIGTERM -> SIGKILL.",
        },
        {
          step: "4",
          title: "Real-Time Secret Redaction & Live SSE",
          detail:
            "Every stdout/stderr line passes through redact_secrets() before SSE streaming or SQLite output_tail storage (capped at 10 KB), scrubbing leaked passwords/tokens as [REDACTED].",
        },
        {
          step: "5",
          title: "Ephemeral Cleanup & Smart Notifications",
          detail:
            "The temp directory and 0600 files are always wiped in finally. Depending on notify_on (fail_only / always), alerts dispatch with the last 15 error log lines.",
        },
      ];

  const backupFlow: RuntimeFlowStep[] = isId
    ? [
        {
          step: "1",
          title: "Dump Database (Direct LAN/Luar atau via SSH)",
          detail:
            "PostgreSQL memakai pg_dump (PGPASSWORD di env, bukan argv); MySQL/MariaDB memakai mariadb-dump/mysqldump --single-transaction (MYSQL_PWD di env); SQLite memakai Python sqlite3.backup() atomik WAL-safe (lokal) atau sqlite3 .backup lewat SSH (remote).",
        },
        {
          step: "2",
          title: "Kompresi Streaming & Checksum SHA-256",
          detail:
            "Output dump langsung di-stream ke file staging sementara (.sql.gz / .db.gz bila gzip aktif), lalu dihitung ukuran asli (size_bytes) dan sidik jari SHA-256 untuk memastikan hasil backup tidak kosong/korup.",
        },
        {
          step: "3",
          title: "Distribusi Multi-Destinasi",
          detail:
            "Satu task dapat mengirim salinan yang sama ke banyak tujuan sekaligus: Local/NAS (/backups), Cloud Storage via rclone (GDrive/OneDrive/R2/S3/B2), Remote Server via SFTP/SCP/rsync, dan/atau kirim file ke Telegram/Discord/Webhook (fallback ringkasan jika melebihi batas MB).",
        },
        {
          step: "4",
          title: "Retention Policy Otomatis",
          detail:
            "Setelah upload sukses, engine memeriksa prefix file backup pada tujuan Local, rclone, dan SFTP: menghapus file yang melebihi keep_last (N terbaru) atau lebih tua dari max_days, lalu menandai record lama sebagai pruned.",
        },
        {
          step: "5",
          title: "Katalog Backup Artifacts Viewer",
          detail:
            "Setiap hasil backup dicatat ke tabel backup_artifacts di SQLite dan tampil di halaman Otomasi lengkap dengan filter tujuan, status CLI runtime, tombol Unduh (file lokal aman), serta Hapus.",
        },
      ]
    : [
        {
          step: "1",
          title: "Database Dump (Direct LAN/External or via SSH)",
          detail:
            "PostgreSQL runs pg_dump (PGPASSWORD via env, never CLI argv); MySQL/MariaDB runs mariadb-dump/mysqldump --single-transaction (MYSQL_PWD via env); SQLite uses atomic WAL-safe Python sqlite3.backup() locally or remote sqlite3 .backup over SSH.",
        },
        {
          step: "2",
          title: "Streaming Compression & SHA-256 Verification",
          detail:
            "Dump stdout streams directly into a temp staging file (.sql.gz / .db.gz when gzip is enabled), verified non-empty with exact byte size and SHA-256 checksum.",
        },
        {
          step: "3",
          title: "Multi-Destination Delivery",
          detail:
            "A single task can deliver to 1 or more destinations at once: Local/NAS (/backups), Cloud Storage via rclone (GDrive/OneDrive/R2/S3/B2), Remote SFTP/SCP/rsync, and/or Telegram/Discord/Webhook attachments (auto-fallback to summary if over MB limit).",
        },
        {
          step: "4",
          title: "Automated Retention Pruning",
          detail:
            "Enforces keep_last (latest N files) and/or max_days across Local, rclone remotes, and remote SFTP directories, updating pruned local catalog rows cleanly.",
        },
        {
          step: "5",
          title: "Backup Artifacts Catalog & Viewer",
          detail:
            "Records every snapshot in SQLite backup_artifacts and surfaces it under Automations -> Backup Artifacts with destination filters, CLI tool indicators, safe Download, and Delete.",
        },
      ];

  const githubFlow: RuntimeFlowStep[] = isId
    ? [
        {
          step: "1",
          title: "Webhook Masuk & Verifikasi HMAC-SHA256",
          detail:
            "GitHub mengirim POST ke /api/hooks/github/{repo_id}. Backend memverifikasi header X-Hub-Signature-256 dengan hmac.compare_digest (constant-time) dan menolak signature tidak valid dengan HTTP 401.",
        },
        {
          step: "2",
          title: "Filter Branch & Prioritas Aksi",
          detail:
            "Push ke branch lain dicatat sebagai ignored. Bila cocok dengan branch target, prioritas eksekusi: (1) Deploy Task tertaut -> (2) Local Path (git pull + restart) -> (3) Linked Container (restart saja).",
        },
        {
          step: "3",
          title: "Gerbang Deploy Host & Self-Rebuild Aman",
          detail:
            "Task deploy_project.sh menghubungi 127.0.0.1 lewat SSH forced-command ke host_deploy_gate.sh. Script mengabaikan SIGHUP sehingga ops-panel bisa me-rebuild dirinya sendiri dan menulis log + head_sha ke ./data/deploy-logs/.",
        },
        {
          step: "4",
          title: "Rekonsiliasi Status & Update SHA",
          detail:
            "Saat selesai (atau setelah container ops-panel hidup kembali), task_engine.reconcile_runs membaca file .meta & .log, memperbarui status TaskRun, last_local_sha, behind_count=0, dan mendorong event SSE ke UI.",
        },
      ]
    : [
        {
          step: "1",
          title: "Inbound Webhook & HMAC-SHA256 Verification",
          detail:
            "GitHub POSTs to /api/hooks/github/{repo_id}. The backend validates X-Hub-Signature-256 via constant-time hmac.compare_digest and rejects invalid signatures with HTTP 401.",
        },
        {
          step: "2",
          title: "Branch Match & Action Priority",
          detail:
            "Pushes to non-target branches are logged as ignored. Matching pushes run in priority order: (1) Linked Deploy Task -> (2) Local Path (git pull + restart) -> (3) Linked Container (restart only).",
        },
        {
          step: "3",
          title: "Restricted Host Deploy Gate & Self-Rebuild",
          detail:
            "deploy_project.sh connects over loopback SSH forced-command to host_deploy_gate.sh. It traps SIGHUP so ops-panel can safely rebuild itself while streaming logs and head_sha into ./data/deploy-logs/.",
        },
        {
          step: "4",
          title: "Post-Deploy Reconciliation & SHA Sync",
          detail:
            "On completion (or after ops-panel restarts), task_engine.reconcile_runs reads the .meta/.log handoff files, finalizes TaskRun, updates last_local_sha + behind_count=0, and pushes live SSE updates.",
        },
      ];

  const securityFlow: RuntimeFlowStep[] = isId
    ? [
        {
          step: "1",
          title: "Autentikasi Web UI (Pemilik)",
          detail:
            "Password di-hash Argon2id. Login dilindungi rate limit (maks. 5 kali/menit) dan menerbitkan cookie sesi HttpOnly + SameSite=Lax bertanda tangan SESSION_SECRET.",
        },
        {
          step: "2",
          title: "Enkripsi Vault & Zero Plaintext Leak",
          detail:
            "Seluruh 9 tipe koneksi dienkripsi Fernet (VAULT_MASTER_KEY) sebelum masuk SQLite. Response GET hanya mengembalikan status terkonfigurasi, 4 karakter terakhir, atau nama key (bukan nilai).",
        },
        {
          step: "3",
          title: "Hermes Agent Scoped X-API-Key",
          detail:
            "Kunci 32-byte hex ditampilkan sekali saat dibuat dan disimpan sebagai SHA-256 hash. Setiap endpoint /api/agent/* memeriksa scope granular (read, run_task, docker_control, github_sync, manage_issues).",
        },
        {
          step: "4",
          title: "Gerbang Persetujuan Tier 3 (HTTP 202)",
          detail:
            "Hermes DILARANG mengeksekusi shell bebas. Task dengan requires_approval=true atau stop container mengembalikan 202 Accepted + mengirim alert ke Telegram/Discord. Eksekusi baru berjalan setelah pemilik klik Setujui & Jalankan.",
        },
      ]
    : [
        {
          step: "1",
          title: "Owner Web UI Authentication",
          detail:
            "Passwords use Argon2id hashing. Login enforces rate limiting (5 attempts/min) and issues signed HttpOnly + SameSite=Lax session cookies.",
        },
        {
          step: "2",
          title: "Fernet Vault Encryption & Zero Plaintext Leaks",
          detail:
            "All 9 connection providers are encrypted with Fernet (VAULT_MASTER_KEY) before writing to SQLite. GET responses strictly return masked tails, opaque markers, or key names only.",
        },
        {
          step: "3",
          title: "Hermes Agent Scoped X-API-Key",
          detail:
            "32-byte random hex keys are shown once on creation and stored as SHA-256 hashes. Every /api/agent/* route enforces granular scopes (read, run_task, docker_control, github_sync, manage_issues).",
        },
        {
          step: "4",
          title: "Tier 3 Approval Gate (HTTP 202)",
          detail:
            "Arbitrary shell execution for AI agents is strictly prohibited. Tasks marked requires_approval=true or container stops return 202 Accepted and notify the owner; execution begins only after Approve & Execute.",
        },
      ];

  const taskFields: FieldDocRow[] = isId
    ? [
        {
          field: "Template Siap Pakai",
          required: false,
          example: "PostgreSQL Daily Backup / Multi-Step Pipeline",
          desc: "Saat membuat task baru, klik salah satu preset di bagian atas modal untuk mengisi form otomatis lalu sesuaikan bebas.",
        },
        {
          field: "Aksi: shell",
          required: true,
          example: "sh /app/scripts/deploy_project.sh ops-panel master",
          desc: "Jalankan command/script di container ops-panel dengan timeout wajib (1–3600d), Bound Vault Secrets, dan Custom Env Vars.",
        },
        {
          field: "Aksi: db_backup",
          required: true,
          example: "PostgreSQL / MySQL / MariaDB / SQLite -> Local + rclone + SFTP + Telegram",
          desc: "Builder terstruktur khusus backup database (direct LAN/jaringan luar atau via SSH), kompresi .gz, multi-destinasi, SHA-256, dan retensi otomatis.",
        },
        {
          field: "Aksi: ssh",
          required: true,
          example: "SSH: VPS Jakarta | docker compose ps && df -h /",
          desc: "Menjalankan script langsung di server Linux/VPS remote lewat OpenSSH menggunakan kredensial Vault (key 0600 atau sshpass -e).",
        },
        {
          field: "Aksi: pipeline",
          required: true,
          example: "Step 1: db_backup -> Step 2: shell verify -> Step 3: http/docker",
          desc: "Merangkai hingga 20 langkah berurutan dalam satu task dengan shared Vault bindings, total timeout, dan opsi continue_on_error.",
        },
        {
          field: "Aksi: http",
          required: true,
          example: `POST http://${displayHost}:5678/webhook/sync`,
          desc: "Memanggil API lokal/eksternal. Mendukung injeksi {{vault.token}}, {{vault.<id>.<key>}}, dan {{env.KEY}} di URL, Header, atau Body.",
        },
        {
          field: "Aksi: docker",
          required: true,
          example: "container: immich_server | restart",
          desc: "Menjalankan start, stop, atau restart container Docker melalui docker-socket-proxy.",
        },
        {
          field: "Bound Vault Secrets & Env Vars",
          required: false,
          example: "Binding: Billing DB (prefix SRC_) + Custom Env: TARGET_ENV=prod",
          desc: "Menyuntikkan banyak koneksi Vault sekaligus sebagai env var / file kunci 0600 sementara. Semua rahasia otomatis disensor [REDACTED] di log.",
        },
        {
          field: "Tipe Pemicu (Trigger)",
          required: true,
          example: "manual | cron (0 2 * * *) | webhook | system_event",
          desc: "Manual, Cron hot-reload zona WIB, Inbound Webhook (token tampil sekali via header X-Webhook-Token), atau Event Sistem (disk_high / container_down).",
        },
        {
          field: "Notifikasi & Hermes Guardrail",
          required: false,
          example: "Gagal saja | allow_agent=true | Tier 3 Approval",
          desc: "Pilih saluran alert (Telegram/Discord/Hermes/HTTP). Centang allow_agent agar Hermes boleh memanggil task ini; aktifkan Tier 3 bila butuh izin klik pemilik.",
        },
      ]
    : [
        {
          field: "Quick Starter Templates",
          required: false,
          example: "PostgreSQL Daily Backup / Multi-Step Pipeline",
          desc: "When creating a new task, click any preset at the top of the modal to pre-fill the form and customize freely.",
        },
        {
          field: "Action: shell",
          required: true,
          example: "sh /app/scripts/deploy_project.sh ops-panel master",
          desc: "Runs commands/scripts inside ops-panel with mandatory timeout (1–3600s), Bound Vault Secrets, and Custom Env Vars.",
        },
        {
          field: "Action: db_backup",
          required: true,
          example: "PostgreSQL / MySQL / MariaDB / SQLite -> Local + rclone + SFTP + Telegram",
          desc: "Guided database backup builder (direct LAN/external or via SSH), gzip compression, multi-destination delivery, SHA-256, and auto-retention.",
        },
        {
          field: "Action: ssh",
          required: true,
          example: "SSH: Production VPS | docker compose ps && df -h /",
          desc: "Executes shell scripts on remote Linux/VPS hosts over OpenSSH using encrypted Vault credentials (ephemeral 0600 key or sshpass -e).",
        },
        {
          field: "Action: pipeline",
          required: true,
          example: "Step 1: db_backup -> Step 2: shell verify -> Step 3: http/docker",
          desc: "Chains up to 20 sequential steps inside one task with shared Vault bindings, total timeout budget, and per-step continue_on_error.",
        },
        {
          field: "Action: http",
          required: true,
          example: `POST http://${displayHost}:5678/webhook/sync`,
          desc: "Calls local or external HTTP APIs with {{vault.token}}, {{vault.<id>.<key>}}, and {{env.KEY}} substitution in URL, Headers, and Body.",
        },
        {
          field: "Action: docker",
          required: true,
          example: "container: immich_server | restart",
          desc: "Starts, stops, or restarts any discovered Docker container via docker-socket-proxy.",
        },
        {
          field: "Bound Vault Secrets & Env Vars",
          required: false,
          example: "Binding: Billing DB (prefix SRC_) + Custom Env: TARGET_ENV=prod",
          desc: "Injects multiple Vault connections safely as env vars or ephemeral 0600 key/config files. All secrets are scrubbed as [REDACTED] in live & audit logs.",
        },
        {
          field: "Trigger Type",
          required: true,
          example: "manual | cron (0 2 * * *) | webhook | system_event",
          desc: "Manual, hot-reloaded Cron (TZ-aware), Inbound Webhook (one-time X-Webhook-Token), or System Event (disk_high / container_down).",
        },
        {
          field: "Notifications & Hermes Guardrail",
          required: false,
          example: "Failures only | allow_agent=true | Tier 3 Approval",
          desc: "Dispatch alerts with last 15 error lines. Enable allow_agent to allowlist for Hermes Agent; toggle Tier 3 for owner approval before running.",
        },
      ];

  const vaultInjectionMap: FieldDocRow[] = isId
    ? [
        {
          field: "custom_secret",
          required: false,
          example: "$MYAPP_API_KEY atau $CUSTOM_KEY",
          desc: "Setiap pasangan Key-Value langsung di-export sebagai env var (dengan env_prefix bawaan atau prefix binding jika diisi).",
        },
        {
          field: "database",
          required: false,
          example: "$<PREFIX>HOST, $<PREFIX>PORT, $<PREFIX>DATABASE, $<PREFIX>USER, $<PREFIX>PASSWORD, $<PREFIX>URL",
          desc: "Prefix default berasal dari nama koneksi (mis. Prod PG -> PROD_PG_HOST) atau override prefix kustom seperti SRC_DB_.",
        },
        {
          field: "ssh",
          required: false,
          example: "$<PREFIX>HOST, $<PREFIX>PORT, $<PREFIX>USER, $<PREFIX>KEY_FILE, $<PREFIX>PASSWORD",
          desc: "Private key otomatis ditulis ke file sementara chmod 0600 pada path $<PREFIX>KEY_FILE dan dihapus setelah selesai.",
        },
        {
          field: "rclone_remote",
          required: false,
          example: "$RCLONE_CONFIG, $<PREFIX>RCLONE_CONFIG, $<PREFIX>REMOTE_NAME, $<PREFIX>BASE_PATH",
          desc: "File rclone.conf sementara chmod 0600 langsung aktif di $RCLONE_CONFIG sehingga perintah 'rclone copy ...' di shell langsung bekerja.",
        },
        {
          field: "telegram / discord / github / http",
          required: false,
          example: "$<PREFIX>TOKEN, $<PREFIX>BOT_TOKEN, $<PREFIX>CHAT_ID, $<PREFIX>WEBHOOK_URL",
          desc: "Seluruh field terdekripsi diekspos sebagai env var dan didaftarkan ke redactor log otomatis.",
        },
      ]
    : [
        {
          field: "custom_secret",
          required: false,
          example: "$MYAPP_API_KEY or $CUSTOM_KEY",
          desc: "Each Key-Value pair is exported directly as an env var (prefixed by env_prefix or binding prefix if configured).",
        },
        {
          field: "database",
          required: false,
          example: "$<PREFIX>HOST, $<PREFIX>PORT, $<PREFIX>DATABASE, $<PREFIX>USER, $<PREFIX>PASSWORD, $<PREFIX>URL",
          desc: "Default prefix derives from the connection name (e.g. Prod PG -> PROD_PG_HOST) or your custom binding prefix such as SRC_DB_.",
        },
        {
          field: "ssh",
          required: false,
          example: "$<PREFIX>HOST, $<PREFIX>PORT, $<PREFIX>USER, $<PREFIX>KEY_FILE, $<PREFIX>PASSWORD",
          desc: "Private keys are written to an ephemeral 0600 file exposed at $<PREFIX>KEY_FILE and wiped immediately after execution.",
        },
        {
          field: "rclone_remote",
          required: false,
          example: "$RCLONE_CONFIG, $<PREFIX>RCLONE_CONFIG, $<PREFIX>REMOTE_NAME, $<PREFIX>BASE_PATH",
          desc: "An ephemeral 0600 rclone.conf is exported to $RCLONE_CONFIG so 'rclone copy/sync' inside shell tasks works out of the box.",
        },
        {
          field: "telegram / discord / github / http",
          required: false,
          example: "$<PREFIX>TOKEN, $<PREFIX>BOT_TOKEN, $<PREFIX>CHAT_ID, $<PREFIX>WEBHOOK_URL",
          desc: "All decrypted fields are exposed cleanly as env vars and registered with the real-time secret redactor.",
        },
      ];

  const backupFields: FieldDocRow[] = isId
    ? [
        {
          field: "Sumber Database (Vault)",
          required: true,
          example: "Prod Postgres (postgresql) / Billing MariaDB / App SQLite",
          desc: "Pilih koneksi bertipe database dari Connections Vault. Bisa berada di host lokal, LAN, container lain, maupun VPS/Cloud di jaringan luar.",
        },
        {
          field: "Mode Eksekusi",
          required: true,
          example: "Langsung dari ops-panel | Lewat SSH host",
          desc: "Direct memakai client CLI bawaan ops-panel (pg_dump / mariadb-dump / sqlite3). Mode SSH menjalankan dump di server remote lalu men-stream hasilnya ke ops-panel — ideal jika port DB tidak dibuka ke publik.",
        },
        {
          field: "Prefix Nama File & Kompresi",
          required: false,
          example: "prod-erp + gzip (.gz) -> prod-erp_20261207_020000.sql.gz",
          desc: "Prefix digunakan untuk penamaan file bertimestamp UTC sekaligus pengelompokan file saat Retention Policy membersihkan backup lama.",
        },
        {
          field: "Override DB & Flag Tambahan",
          required: false,
          example: "db: analytics_db | flags: --no-owner --schema=public",
          desc: "Gunakan 1 koneksi database Vault untuk mem-backup beberapa nama DB berbeda tanpa duplikasi kredensial.",
        },
        {
          field: "Tujuan: Local / NAS",
          required: false,
          example: "postgres-prod (-> /backups/postgres-prod) atau /mnt/nas/db",
          desc: "Path relatif disimpan di bawah BACKUP_DIR (/backups -> ./backups di host). File lokal otomatis punya tombol Unduh di Backup Artifacts.",
        },
        {
          field: "Tujuan: Cloud Storage (rclone)",
          required: false,
          example: "Vault: Google Drive + Folder: backups/postgres",
          desc: "Mengunggah ke Google Drive, OneDrive, Cloudflare R2, MinIO, AWS S3, Backblaze B2, atau WebDAV melalui koneksi rclone_remote.",
        },
        {
          field: "Tujuan: Remote SFTP / rsync",
          required: false,
          example: "Vault: Backup VPS + Path: /srv/backups/db + Prefer rsync",
          desc: "Membuat folder tujuan lalu mengirim file ke server Linux lain lewat rsync -az (atau fallback scp) menggunakan koneksi ssh di Vault.",
        },
        {
          field: "Tujuan: Telegram / Discord / Webhook",
          required: false,
          example: "Vault: Personal Telegram + Batas 45 MB",
          desc: "Mengirim arsip backup langsung sebagai lampiran file (Telegram sendDocument <=45 MB, Discord <=8 MB). Jika lebih besar, otomatis kirim ringkasan SHA-256 saja.",
        },
        {
          field: "Kebijakan Retensi (Keep Last / Max Days)",
          required: false,
          example: "Simpan 7 terakhir & Hapus > 30 hari (0 = tanpa batas)",
          desc: "Berjalan otomatis setelah backup sukses pada tujuan Local, rclone, dan SFTP untuk menjaga kapasitas disk/cloud tetap ramping.",
        },
      ]
    : [
        {
          field: "Source Database (Vault)",
          required: true,
          example: "Prod Postgres (postgresql) / Billing MariaDB / App SQLite",
          desc: "Select a database connection from Connections Vault — works for local host, LAN, Docker containers, or external VPS/cloud databases.",
        },
        {
          field: "Execution Mode",
          required: true,
          example: "Direct from ops-panel | Run dump remotely via SSH host",
          desc: "Direct uses ops-panel's bundled clients (pg_dump / mariadb-dump / sqlite3). SSH mode executes the dump on the remote server and streams it back — ideal when DB ports are firewalled.",
        },
        {
          field: "Filename Prefix & Compression",
          required: false,
          example: "prod-erp + gzip (.gz) -> prod-erp_20261207_020000.sql.gz",
          desc: "Prefix names the UTC-timestamped archive and scopes which historical files are pruned by Retention Policy.",
        },
        {
          field: "DB Override & Extra Flags",
          required: false,
          example: "db: analytics_db | flags: --no-owner --schema=public",
          desc: "Reuse one database Vault credential across multiple databases or pass custom dump options safely.",
        },
        {
          field: "Destination: Local / NAS",
          required: false,
          example: "postgres-prod (-> /backups/postgres-prod) or /mnt/nas/db",
          desc: "Relative paths save under BACKUP_DIR (/backups -> ./backups on host). Local files can be downloaded directly from Backup Artifacts.",
        },
        {
          field: "Destination: Cloud Storage (rclone)",
          required: false,
          example: "Vault: Google Drive + Remote Path: backups/postgres",
          desc: "Uploads via rclone_remote to Google Drive, OneDrive, Cloudflare R2, MinIO, AWS S3, Backblaze B2, WebDAV, or 70+ cloud backends.",
        },
        {
          field: "Destination: Remote SFTP / rsync",
          required: false,
          example: "Vault: Backup VPS + Path: /srv/backups/db + Prefer rsync",
          desc: "Creates the remote directory over SSH and transfers via rsync -az (or scp fallback) using an encrypted SSH Vault connection.",
        },
        {
          field: "Destination: Telegram / Discord / Webhook",
          required: false,
          example: "Vault: Ops Telegram + Max 45 MB",
          desc: "Sends the backup archive directly as a file attachment (Telegram sendDocument <=45 MB, Discord <=8 MB), falling back to a summary message if larger.",
        },
        {
          field: "Retention Policy (Keep Last / Max Days)",
          required: false,
          example: "Keep last 7 & Delete > 30 days (0 = unlimited)",
          desc: "Automatically prunes older archives matching the prefix across Local, rclone, and SFTP destinations after each successful run.",
        },
      ];

  const repoFields: FieldDocRow[] = isId
    ? [
        {
          field: "Repositori (owner/repo)",
          required: true,
          example: "username/my-service",
          desc: "Nama penuh repositori di GitHub (format pemilik/nama-repo).",
        },
        {
          field: "Branch",
          required: true,
          example: "main atau master",
          desc: "Branch target untuk webhook push dan perbandingan commit. Push ke branch lain akan diabaikan.",
        },
        {
          field: "Koneksi Vault GitHub",
          required: true,
          example: "GitHub PAT",
          desc: "Token PAT GitHub dari Connections Vault untuk cek commit, GitHub Actions, dan Quick Issues.",
        },
        {
          field: "Local Path",
          required: false,
          example: "/srv/my-service (harus ter-mount di container)",
          desc: "Path folder git YANG BISA DIAKSES DARI DALAM CONTAINER ops-panel. Dipakai untuk membaca commit lokal (badge Behind N commits) atau git pull langsung bila Deploy Task kosong. Kosongkan jika memakai SSH Deploy Task (deploy_project.sh).",
        },
        {
          field: "Container Tertaut",
          required: false,
          example: "ops-panel",
          desc: "Menghubungkan badge status sinkron GitHub ke kartu container di halaman Layanan & Port dan Drawer.",
        },
        {
          field: "Deploy Task",
          required: false,
          example: "Auto rebuild ops-panel",
          desc: "Sangat disarankan! Task yang otomatis dijalankan saat webhook push masuk atau saat klik Pull & Rebuild. Jika kosong dan Local Path kosong, sistem hanya me-restart container tanpa rebuild.",
        },
        {
          field: "Secret HMAC Webhook",
          required: false,
          example: "whsec_rahasia_panjang_acak",
          desc: "Secret yang sama persis dengan kolom Secret di GitHub Repository Settings -> Webhooks (memverifikasi header X-Hub-Signature-256).",
        },
      ]
    : [
        {
          field: "Repository (owner/repo)",
          required: true,
          example: "username/my-service",
          desc: "Full GitHub repository slug in owner/repo format.",
        },
        {
          field: "Branch",
          required: true,
          example: "main or master",
          desc: "Target branch matched on incoming push webhooks and commit sync. Pushes to other branches are ignored.",
        },
        {
          field: "GitHub Vault Connection",
          required: true,
          example: "GitHub PAT",
          desc: "GitHub Personal Access Token stored in Connections Vault for commits, Actions CI, and Quick Issues.",
        },
        {
          field: "Local Path",
          required: false,
          example: "/srv/my-service (must be mounted in container)",
          desc: "Git folder path VISIBLE INSIDE the ops-panel container. Used to read local HEAD (for Behind N commits badge) or run direct git pull when no Deploy Task is attached. Leave blank when deploying via SSH Deploy Task (deploy_project.sh).",
        },
        {
          field: "Linked Container",
          required: false,
          example: "ops-panel",
          desc: "Links GitHub sync badges to the matching Docker container card and Container Drawer.",
        },
        {
          field: "Deploy Task",
          required: false,
          example: "Auto rebuild ops-panel",
          desc: "Strongly recommended! Task executed automatically on verified push webhooks or 1-click Pull & Rebuild. If omitted (and Local Path is empty), Ops Panel falls back to container restart only.",
        },
        {
          field: "Webhook HMAC Secret",
          required: false,
          example: "whsec_long_random_secret",
          desc: "Must match the Secret configured in GitHub Settings -> Webhooks to verify X-Hub-Signature-256.",
        },
      ];

  const monitorFields: FieldDocRow[] = isId
    ? [
        {
          field: "Nama & Grup",
          required: true,
          example: "Ollama API | AI",
          desc: "Nama layanan dan kategori grup untuk mengelompokkan daftar monitor.",
        },
        {
          field: "Tipe Cek",
          required: true,
          example: "HTTP atau TCP",
          desc: "HTTP memeriksa status kode endpoint web; TCP memeriksa apakah port jaringan terbuka (mis. PostgreSQL/Redis/SSH).",
        },
        {
          field: "URL Target / host:port",
          required: true,
          example: `http://${displayHost}:11434/api/tags atau ${displayHost}:5432`,
          desc: "Untuk HTTP gunakan URL lengkap (http/https). Untuk TCP cukup host:port (bisa IP LAN maupun server luar).",
        },
        {
          field: "HTTP Diharapkan",
          required: false,
          example: "200",
          desc: "Hanya untuk tipe HTTP. Monitor dianggap UP jika kode respons cocok.",
        },
        {
          field: "Interval (detik)",
          required: true,
          example: "30",
          desc: "Seberapa sering pengecekan otomatis dijalankan (minimal 5 detik).",
        },
        {
          field: "Notifikasi Lewat",
          required: false,
          example: "Telegram Alerts",
          desc: "Koneksi Vault notifikasi yang dikirimi peringatan otomatis saat status berubah menjadi DOWN.",
        },
      ]
    : [
        {
          field: "Name & Group",
          required: true,
          example: "Ollama API | AI",
          desc: "Display name and logical group category for organizing monitors.",
        },
        {
          field: "Check Type",
          required: true,
          example: "HTTP or TCP",
          desc: "HTTP verifies web endpoint status code; TCP checks raw port reachability (PostgreSQL, Redis, SSH, etc.).",
        },
        {
          field: "Target URL / host:port",
          required: true,
          example: `http://${displayHost}:11434/api/tags or ${displayHost}:5432`,
          desc: "Full URL for HTTP checks, or host:port for TCP checks (LAN or external).",
        },
        {
          field: "Expected HTTP",
          required: false,
          example: "200",
          desc: "HTTP checks only. Monitor is marked UP when response status matches.",
        },
        {
          field: "Interval (sec)",
          required: true,
          example: "30",
          desc: "Background health-check interval in seconds (minimum 5s).",
        },
        {
          field: "Notify Via",
          required: false,
          example: "Telegram Alerts",
          desc: "Optional Vault notifier alerted immediately when the monitor transitions to DOWN.",
        },
      ];

  const vaultFields: FieldDocRow[] = isId
    ? [
        {
          field: "database",
          required: true,
          example: "postgresql / mysql / mariadb / sqlite + host, port, user, pass, opsional SSH",
          desc: "Sumber database untuk task db_backup atau injeksi env ke shell/pipeline. Uji Koneksi memverifikasi port TCP, pg_isready, atau keberadaan file SQLite (lokal/SSH).",
        },
        {
          field: "ssh",
          required: true,
          example: "host, port 22, user, Private Key PEM / Password",
          desc: "Koneksi remote Linux/VPS untuk task ssh, remote DB dump via SSH, atau tujuan backup SFTP/rsync. Uji Koneksi menjalankan handshake SSH nyata.",
        },
        {
          field: "rclone_remote",
          required: true,
          example: "remote_name: gdrive + isi rclone.conf terenkripsi",
          desc: "Menghubungkan 70+ cloud storage (Google Drive, OneDrive, Cloudflare R2, MinIO, S3, B2, WebDAV) untuk tujuan backup atau shell rclone. Uji Koneksi menjalankan rclone lsd.",
        },
        {
          field: "custom_secret",
          required: true,
          example: "Prefix opsional MYAPP_ + Key-Value bebas (API_TOKEN, CF_KEY, dll.)",
          desc: "Brankas serbaguna untuk otomasi apa pun di luar backup. GET hanya menampilkan nama key; nilai disuntikkan ke env var saat task berjalan & disensor di log.",
        },
        {
          field: "github",
          required: true,
          example: "Personal Access Token (ghp_... / github_pat_...)",
          desc: "Dibutuhkan untuk GitHub Repos, sinkron commit, Actions CI, dan Quick Issues.",
        },
        {
          field: "telegram",
          required: true,
          example: "Bot Token (dari @BotFather) + Chat ID (-100...)",
          desc: "Mengirim alert insiden, persetujuan Tier 3, sekaligus dapat menerima file arsip backup kecil (<=45 MB) via sendDocument.",
        },
        {
          field: "discord",
          required: true,
          example: "https://discord.com/api/webhooks/...",
          desc: "Mengirim embed alert berwarna lengkap dengan 15 baris error terakhir atau file backup kecil (<=8 MB).",
        },
        {
          field: "hermes_webhook",
          required: true,
          example: "Webhook URL + Optional Bearer/HMAC Secret",
          desc: "Mendorong alert insiden JSON proaktif (bertanda tangan HMAC V2) langsung ke Hermes Agent.",
        },
        {
          field: "generic_http",
          required: true,
          example: "Endpoint URL + Optional Bearer Token",
          desc: "Koneksi serbaguna untuk disuntikkan ke Dynamic Task bertipe HTTP atau penerima alert/file webhook kustom.",
        },
      ]
    : [
        {
          field: "database",
          required: true,
          example: "postgresql / mysql / mariadb / sqlite + host, port, user, pass, optional SSH",
          desc: "Database source for db_backup tasks or Vault env injection into shell/pipeline tasks. Test Connection probes TCP, pg_isready, or SQLite file presence (local/SSH).",
        },
        {
          field: "ssh",
          required: true,
          example: "host, port 22, user, PEM Private Key / Password",
          desc: "Remote Linux/VPS credentials for ssh tasks, remote SSH DB dumps, or SFTP/rsync backup destinations. Test Connection verifies a live SSH handshake.",
        },
        {
          field: "rclone_remote",
          required: true,
          example: "remote_name: gdrive + encrypted rclone.conf block",
          desc: "Connects 70+ cloud storage providers (Google Drive, OneDrive, Cloudflare R2, MinIO, S3, B2, WebDAV) for backups or shell rclone scripts. Test Connection runs rclone lsd.",
        },
        {
          field: "custom_secret",
          required: true,
          example: "Optional prefix MYAPP_ + arbitrary Key-Value pairs (API_TOKEN, CF_KEY)",
          desc: "General-purpose encrypted env vault for any custom automation. GET exposes key names only; values inject at runtime and auto-redact from logs.",
        },
        {
          field: "github",
          required: true,
          example: "Personal Access Token (ghp_... / github_pat_...)",
          desc: "Used for GitHub Repo sync, GitHub Actions CI listing/re-runs, and Quick Issues.",
        },
        {
          field: "telegram",
          required: true,
          example: "Bot Token (from @BotFather) + Chat ID (-100...)",
          desc: "Delivers incident & Tier 3 alerts and can receive small backup files (<=45 MB) via sendDocument.",
        },
        {
          field: "discord",
          required: true,
          example: "https://discord.com/api/webhooks/...",
          desc: "Sends color-coded Discord embeds with the last 15 error lines or small backup files (<=8 MB).",
        },
        {
          field: "hermes_webhook",
          required: true,
          example: "Webhook URL + Optional Bearer/HMAC Secret",
          desc: "Pushes proactive HMAC-V2 signed JSON incident payloads directly to Hermes Agent.",
        },
        {
          field: "generic_http",
          required: true,
          example: "Endpoint URL + Optional Bearer Token",
          desc: "Reusable HTTP credential entry for HTTP tasks, alert receivers, or multipart backup uploads.",
        },
      ];

  const serviceUseCases: UseCaseCard[] = isId
    ? [
        {
          badge: "Domain & LAN",
          title: "Akses Layanan via Domain Reverse Proxy + Cadangan IP LAN",
          scenario:
            "Kamu membuka Ops Panel lewat domain (mis. ops.domain.com) dan punya Immich/Grafana di balik Cloudflare Tunnel atau Caddy.",
          steps: [
            "Buka Layanan & Port -> klik tombol Ubah (ikon pensil) pada kartu container.",
            "Isi Domain Kustom (mis. photos.domain.com — https:// ditambah otomatis) dan simpan.",
            "Klik judul layanan atau tombol Buka di Port Map langsung membuka website HTTPS, sementara badge :2283 tetap mengarah ke IP LAN host.",
          ],
        },
        {
          badge: "TCP & HTTP",
          title: "Pantau Database Eksternal & Layanan AI Lokal",
          scenario:
            "Ingin tahu langsung lewat Telegram jika PostgreSQL di VPS mati atau API Ollama di server homelab hang.",
          steps: [
            "Klik Tambah Cepat -> Monitor LAN -> pilih tipe TCP, isi target 203.0.113.10:5432, interval 30d, Notifikasi: Telegram.",
            "Tambah monitor kedua bertipe HTTP ke http://<LAN_IP>:11434/api/tags dengan Expected HTTP 200.",
            "Status latensi (ms) tampil real-time dan alert langsung dikirim saat status berubah ke DOWN.",
          ],
        },
      ]
    : [
        {
          badge: "Domain & LAN",
          title: "Open Services via Reverse-Proxy Domain + LAN IP Fallback",
          scenario:
            "You access Ops Panel over a domain (e.g. ops.example.com) and host Immich/Grafana behind Caddy or Cloudflare Tunnel.",
          steps: [
            "Open Services & Ports -> click Edit on the container card.",
            "Enter your Custom Domain (e.g. photos.example.com — https:// is added automatically) and save.",
            "Card titles, Auto Port Map Open buttons, and Ctrl+K launch the HTTPS site while :port badges keep host LAN IP fallback.",
          ],
        },
        {
          badge: "TCP & HTTP",
          title: "Monitor External Databases & Local AI Endpoints",
          scenario:
            "Receive immediate Telegram alerts if an external VPS PostgreSQL port closes or local Ollama stops responding.",
          steps: [
            "Open Quick Add -> LAN Monitor -> pick TCP, target 203.0.113.10:5432, interval 30s, Notify Via Telegram.",
            "Add a second HTTP monitor to http://<LAN_IP>:11434/api/tags with Expected HTTP 200.",
            "Live latency (ms) appears on Services & Ports and downtime alerts trigger immediately on transition.",
          ],
        },
      ];

  const taskUseCases: UseCaseCard[] = isId
    ? [
        {
          badge: "Shell + Vault",
          title: "Sync Folder / Otomasi API Custom Tanpa Hardcode Token",
          scenario:
            "Menjalankan script custom (rclone sync folder foto, purge cache Cloudflare, atau hit API billing) memakai rahasia terenkripsi.",
          steps: [
            "Simpan API token di Connections Vault bertipe custom_secret (mis. CF_API_TOKEN, CF_ZONE_ID).",
            "Buat Dynamic Task tipe shell -> klik Tautkan Koneksi Vault -> pilih custom_secret tadi.",
            "Gunakan $CF_API_TOKEN di perintah shell. Saat berjalan, output log otomatis menyensor token sebagai [REDACTED].",
          ],
        },
        {
          badge: "SSH Remote",
          title: "Maintenance & Pembersihan Disk VPS Eksternal Terjadwal",
          scenario:
            "Punya VPS produksi di cloud luar dan ingin membersihkan Docker image usang + cek disk setiap Minggu jam 04:00.",
          steps: [
            "Tambah koneksi ssh di Connections Vault (host VPS, user, SSH Private Key) lalu klik Uji Koneksi.",
            "Buat task tipe ssh -> pilih koneksi VPS -> isi perintah: docker image prune -af && df -h /.",
            "Atur Trigger Cron: 0 4 * * 0 dan Notifikasi: Selalu Kirim ke Telegram.",
          ],
        },
        {
          badge: "Pipeline",
          title: "Multi-Step Pipeline: Backup -> Verifikasi -> Webhook / Restart",
          scenario:
            "Satu jadwal malam menjalankan rangkaian: backup database, cek ukuran arsip, lalu memanggil webhook atau me-restart worker.",
          steps: [
            "Buat task tipe pipeline (atau klik template Multi-Step Pipeline di atas modal).",
            "Step 1 (db_backup): Dump DB ke lokal + rclone. Step 2 (shell): Verifikasi file atau cleanup cache. Step 3 (http/docker): Ping healthcheck / restart worker.",
            "Urutkan langkah dengan panah Atas/Bawah, atur total timeout (mis. 600d), dan uji langsung lewat Test Run live SSE.",
          ],
        },
        {
          badge: "Event & Webhook",
          title: "Auto-Cleanup Saat Disk Penuh & Pemicu dari n8n/CI",
          scenario:
            "Otomatis menjalankan pembersihan log ketika disk host >= 85%, atau memicu task dari workflow n8n/GitHub Actions.",
          steps: [
            "Untuk pemulihan disk: buat task shell dengan Trigger System Event -> Event: Disk High % -> Threshold: 85.",
            "Untuk webhook eksternal: pilih Trigger Inbound Webhook -> simpan -> salin token satu-kali (whk_...).",
            "Panggil POST /api/hooks/task/{id} dengan header X-Webhook-Token: whk_... dari n8n atau cron eksternal.",
          ],
        },
      ]
    : [
        {
          badge: "Shell + Vault",
          title: "Custom API / Sync Scripts with Zero Hardcoded Secrets",
          scenario:
            "Run custom scripts (rclone folder sync, Cloudflare cache purge, or billing API jobs) backed by encrypted Vault secrets.",
          steps: [
            "Store API keys in Connections Vault using custom_secret (e.g. CF_API_TOKEN, CF_ZONE_ID).",
            "Create a shell Dynamic Task -> Attach Vault Connection -> pick your custom_secret entry.",
            "Reference $CF_API_TOKEN in your script; any accidental stdout echo is scrubbed as [REDACTED].",
          ],
        },
        {
          badge: "SSH Remote",
          title: "Scheduled External VPS Maintenance over SSH",
          scenario:
            "Prune stale Docker images and report root disk usage on an external cloud VPS every Sunday at 04:00.",
          steps: [
            "Add an ssh connection in Connections Vault (VPS host, user, Private Key) and click Test Connection.",
            "Create an ssh task -> pick your VPS -> command: docker image prune -af && df -h /.",
            "Set Cron Trigger to 0 4 * * 0 and Notify On: Always to Telegram.",
          ],
        },
        {
          badge: "Pipeline",
          title: "Multi-Step Pipeline: Backup -> Verify -> Webhook / Restart",
          scenario:
            "Chain a full nightly workflow inside one scheduled task without writing complex monolithic shell scripts.",
          steps: [
            "Create a pipeline task (or click the Multi-Step Pipeline starter template).",
            "Step 1 (db_backup): Snapshot DB to local + rclone. Step 2 (shell): Run verification/cleanup. Step 3 (http/docker): Notify external API or restart a worker.",
            "Reorder steps with Up/Down arrows, set total timeout (e.g. 600s), and validate via live SSE Test Run.",
          ],
        },
        {
          badge: "Event & Webhook",
          title: "Disk-High Auto-Remediation & n8n/CI Triggers",
          scenario:
            "React automatically when root disk reaches 85%, or invoke tasks remotely from n8n/CI.",
          steps: [
            "For auto-remediation: set Trigger Type to System Event -> Disk High % -> Threshold 85.",
            "For external triggers: pick Inbound Webhook -> save -> copy the one-time whk_... token.",
            "POST to /api/hooks/task/{id} with header X-Webhook-Token: whk_... from any external workflow.",
          ],
        },
      ];

  const backupUseCases: UseCaseCard[] = isId
    ? [
        {
          badge: "PostgreSQL + Cloud",
          title: "Backup PostgreSQL Jaringan Luar -> Lokal + Google Drive (Retensi 7 Copy)",
          scenario:
            "Database PostgreSQL produksi berjalan di VPS luar atau LAN, ingin di-backup setiap pukul 02:00 WIB ke server homelab sekaligus Google Drive.",
          steps: [
            "Vault 1 (database): engine PostgreSQL, host IP/domain DB, port 5432, database, user, password -> Uji Koneksi.",
            "Vault 2 (rclone_remote): remote_name gdrive, tempel blok [gdrive] dari 'rclone config show gdrive' -> Uji Koneksi.",
            "Automations -> Task Baru -> klik template PostgreSQL Daily Backup -> pilih Vault 1 & 2, atur Keep Last 7 & Max Days 30, Cron 0 2 * * * -> Test Run.",
          ],
        },
        {
          badge: "MySQL / MariaDB + SFTP",
          title: "Backup MariaDB/MySQL -> Lokal + Server Remote SFTP (rsync)",
          scenario:
            "Database ERP/WordPress memakai MySQL/MariaDB dan salinan off-site harus tersimpan di NAS/VPS kedua lewat SSH.",
          steps: [
            "Vault 1 (database): engine MariaDB/MySQL, host, port 3306, nama DB, user, password.",
            "Vault 2 (ssh): host server tujuan backup, user, SSH Private Key.",
            "Buat task db_backup -> Tujuan #1: Local (mysql-erp), Tujuan #2: Remote SFTP (path /srv/backups/erp, centang Prefer rsync), Retensi: Keep Last 14.",
          ],
        },
        {
          badge: "SQLite + Telegram",
          title: "Snapshot Atomik SQLite (Termasuk panel.db) -> Lokal + File Telegram",
          scenario:
            "Aplikasi ringan memakai SQLite (WAL mode) dan kamu ingin salinan terkompresi .db.gz langsung masuk ke chat Telegram tiap malam.",
          steps: [
            "Vault 1 (database): engine SQLite, Path File /data/panel.db (atau path remote + pilih Koneksi SSH jika di server lain).",
            "Buat task db_backup -> Kompresi gzip -> Tujuan #1: Local (sqlite), Tujuan #2: Telegram File (Max 45 MB).",
            "Snapshot diambil secara atomik lewat sqlite3.backup() tanpa mengunci aplikasi, lalu file .db.gz langsung mendarat di Telegram & Backup Artifacts.",
          ],
        },
        {
          badge: "Private DB via SSH",
          title: "Backup Database Tanpa Port Publik (Mode Eksekusi SSH)",
          scenario:
            "PostgreSQL atau MySQL di VPS hanya bind ke 127.0.0.1 (port 5432/3306 tertutup firewall publik).",
          steps: [
            "Tambah koneksi ssh ke VPS target di Connections Vault.",
            "Tambah koneksi database dengan host 127.0.0.1 dan pilih Lewat Host SSH -> koneksi VPS tadi.",
            "Di task db_backup pilih Mode Eksekusi: Jalankan dump di server target lewat SSH. ops-panel men-stream hasil dump lewat terowongan SSH terenkripsi lalu menyimpannya ke Lokal/rclone/SFTP!",
          ],
        },
      ]
    : [
        {
          badge: "PostgreSQL + Cloud",
          title: "External PostgreSQL -> Local + Google Drive (7-Copy Retention)",
          scenario:
            "Production PostgreSQL runs on an external VPS or LAN host; you want nightly 02:00 backups stored both locally and in Google Drive.",
          steps: [
            "Vault 1 (database): engine PostgreSQL, host/domain, port 5432, DB name, user, password -> Test Connection.",
            "Vault 2 (rclone_remote): remote_name gdrive, paste [gdrive] block from 'rclone config show gdrive' -> Test Connection.",
            "Automations -> New Task -> click PostgreSQL Daily Backup template -> bind Vault 1 & 2, Keep Last 7 & Max Days 30, Cron 0 2 * * * -> Test Run.",
          ],
        },
        {
          badge: "MySQL / MariaDB + SFTP",
          title: "MySQL / MariaDB -> Local + Remote SFTP Server (rsync)",
          scenario:
            "Archive a MySQL/MariaDB database locally and replicate off-site to a secondary Linux server/NAS via SSH.",
          steps: [
            "Vault 1 (database): engine MySQL or MariaDB with host, port 3306, DB name, user, password.",
            "Vault 2 (ssh): destination backup server host, user, and SSH Private Key.",
            "Create a db_backup task -> Destination #1: Local (mysql-app), Destination #2: Remote SFTP (/srv/backups/mysql, Prefer rsync), Keep Last 14.",
          ],
        },
        {
          badge: "SQLite + Telegram",
          title: "Atomic SQLite Snapshot (including panel.db) -> Local + Telegram File",
          scenario:
            "Safely snapshot a live WAL-mode SQLite file and receive the compressed .db.gz archive in Telegram every night.",
          steps: [
            "Vault 1 (database): engine SQLite, file path /data/panel.db (or remote path + SSH host).",
            "Create a db_backup task -> gzip compression -> Destination #1: Local (sqlite), Destination #2: Telegram File (Max 45 MB).",
            "Uses atomic sqlite3.backup() without locking the app and delivers the .db.gz file directly to Telegram & Backup Artifacts.",
          ],
        },
        {
          badge: "Private DB via SSH",
          title: "Backup Firewalled Databases Binding Only to 127.0.0.1",
          scenario:
            "A VPS PostgreSQL/MySQL server does not expose port 5432/3306 publicly.",
          steps: [
            "Add an ssh connection for the target VPS in Connections Vault.",
            "Add a database connection with host 127.0.0.1 and set Connect via SSH Host to that VPS.",
            "In db_backup, choose Execution Mode: Run dump remotely via SSH. Ops Panel streams the dump securely over SSH and uploads to Local/rclone/SFTP.",
          ],
        },
      ];

  const githubUseCases: UseCaseCard[] = isId
    ? [
        {
          badge: "Self-Rebuild",
          title: "Auto-Rebuild Ops Panel & Proyek Docker Compose Saat git push",
          scenario:
            "Setiap push ke branch master/main otomatis menjalankan git pull && docker compose up -d --build di host Linux tanpa login SSH manual.",
          steps: [
            "Buat task shell: sh /app/scripts/deploy_project.sh <nama_folder> <branch> dengan timeout 300–600 detik.",
            "Daftarkan Repo GitHub -> tautkan Deploy Task tersebut, kosongkan Local Path, isi Secret HMAC Webhook.",
            "Salin Webhook URL ke GitHub Settings -> Webhooks (event: push). Saat push masuk, log tampil live di Deploys & Webhooks bahkan ketika ops-panel me-rebuild dirinya sendiri!",
          ],
        },
        {
          badge: "Git-Ops Ringan",
          title: "Pantau Commit Tertinggal, Re-run CI, & Kelola Issue dari Satu Panel",
          scenario:
            "Cek apakah container tertinggal dari remote HEAD, ulangi GitHub Actions gagal, dan catat bug sebagai GitHub Issue tanpa Kanban terpisah.",
          steps: [
            "Badge 'Behind N commits' tampil di Overview, Services & Ports, dan Drawer.",
            "Klik Pull & Rebuild 1-klik kapan saja untuk mengejar commit terbaru.",
            "Gunakan tab GitHub Actions CI untuk Re-run workflow gagal dan panel Quick GitHub Issues untuk membuka/menutup issue.",
          ],
        },
      ]
    : [
        {
          badge: "Self-Rebuild",
          title: "Auto-Rebuild Ops Panel & Docker Compose Projects on git push",
          scenario:
            "Every push to main/master automatically triggers git pull && docker compose up -d --build on the Linux host without manual SSH.",
          steps: [
            "Create a shell task: sh /app/scripts/deploy_project.sh <folder_name> <branch> with timeout 300–600s.",
            "Register the GitHub Repo -> attach that Deploy Task, leave Local Path blank, set Webhook HMAC Secret.",
            "Paste the Webhook URL into GitHub Settings -> Webhooks (push events). Deploys stream live even when ops-panel rebuilds itself.",
          ],
        },
        {
          badge: "Mini Git-Ops",
          title: "Track Behind Commits, Re-run Failed CI & Manage Issues",
          scenario:
            "See stale deployments at a glance, re-run flaky GitHub Actions, and use GitHub Issues as your single source of truth.",
          steps: [
            "'Behind N commits' badges surface on Overview, Services & Ports, and Container Drawer.",
            "Click Pull & Rebuild anytime to update and redeploy.",
            "Switch to GitHub Actions CI to re-run failed runs, and create/close issues directly from Quick GitHub Issues.",
          ],
        },
      ];

  const agentUseCases: UseCaseCard[] = isId
    ? [
        {
          badge: "Auto-Triage",
          title: "Insiden Proaktif -> Hermes Agent Diagnosa -> Jalankan Task Aman",
          scenario:
            "Saat container worker crash, Ops Panel mendorong webhook bertanda tangan ke Hermes Agent agar Hermes membaca log error dan membuka GitHub Issue.",
          steps: [
            "Tambahkan koneksi hermes_webhook di Connections Vault dan terbitkan Scoped API Key dengan scope read, run_task, manage_issues.",
            "Saat insiden terjadi, Ops Panel mengirim POST JSON + 15 baris error terakhir ke Hermes.",
            "Hermes memanggil GET /api/agent/overview & /api/agent/logs/{name}, lalu membuka issue lewat POST /api/agent/github/{repo_id}/issues.",
          ],
        },
        {
          badge: "Tier 3 Safety",
          title: "Izinkan Hermes Memicu Backup / Stop Container dengan Persetujuan Pemilik",
          scenario:
            "Hermes boleh mengusulkan backup darurat atau stop container bermasalah, namun tetap butuh klik persetujuan manusia.",
          steps: [
            "Pada task db_backup/pipeline, centang allow_agent=true DAN requires_approval=true.",
            "Saat Hermes memanggil POST /api/agent/tasks/{id}/run (atau stop container), API mengembalikan HTTP 202 + approval_id.",
            "Notifikasi masuk ke Telegram/Discord -> buka Overview atau Koneksi & Akses -> klik Setujui & Jalankan.",
          ],
        },
      ]
    : [
        {
          badge: "Auto-Triage",
          title: "Proactive Incident Push -> Hermes Diagnosis -> Issue Filing",
          scenario:
            "When a worker container crashes, Ops Panel notifies Hermes Agent so it inspects error logs and opens a GitHub Issue automatically.",
          steps: [
            "Add a hermes_webhook connection in Vault and issue a Scoped API Key with read, run_task, manage_issues.",
            "On container failure, Ops Panel pushes a signed JSON alert with the last 15 log lines to Hermes.",
            "Hermes calls GET /api/agent/overview & /api/agent/logs/{name}, then opens an issue via POST /api/agent/github/{repo_id}/issues.",
          ],
        },
        {
          badge: "Tier 3 Safety",
          title: "Human-in-the-Loop Backups & Destructive Actions",
          scenario:
            "Allow Hermes to request emergency backups or container stops while requiring explicit owner sign-off.",
          steps: [
            "Enable both allow_agent=true AND requires_approval=true on sensitive db_backup/pipeline tasks.",
            "When Hermes calls POST /api/agent/tasks/{id}/run (or container stop), Ops Panel returns HTTP 202 + approval_id.",
            "Owner gets alerted on Telegram/Discord and clicks Approve & Execute in Overview or Connections & Access.",
          ],
        },
      ];

  const troubleshooting: TroubleshootingItem[] = isId
    ? [
        {
          symptom: "Backup DB gagal: 'pg_dump / mariadb-dump / rclone not installed'",
          cause: "Container ops-panel masih memakai image lama sebelum paket CLI backup ditambahkan di Dockerfile.",
          fix: "Jalankan 'docker compose up -d --build' di host agar image baru (dengan postgresql-client, default-mysql-client, sqlite3, rclone, rsync, sshpass) terpasang, atau cek badge CLI Runtime Tersedia di halaman Otomasi.",
        },
        {
          symptom: "Container Docker tidak muncul ('Docker proxy unreachable')",
          cause: "Sidecar ops-docker-proxy mati atau DOCKER_HOST tidak mengarah ke tcp://127.0.0.1:2375.",
          fix: "Cek 'docker compose ps' dan pastikan ops-docker-proxy berjalan serta ops-panel memakai network_mode: host.",
        },
        {
          symptom: "Webhook GitHub hanya me-restart container tanpa rebuild",
          cause: "Kolom Deploy Task pada kartu GitHub Repo masih kosong.",
          fix: "Klik Ubah pada Repo GitHub di halaman Otomasi -> pilih Deploy Task (mis. deploy_project.sh) -> simpan.",
        },
        {
          symptom: "Task backup besar atau Docker build berhenti dengan status TIMEOUT",
          cause: "Default timeout 60 detik terlalu singkat untuk dump DB besar atau multi-stage Docker build.",
          fix: "Ubah task dan naikkan Batas Waktu Wajib (timeout_sec) menjadi 300–1800 detik (maks. 3600 detik).",
        },
        {
          symptom: "rclone_remote gagal saat Uji Koneksi ('does not contain section header')",
          cause: "Nama Remote di form tidak sama dengan nama blok [section] di dalam rclone.conf.",
          fix: "Pastikan jika isi rclone.conf dimulai dengan [gdrive], kolom Nama Remote diisi tepat 'gdrive' tanpa titik dua.",
        },
        {
          symptom: "Sesi login terlepas saat membuka panel lewat HTTP LAN biasa",
          cause: "COOKIE_SECURE=true di .env hanya mengizinkan cookie terkirim lewat HTTPS.",
          fix: "Set COOKIE_SECURE=false di .env untuk akses HTTP LAN, dan gunakan true hanya jika panel diakses eksklusif via HTTPS.",
        },
      ]
    : [
        {
          symptom: "DB backup fails: 'pg_dump / mariadb-dump / rclone not installed'",
          cause: "The running ops-panel container was built from an older Dockerfile before backup CLI packages were added.",
          fix: "Run 'docker compose up -d --build' on the host to install postgresql-client, default-mysql-client, sqlite3, rclone, rsync, and sshpass, then verify the Runtime CLI Tools strip in Automations.",
        },
        {
          symptom: "Docker containers missing ('Docker proxy unreachable')",
          cause: "The ops-docker-proxy sidecar is stopped or DOCKER_HOST does not point to tcp://127.0.0.1:2375.",
          fix: "Verify 'docker compose ps' shows ops-docker-proxy healthy and ops-panel uses network_mode: host.",
        },
        {
          symptom: "GitHub webhook only restarts container instead of rebuilding",
          cause: "No Deploy Task is attached to the GitHub repository mapping.",
          fix: "Edit the GitHub Repo in Automations, pick your shell Deploy Task (deploy_project.sh), and save.",
        },
        {
          symptom: "Large DB backup or Docker build exits with TIMEOUT",
          cause: "Default 60s timeout is too short for large database dumps or multi-stage builds.",
          fix: "Edit the task and raise Mandatory Timeout (timeout_sec) to 300–1800 seconds (up to 3600s).",
        },
        {
          symptom: "rclone_remote Test Connection fails ('does not contain section header')",
          cause: "Remote Name does not match the [section] header inside the pasted rclone.conf.",
          fix: "If rclone.conf begins with [gdrive], set Remote Name to 'gdrive' (without trailing colon).",
        },
        {
          symptom: "Login session does not persist over plain HTTP LAN",
          cause: "COOKIE_SECURE=true in .env restricts session cookies to HTTPS only.",
          fix: "Set COOKIE_SECURE=false for HTTP LAN access; enable true only behind strict HTTPS reverse proxies.",
        },
      ];

  return {
    architectureLoops,
    overviewFlow,
    dockerFlow,
    monitorFlow,
    taskFlow,
    backupFlow,
    githubFlow,
    securityFlow,
    taskFields,
    vaultInjectionMap,
    backupFields,
    repoFields,
    monitorFields,
    vaultFields,
    serviceUseCases,
    taskUseCases,
    backupUseCases,
    githubUseCases,
    agentUseCases,
    troubleshooting,
  };
}
