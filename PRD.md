# Product Requirements Document (PRD): Personal Server Command Center & Agentic Ops Panel

**Version:** 1.0  
**Status:** Ready for Implementation  
**Target Environment:** Docker on Linux Server (LAN IP `192.168.1.6`, Timezone `Asia/Jakarta` / UTC+7)  
**Target User:** Single Developer (Personal Homelab & Ops) + Autonomous AI Agent (Hermes Agent)

---

## 1. Product Overview & Core Principles

### 1.1 Vision
Membangun satu **Web Dashboard (PWA)** self-hosted yang ringan, *fully customized*, dan *zero-hardcode* untuk memantau kesehatan server Linux dan container Docker, memetakan port LAN (`192.168.1.6`), menjalankan otomasi task & GitHub deployment langsung dari UI, serta menyediakan API aman yang hemat token agar mudah dikontrol oleh **Hermes Agent**.

### 1.2 Engineering Principles
- **Modular Monolith (Anti Over-Engineering):** Backend dan Frontend di-build menjadi **1 container aplikasi** (+ 1 container `docker-socket-proxy`). Tanpa PostgreSQL, tanpa Redis/Celery, tanpa Prometheus/Grafana/Loki.
- **Zero-Hardcode Operations:** Penambahan monitor LAN, cron job, script runner, webhook, maupun integrasi layanan eksternal dilakukan 100% melalui UI dan disimpan di SQLite.
- **Agent-Safe by Design:** AI Agent tidak boleh memiliki akses eksekusi shell bebas. Semua aksi AI harus melewati *Scoped API Key* dan daftar task/aksi yang sudah di-*allowlist* oleh pemilik.
- **Universal Connectivity:** Menggunakan pola **Connections Vault + `Trigger -> Action -> Notifier`** agar panel mudah terhubung ke layanan mana pun (Telegram, Discord, GitHub, Hermes Agent, API lokal, atau cloud).

### 1.3 Explicit Non-Goals (Out of Scope)
- **No Kanban Board:** Manajemen tugas menggunakan fitur Quick GitHub Issues sebagai *single source of truth*.
- **No Log Persistence in DB:** Log Docker di-stream secara *on-demand* via SSE, tidak disimpan ke SQLite agar ukuran disk tetap ramping.
- **No Complex Multi-Tenant / RBAC:** Dirancang untuk 1 akun pemilik utama + beberapa Scoped API Keys untuk mesin/agent.
- **No Interactive Web SSH Terminal** pada rilis awal (fokus pada Script Runner terukur dan Live Log Viewer).

---

## 2. System Architecture & Tech Stack

### 2.1 Container Architecture (Docker Linux)
1. **`ops-panel` (App Container):** Menjalankan FastAPI (Python 3.12) yang melayani `/api/*`, `/api/agent/*`, `/api/hooks/*`, sekaligus men-serve static build React PWA (`dist/`). Menggunakan `network_mode: host` agar dapat langsung menjangkau seluruh port LAN `192.168.1.6` dan membaca metrik asli host Linux lewat mount `/proc` dan `/sys` (read-only).
2. **`docker-socket-proxy` (Security Proxy):** Menggunakan `tecnativa/docker-socket-proxy` pada loopback `127.0.0.1:2375` sebagai filter keamanan di depan `/var/run/docker.sock`.

### 2.2 Tech Stack

| Layer | Technology | Role |
|---|---|---|
| **Backend Runtime** | Python 3.12, FastAPI, Uvicorn (`uv`) | Async REST API, SSE streaming, auto OpenAPI schema |
| **Database** | SQLite (WAL mode) + SQLModel + `aiosqlite` | Single-file persistence tanpa container DB terpisah |
| **Scheduler & Runner** | APScheduler + `asyncio.subprocess` | Cron dinamis hot-reload, eksekusi shell/HTTP/Docker dengan timeout |
| **System & Docker** | `psutil`, `docker` SDK, `httpx` | Metrik host Linux, Docker Labels auto-discovery, live logs, health checks |
| **Real-Time Stream** | `sse-starlette` (Server-Sent Events) | Live metrik host, streaming `docker logs -f`, live output task |
| **Security & Crypto** | `argon2-cffi`, `cryptography` (Fernet), `hmac` | Hashing password, enkripsi Vault, verifikasi GitHub Webhook |
| **Frontend & PWA** | React 18+, Vite, TypeScript, `vite-plugin-pwa` | SPA responsif yang installable di desktop & mobile |
| **Styling & UX** | Tailwind CSS (CSS Variables), Lucide React, `cmdk` | Design System portable, ikon konsisten, Command Palette (`Ctrl + K`) |

---

## 3. Database Schema (SQLite WAL)

Aktifkan `PRAGMA journal_mode=WAL;` dan `PRAGMA foreign_keys=ON;` pada saat inisialisasi database. Seluruh timestamp disimpan dalam ISO-8601 UTC dan ditampilkan dalam `Asia/Jakarta` (UTC+7) di frontend.

### 3.1 Tables Specification

1. **`users`**
   - `id` (INT PK)
   - `username` (TEXT UNIQUE NOT NULL)
   - `password_hash` (TEXT NOT NULL — Argon2id)
   - `created_at` (DATETIME)
   - `last_login_at` (DATETIME NULL)

2. **`api_keys`** *(Scoped Auth untuk Hermes Agent & mesin eksternal)*
   - `id` (INT PK)
   - `name` (TEXT NOT NULL, mis. `"Hermes Agent"`)
   - `key_prefix` (TEXT NOT NULL — 8 karakter pertama untuk display UI)
   - `key_hash` (TEXT UNIQUE NOT NULL — SHA-256)
   - `scopes` (JSON ARRAY — kombinasi dari `read`, `run_task`, `docker_control`, `github_sync`, `manage_issues`)
   - `is_active` (BOOL DEFAULT true)
   - `last_used_at` (DATETIME NULL)
   - `created_at` (DATETIME)

3. **`connections`** *(Connections Vault Terenkripsi)*
   - `id` (INT PK)
   - `name` (TEXT NOT NULL)
   - `provider` (ENUM: `github`, `telegram`, `discord`, `hermes_webhook`, `generic_http`, `database`, `ssh`, `rclone_remote`, `custom_secret`)
   - `config_encrypted` (TEXT NOT NULL — JSON terenkripsi Fernet)
   - `created_at` (DATETIME)
   - `updated_at` (DATETIME)

4. **`monitors`** *(Manual LAN / HTTP / TCP Health Checks)*
   - `id` (INT PK)
   - `name` (TEXT NOT NULL)
   - `group_name` (TEXT DEFAULT `"General"`)
   - `check_type` (ENUM: `http`, `tcp`)
   - `target_url` (TEXT NOT NULL, mis. `http://192.168.1.6:8080/health` atau `192.168.1.6:5432`)
   - `expected_status` (INT DEFAULT 200)
   - `interval_sec` (INT DEFAULT 30)
   - `timeout_sec` (INT DEFAULT 5)
   - `notify_connection_id` (INT FK NULL -> `connections.id`)
   - `last_status` (ENUM: `up`, `down`, `unknown`)
   - `last_latency_ms` (INT NULL)
   - `last_checked_at` (DATETIME NULL)
   - `enabled` (BOOL DEFAULT true)

5. **`github_repos`** *(Mapping Repo ke Project/Container Lokal)*
   - `id` (INT PK)
   - `full_name` (TEXT UNIQUE NOT NULL, mis. `username/repo`)
   - `local_path` (TEXT NULL — path proyek di server untuk `git pull`)
   - `linked_container` (TEXT NULL)
   - `branch` (TEXT DEFAULT `"main"`)
   - `connection_id` (INT FK NOT NULL -> `connections.id`)
   - `webhook_secret_encrypted` (TEXT NULL)
   - `deploy_task_id` (INT FK NULL -> `tasks.id`)
   - `last_local_sha` (TEXT NULL)
   - `last_remote_sha` (TEXT NULL)
   - `behind_count` (INT DEFAULT 0)
   - `last_action_status` (TEXT NULL)
   - `last_synced_at` (DATETIME NULL)

6. **`tasks`** *(Dynamic Task Engine)*
   - `id` (INT PK)
   - `name` (TEXT NOT NULL)
   - `description` (TEXT DEFAULT `""`)
   - `action_type` (ENUM: `shell`, `http`, `docker`, `ssh`, `db_backup`, `pipeline`)
   - `action_config` (JSON NOT NULL — `{command, cwd, timeout_sec, vault_bindings, env_vars}` | `{method, url, headers, body, connection_id}` | `{container_name, operation}` | `{ssh_connection_id, command, cwd, timeout_sec}` | `{source_connection_id, execution_mode, destinations, compression, retention_keep_last, retention_max_days}` | `{steps, vault_bindings, env_vars, timeout_sec}`)
   - `trigger_type` (ENUM: `manual`, `cron`, `webhook`, `system_event`)
   - `trigger_config` (JSON DEFAULT `{}` — `{cron_expr}` | `{webhook_token_hash}` | `{event_type, threshold}`)
   - `notifier_connection_ids` (JSON ARRAY OF INT DEFAULT `[]`)
   - `notify_on` (ENUM: `always`, `fail_only`, `never` DEFAULT `fail_only`)
   - `allow_agent` (BOOL DEFAULT false)
   - `requires_approval` (BOOL DEFAULT false)
   - `enabled` (BOOL DEFAULT true)
   - `created_at` (DATETIME)
   - `updated_at` (DATETIME)

7. **`task_runs`** *(Execution History & Audit Log)*
   - `id` (INT PK)
   - `task_id` (INT FK NULL -> `tasks.id`)
   - `action_label` (TEXT NOT NULL)
   - `triggered_by` (ENUM: `user`, `cron`, `webhook`, `hermes_agent`, `system_event`)
   - `status` (ENUM: `running`, `success`, `failed`, `timeout`, `cancelled`)
   - `exit_code` (INT NULL)
   - `output_tail` (TEXT DEFAULT `""` — batasi maks. 10 KB terakhir)
   - `started_at` (DATETIME)
   - `finished_at` (DATETIME NULL)
   - `duration_ms` (INT NULL)

8. **`approval_requests`** *(Tier 3 Safety Gate untuk AI Agent)*
   - `id` (INT PK)
   - `requested_by` (TEXT NOT NULL)
   - `action_type` (TEXT NOT NULL)
   - `payload` (JSON NOT NULL)
   - `reason` (TEXT DEFAULT `""`)
   - `status` (ENUM: `pending`, `approved`, `rejected`, `expired` DEFAULT `pending`)
   - `created_at` (DATETIME)
   - `resolved_at` (DATETIME NULL)

9. **`backup_artifacts`** *(Katalog File & Status Backup Database)*
   - `id` (INT PK)
   - `task_id` (INT FK NULL -> `tasks.id`)
   - `task_run_id` (INT FK NULL -> `task_runs.id`)
   - `task_name`, `db_engine`, `database_name`, `filename`
   - `destination_type` (`local`, `rclone`, `sftp`, `notifier_file`), `destination_label`, `storage_path`
   - `size_bytes`, `sha256`, `status` (`available`, `pruned`, `deleted`), `created_at`

---

## 4. Functional Modules Specification

### Module A: Host & Docker Monitoring + Auto Port Map
1. **Host Telemetry (`psutil`):**
   - Wajib set `psutil.PROCFS_PATH = os.getenv("HOST_PROC", "/proc")` agar membaca hardware asli host Linux.
   - Streaming SSE tiap 2 detik saat UI aktif: CPU usage % (total & per-core), RAM used/total %, Disk usage %, Load Average (1m/5m/15m), Suhu CPU (`/host/sys/class/thermal` jika tersedia), Network RX/TX rate, dan Uptime.
2. **Docker Auto-Discovery:**
   - Membaca seluruh container dari `docker-socket-proxy`.
   - Mendukung **Docker Labels** opsional:
     - `panel.ignore=true` (sembunyikan dari daftar utama)
     - `panel.name=<Display Name>`
     - `panel.group=<Category>`
     - `panel.health_url=http://192.168.1.6:<port>/health`
     - `panel.github_repo=<owner/repo>`
3. **Auto Port Map (`192.168.1.6`):**
   - Menggabungkan port yang ter-expose dari container Docker + port listening di host Linux (`psutil.net_connections(kind='inet')`).
   - Menampilkan daftar port terurut beserta link langsung ke `http://192.168.1.6:<port>`.
4. **Live Log Viewer & Container Quick Actions:**
   - SSE live stream (`tail=200`, `follow=True`).
   - Filter cepat (`ALL`, `ERROR`, `WARN`), search keyword, Pause/Resume stream, Copy Error.
   - Aksi container: `Start`, `Stop`, `Restart`, dan `Inspect Env` (masking otomatis semua key mengandung `KEY`, `SECRET`, `TOKEN`, `PASS`, `PWD`, `CREDENTIAL`).

### Module B: Dynamic Task Engine (Zero Hardcode via UI)
1. **Hot-Reload CRUD:** Setiap perubahan task tipe `cron` dari UI langsung meng-update job di `APScheduler` in-memory tanpa restart container.
2. **6 Tipe Action + Universal Vault Injection & Log Redaction:**
   - `shell`: Jalankan command/script via `asyncio.subprocess` dengan `timeout_sec` wajib (default 60s), injeksi multi-connection dari *Connections Vault* sebagai env var / file kunci sementara `0600`, custom `env_vars`, serta redaksi rahasia real-time di SSE & Audit Log. Kill proses (`SIGTERM` -> `SIGKILL`) bila melewati batas waktu.
   - `http`: Generic HTTP client (`GET/POST/PUT/DELETE`) dengan header/body custom dan injeksi rahasia dari *Connections Vault*.
   - `docker`: Pilih container dari dropdown auto-discovery dan jalankan `restart`/`start`/`stop`.
   - `ssh`: Jalankan command/script jarak jauh di server Linux/VPS eksternal via OpenSSH dengan kredensial terenkripsi di Vault, timeout wajib, dan redaksi log.
   - `db_backup`: Guided Database Backup untuk **PostgreSQL** (`pg_dump`), **MySQL/MariaDB** (`mysqldump`/`mariadb-dump`), dan **SQLite** (lokal atomik atau remote via SSH) ke multi-destinasi (**Local/NAS `/backups`**, **Cloud via `rclone`**, **Remote SFTP/rsync**, dan **Telegram/Discord/Webhook file**) lengkap dengan **Retention Policy** (`keep_last` / `max_days`), checksum SHA-256, dan **Backup Artifacts Viewer** (download/hapus dari UI).
   - `pipeline`: Rangkai multi-step otomasi berurutan dalam satu task (`db_backup` -> `shell`/`ssh`/`http`/`docker`) dengan shared Vault bindings, total timeout, dan opsi `continue_on_error`.
3. **Templates & Test Run Live Stream:** Form `+ New Task` menyediakan **Starter Templates** siap kustomisasi dan tombol **Test Run** yang men-stream stdout/stderr secara real-time via SSE.
4. **Smart Alerting:** Jika container mati/unhealthy, monitor LAN down, disk melewati threshold (mis. 85%), atau cron gagal, kirim notifikasi ke Notifier terpilih **disertai 10–15 baris log error terakhir**.

### Module C: GitHub Automation (Mini Git-Ops)
1. **Webhook Auto-Deploy (`POST /api/hooks/github/{repo_id}`):**
   - Verifikasi wajib header `X-Hub-Signature-256` dengan `hmac.compare_digest`.
   - Jika event `push` cocok dengan branch target, jalankan `deploy_task_id` dan catat di `task_runs` (`triggered_by="webhook"`).
2. **Sync Status & 1-Click Rebuild:**
   - Background job tiap 5–10 menit (cached di SQLite) membandingkan local commit SHA vs remote HEAD SHA.
   - Jika tertinggal, kartu container menampilkan badge **`Behind N commits`** + tombol **`Pull & Rebuild`**.
3. **GitHub Actions Control:** Tampilkan status workflow terakhir (Success/Failed/In Progress) + tombol **Re-run Workflow** atau **Trigger Dispatch**.
4. **Quick GitHub Issues:** Widget ringkas untuk melihat Open Issues, membuat issue baru, dan menutup issue langsung dari panel.

### Module D: Connections Vault
- Kredensial dienkripsi menggunakan `Fernet` (`VAULT_MASTER_KEY` dari env var) sebelum ditulis ke SQLite.
- Rahasia tidak pernah dikembalikan secara utuh ke frontend setelah disimpan (hanya status *configured* dan 4 karakter terakhir).
- Menyediakan tombol **Test Connection** di UI.

### Module E: Hermes Agent Integration (`/api/agent/*`)
1. **Tiered Permission Model:**
   - **Tier 1 (`read`):** Baca ringkasan server, log error, port map, daftar container, status monitor, dan status GitHub.
   - **Tier 2 (`run_task`, `docker_control`, `github_sync`, `manage_issues`):** Jalankan task dengan flag `allow_agent=true`, restart container, sync repo, atau buat GitHub Issue. **DILARANG menyediakan endpoint eksekusi shell bebas.**
   - **Tier 3 (Approval Gate):** Task dengan `requires_approval=true` atau aksi destruktif mengembalikan `202 Accepted` + `approval_id`, lalu mengirim notifikasi ke pemilik untuk klik **Approve/Reject** di UI.
2. **Token-Efficient Overview (`GET /api/agent/overview`):** JSON padat yang hanya menampilkan angka ringkas host, daftar container bermasalah, monitor down, 3 task gagal terakhir, dan jumlah pending approvals.
3. **Dedicated OpenAPI Schema:** Sediakan `/api/agent/openapi.json` khusus untuk endpoint `/api/agent/*` dengan deskripsi tool yang jelas agar mudah di-import ke Hermes Agent.
4. **Proactive Push to Hermes:** Alert insiden dikirim sebagai HTTP POST JSON ke `hermes_webhook` lengkap dengan 15 baris error terakhir.

---

## 5. Security & Authentication Specification

| Channel | Mechanism | Security Requirements |
|---|---|---|
| **Web UI** | Session Cookie (`HttpOnly`, `SameSite=Lax`) | Argon2id password hash. First-run bootstrap via `ADMIN_USERNAME` & `ADMIN_PASSWORD`. Login rate limit (maks. 5 kali/menit). |
| **Hermes Agent** | Header `X-API-Key` | 32-byte random hex generated via UI, tampil **sekali saja**, disimpan sebagai SHA-256 hash. Granular `scopes` + Revoke instan. |
| **GitHub Webhooks** | `X-Hub-Signature-256` | Constant-time HMAC-SHA256 verification. Tolak request invalid dengan `401`. |
| **Task Webhooks** | Header `X-Webhook-Token` | Token unik ter-hash per task. |
| **Docker Bridge** | `docker-socket-proxy` | Bind ke `127.0.0.1:2375`. Hanya buka `CONTAINERS=1`, `INFO=1`, `EVENTS=1`, `POST=1`. Tutup `EXEC=0`, `SWARM=0`, `SECRETS=0`, `SYSTEM=0`, `AUTH=0`. |

---

## 6. Core API Contract Summary

### 6.1 Web UI Endpoints (Cookie Auth)
- `POST /api/auth/login` | `POST /api/auth/logout` | `GET /api/auth/me`
- `GET /api/system/metrics/stream` *(SSE)*
- `GET /api/system/ports`
- `GET /api/containers` | `GET /api/containers/{name}/inspect`
- `GET /api/containers/{name}/logs/stream?tail=200&level=all` *(SSE)*
- `POST /api/containers/{name}/{action}` *(`start`, `stop`, `restart`)*
- `GET/POST/PUT/DELETE /api/monitors`
- `GET/POST/PUT/DELETE /api/tasks` | `GET /api/tasks/templates`
- `POST /api/tasks/{id}/run` | `GET /api/task-runs/{run_id}/stream` *(SSE)* | `GET /api/task-runs`
- `GET /api/backups` | `GET /api/backups/tools` | `GET /api/backups/{id}/download` | `DELETE /api/backups/{id}`
- `GET/POST/DELETE /api/github/repos` | `POST /api/github/repos/{id}/sync`
- `GET/POST/PATCH /api/github/repos/{id}/issues` | `POST /api/github/repos/{id}/actions/rerun`
- `GET/POST/PUT/DELETE /api/connections` | `POST /api/connections/{id}/test`
- `GET/POST/DELETE /api/api-keys`
- `GET /api/approvals` | `POST /api/approvals/{id}/{approve|reject}`

### 6.2 Webhook Endpoints (HMAC / Token Auth)
- `POST /api/hooks/github/{repo_id}`
- `POST /api/hooks/task/{task_id}`

### 6.3 Hermes Agent Endpoints (`X-API-Key` Auth)
- `GET /api/agent/openapi.json`
- `GET /api/agent/overview`
- `GET /api/agent/containers`
- `GET /api/agent/logs/{container_name}?tail=50&errors_only=true`
- `GET /api/agent/ports`
- `GET /api/agent/tasks` *(hanya task dengan `allow_agent=true`)*
- `POST /api/agent/tasks/{id}/run`
- `POST /api/agent/containers/{name}/restart`
- `POST /api/agent/github/{repo_id}/issues`

**Example `GET /api/agent/overview` Payload:**
~~~json
{
  "timestamp": "2026-12-01T21:20:00+07:00",
  "host": {
    "cpu_pct": 18.4,
    "ram_pct": 54.2,
    "disk_pct": 61.0,
    "temp_c": 46.5,
    "uptime_hours": 312.5
  },
  "containers": {
    "total": 14,
    "running": 13,
    "issues": [
      { "name": "rag-worker", "status": "exited", "exit_code": 137, "group": "AI" }
    ]
  },
  "monitors_down": [],
  "recent_failed_tasks": [
    { "id": 3, "name": "Backup DB Harian", "failed_at": "2026-12-01T03:00:14+07:00", "exit_code": 1 }
  ],
  "pending_approvals": 0
}
~~~

---

## 7. UI/UX & Design System Specification ("Warm Voxel Beige-Green")

Menggabungkan **estetika Voxel Gamified Isometric** (blok 3D taktil, kartu mengambang dengan bayangan bawah tegas, warna ceria & terstruktur, nuansa pulau data) dengan **palet Warm Beige + Hijau Terang/Segar** agar cerah, berwarna, namun tetap adem untuk pemantauan harian.

### 7.1 Portable Design Tokens (`frontend/src/styles/tokens.css`)
~~~css
:root {
  /* Warm Beige & Bright Cream Surfaces */
  --bg-canvas: #F4EFE6;          /* Warm Soft Beige — background utama */
  --bg-surface: #FFFDF9;         /* Bright Alabaster Cream — permukaan kartu melayang */
  --bg-surface-muted: #EBE3D5;   /* Sand Block — nested container / pill / table header */
  --border-voxel: #D8CEBC;       /* Crisp warm border 1.5px */
  --shadow-voxel: #C9BDAA;       /* Bottom tactile 3D lip untuk efek blok voxel */

  /* Typography Ink (No pure #000000) */
  --text-primary: #4A3728;       /* Deep Cocoa / Voxel Wood */
  --text-secondary: #7A6756;     /* Muted Earth */

  /* Bright Cheerful Green Brand System (Saturation <= 80%) */
  --green-primary: #43B869;      /* Fresh Voxel Grass — CTA utama & status UP/Healthy */
  --green-mint: #69E0A3;         /* Bright Mint Highlight — active indicator, progress fill */
  --green-deep: #2B8A4E;         /* Bottom 3D bevel / hover darken */
  --green-tint: #E4F7EC;         /* Soft Mint Wash — background badge sehat */

  /* Playful Secondary Voxel Accents */
  --cube-blue: #4D8BF5;          /* Docker / Network / Port links */
  --cube-blue-tint: #E8F1FE;
  --sunny-amber: #F5A623;        /* Warning / Behind commits / Pending approval */
  --sunny-amber-tint: #FEF4E2;
  --lava-coral: #F26A4B;         /* Error / Down / Destructive CTA */
  --lava-coral-tint: #FDECE8;

  /* Shapes & Spacing */
  --radius-card: 10px;
  --radius-control: 8px;
  --radius-badge: 6px;
}
~~~

### 7.2 Typography
- **Display / Headings / Body / UI:** `Nunito` (Weight `700` untuk heading dengan tight tracking; `600` untuk tombol/label; `400` untuk body `16px/1.6`, maksimal `72ch`).
- **Metrics / Logs / IP / Ports / Cron / Commit SHA:** `JetBrains Mono` wajib dengan `font-variant-numeric: tabular-nums;` agar angka real-time tidak bergeser.

### 7.3 Voxel Components & Motion Rules
- **Floating Voxel Cards:** `background: var(--bg-surface)`, `border: 1.5px solid var(--border-voxel)`, `border-radius: 10px`, `box-shadow: 0 4px 0 var(--shadow-voxel), 0 8px 20px rgba(74, 55, 40, 0.06)`.
- **Tactile Voxel Buttons:**
  - *Primary:* Fill `--green-primary`, teks `#FFFDF9`, weight `700`, `box-shadow: 0 3px 0 var(--green-deep)`. Hover: `translateY(-1px)` + sedikit lebih cerah. Active: `translateY(2px)` + `box-shadow: 0 1px 0 var(--green-deep)`.
  - *Secondary:* Outline `1.5px solid var(--border-voxel)`, fill `--bg-surface`, teks `--text-primary`.
- **Gamified Metric Bars:** CPU, RAM, dan Disk menggunakan *segmented voxel block bars* (bar terdiri dari blok-blok kecil terisi warna hijau/amber/coral) plus ilustrasi isometric SVG ringan (inline SVG, tanpa external link rawan broken).
- **Motion Contract:** Entry cascade ringan (`opacity` + `translateY(12px -> 0)`, `360ms ease-out`). **Hanya animasikan `transform` dan `opacity`.** Dilarang animasi cursor-tracking berat.

### 7.4 Layout & Zero-Friction UX
- **Containment:** `max-width: 1280px` centered, `min-h-[100dvh]` (DILARANG pakai `h-screen`), base unit `8px`.
- **Asymmetric Bento Grid:** Hindari layout 3 kolom sama lebar. Overview menggunakan komposisi asimetris (mis. 8/12 kiri untuk *Server Island Status & Active Services*, 4/12 kanan untuk *Pending Approvals, Quick GitHub Issues & Recent Agent Activity*). Runtuh rapi di bawah `768px` tanpa horizontal overflow.
- **z-index Contract:** `base (0)` / `sticky-nav (100)` / `overlay (200)` / `drawer & modal (300)` / `toast (500)`.
- **4-Menu Navigation:**
  1. **Overview** — Metrik host, highlight insiden (tenang hijau bila semua normal), GitHub sync alert, aktivitas Hermes.
  2. **Services & Ports** — Daftar container Docker (auto-discovery + sync badge), Manual LAN Monitors (`192.168.1.6`), dan **Auto Port Map**.
  3. **Automations** — Dynamic Tasks (tombol Run Now, toggle enable, trigger badge), GitHub Repos & Actions, dan tabel Audit Log (`task_runs`).
  4. **Connections & Access** — Connections Vault, Scoped API Keys untuk Hermes, Approval Queue Tier 3, dan pengaturan akun.
- **Zero-Friction Patterns:**
  - **Universal `+ Quick Add`** di Top Bar -> modal dengan 4 pilihan blok (*LAN Monitor*, *Dynamic Task*, *GitHub Repo*, *Connection*).
  - **Slide-Over Drawer (Kanan)** saat klik container -> 3 tab: **Live Logs**, **Controls & Git Sync**, **Env & Ports**.
  - **Command Palette (`Ctrl + K`)** pakai `cmdk` -> lompat instan ke `log <container>`, `run <task>`, `port <number>`, atau buat issue GitHub.

### 7.5 Strict UI Do's & Don'ts
- **DO:** Gunakan **Lucide Icons** secara eksklusif; pakai *shimmer skeleton blocks* untuk loading; buat *empty states* dengan ikon + deskripsi + tombol CTA; letakkan label di atas input (tanpa floating label).
- **DON'T:** Dilarang pakai emoji di UI; dilarang pakai pure black `#000000`; dilarang pakai circular spinner generik; dilarang pakai 3-equal-column feature grid; dilarang pakai klise AI (*"Elevate"*, *"Seamless"*, *"Unleash"*, *"Next-Gen"*); dilarang pakai *lorem ipsum*.

---

## 8. Docker Linux Deployment Blueprint

### 8.1 Target Repository Structure
~~~text
ops-panel/
├── backend/
│   ├── app/
│   │   ├── main.py              # FastAPI app, lifespan (DB, APScheduler, static dist/)
│   │   ├── config.py            # Pydantic Settings (.env)
│   │   ├── database.py          # SQLite WAL engine & async session
│   │   ├── models/              # SQLModel table & Pydantic schemas
│   │   ├── security/            # Argon2, Cookie session, Scoped API Key, Fernet vault
│   │   ├── services/
│   │   │   ├── host_metrics.py  # psutil reader (/host/proc & /host/sys aware)
│   │   │   ├── docker_client.py # docker-socket-proxy wrapper, label parser, log stream
│   │   │   ├── port_scanner.py  # Auto Port Map aggregator
│   │   │   ├── task_engine.py   # APScheduler + subprocess/HTTP/Docker runner
│   │   │   ├── github_ops.py    # GitHub REST API, HMAC webhook, git pull sync
│   │   │   └── notifier.py      # Universal dispatcher (Telegram, Discord, Hermes)
│   │   └── routers/             # auth, system, containers, monitors, tasks, github, vault, agent, hooks
│   └── pyproject.toml
├── frontend/
│   ├── src/
│   │   ├── styles/tokens.css
│   │   ├── components/          # VoxelCard, VoxelButton, CommandPalette, ContainerDrawer, QuickAddModal
│   │   ├── pages/               # Overview, ServicesPorts, Automations, ConnectionsAccess, Login
│   │   └── lib/                 # API client & SSE hooks
│   ├── vite.config.ts           # React + Tailwind + vite-plugin-pwa
│   └── package.json
├── Dockerfile                   # Multi-stage: Node 20 build -> Python 3.12 slim
├── docker-compose.yml
├── .env.example
├── PRD.md
└── AGENTS.md
~~~

### 8.2 Target `docker-compose.yml`
~~~yaml
services:
  docker-socket-proxy:
    image: tecnativa/docker-socket-proxy:latest
    container_name: ops-docker-proxy
    restart: unless-stopped
    environment:
      CONTAINERS: 1
      INFO: 1
      EVENTS: 1
      POST: 1
      IMAGES: 0
      EXEC: 0
      SWARM: 0
      SYSTEM: 0
      AUTH: 0
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock:ro
    ports:
      - "127.0.0.1:2375:2375"

  ops-panel:
    build: .
    container_name: ops-panel
    restart: unless-stopped
    network_mode: host
    depends_on:
      - docker-socket-proxy
    environment:
      - TZ=Asia/Jakarta
      - PANEL_PORT=8090
      - DOCKER_HOST=tcp://127.0.0.1:2375
      - HOST_PROC=/host/proc
      - HOST_SYS=/host/sys
      - DATABASE_URL=sqlite+aiosqlite:////data/panel.db
      - VAULT_MASTER_KEY=${VAULT_MASTER_KEY}
      - SESSION_SECRET=${SESSION_SECRET}
      - ADMIN_USERNAME=${ADMIN_USERNAME:-admin}
      - ADMIN_PASSWORD=${ADMIN_PASSWORD}
    volumes:
      - ./data:/data
      - ./scripts:/app/scripts
      - /proc:/host/proc:ro
      - /sys:/host/sys:ro
~~~

---

## 9. Phased Implementation Roadmap & Acceptance Criteria

### Phase 1: Foundation, Auth & Live Monitoring (MVP)
- [ ] Setup FastAPI + SQLite WAL + React Vite TypeScript + Tailwind + `tokens.css` (Warm Voxel Beige-Green).
- [ ] Implementasi Cookie Auth (Argon2id), first-run admin bootstrap, dan proteksi seluruh route `/api/*`.
- [ ] Integrasi `psutil` (`HOST_PROC=/host/proc`) SSE + `docker-socket-proxy` (list container, label `panel.*`, start/stop/restart, inspect masked env, live log SSE dengan filter & search).
- [ ] Implementasi Manual LAN Monitor (`http`/`tcp` ke `192.168.1.6`) + **Auto Port Map**.
- [ ] Implementasi UI 4-Menu Navigation, Asymmetric Overview Bento Grid, dan Slide-Over Container Drawer.
- [ ] Multi-stage `Dockerfile` + `docker-compose.yml` sukses di-build dan berjalan di Linux.

### Phase 2: Dynamic Task Engine, Vault & GitHub Ops
- [ ] Implementasi **Connections Vault** (enkripsi Fernet + tombol Test Connection).
- [ ] Implementasi **Dynamic Task Engine** (`APScheduler` hot-reload, aksi `shell`/`http`/`docker`, timeout kill, Test Run live SSE, Audit Log `task_runs`).
- [ ] Implementasi Universal Notifier (Telegram, Discord, Webhook) lengkap dengan 10–15 baris cuplikan log error.
- [ ] Implementasi **GitHub Automation** (HMAC Webhook Auto-Deploy, Sync Status `Behind N commits` + `Pull & Rebuild`, Actions status/re-run, Quick GitHub Issues).
- [ ] Implementasi tombol universal `+ Quick Add` dan Command Palette (`Ctrl + K`).

### Phase 3: Hermes Agentic API & PWA Polish
- [ ] Implementasi manajemen Scoped `X-API-Key` di UI (tampil sekali, hash SHA-256, revoke).
- [ ] Implementasi seluruh endpoint `/api/agent/*`, `/api/agent/openapi.json`, dan Tier 3 Approval Queue (`approval_requests`).
- [ ] Implementasi outbound push alert JSON ke Hermes Webhook saat insiden terjadi.
- [ ] Finalisasi `vite-plugin-pwa` (manifest, inline/generated voxel beige-green icon) dan audit responsivitas mobile (`< 768px` zero horizontal overflow).