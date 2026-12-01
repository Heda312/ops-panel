# AGENTS.md — Coding Agent Operating Rules

Bacalah `PRD.md` secara menyeluruh sebelum menulis baris kode pertama. File ini adalah aturan mutlak yang wajib dipatuhi pada setiap sesi pengerjaan.

---

## 1. Core Engineering Discipline (Anti Over-Engineering)
1. **Strict Scope Adherence:** Bangun hanya fitur yang tertulis di `PRD.md`. Dilarang menambahkan Kanban board, PostgreSQL, Redis, Celery, WebSocket terminal, Prometheus, atau microservice tambahan.
2. **Modular Monolith Only:** Seluruh aplikasi harus terkemas dalam 1 container (`ops-panel`) yang men-serve FastAPI API + static React `dist/`, didampingi 1 container `docker-socket-proxy`.
3. **Zero Hardcode:** Monitor, cron schedule, task script, repo GitHub, dan token integrasi wajib disimpan di SQLite dan dapat dikelola penuh melalui UI.
4. **No Placeholder Code:** Dilarang meninggalkan `TODO`, dummy data hardcoded, atau mock handler pada fitur yang sedang dikerjakan di fase aktif.

---

## 2. Hard Security Invariants (NON-NEGOTIABLE)
1. **NO Arbitrary Shell Execution for AI Agent:** Endpoint di bawah `/api/agent/*` DILARANG KERAS menerima raw command bash/shell dari request body. Agent hanya boleh memanggil `task_id` yang memiliki `allow_agent=true` di database.
2. **Mandatory Subprocess Timeout:** Semua eksekusi `shell` di `task_engine.py` wajib menerapkan timeout (`timeout_sec`, default 60s) dan membunuh proses yang menggantung (`SIGTERM` -> `SIGKILL`).
3. **Secret Protection:**
   - Semua kredensial di `connections` wajib dienkripsi dengan `Fernet` sebelum ditulis ke SQLite dan tidak pernah dikirim utuh dalam response GET.
   - `Inspect Env` container wajib melakukan masking pada key yang mengandung `KEY`, `SECRET`, `TOKEN`, `PASS`, `PWD`, atau `CREDENTIAL`.
   - `api_keys` wajib disimpan sebagai SHA-256 hash dan plaintext-nya hanya dikembalikan satu kali saat pembuatan.
4. **Webhook Verification:** Endpoint GitHub webhook wajib memverifikasi header `X-Hub-Signature-256` menggunakan `hmac.compare_digest`.
5. **Host Metrics Safety:** Mount `/proc` dan `/sys` harus read-only (`:ro`), dan `psutil.PROCFS_PATH` wajib membaca `os.getenv("HOST_PROC", "/proc")`.
6. **Never Store Full Docker Logs in SQLite:** Log Docker selalu di-stream secara *on-demand* via SSE. Hanya `output_tail` (maks. 10 KB) dari `task_runs` yang boleh disimpan ke DB.

---

## 3. UI/UX & Design System Enforcement ("Warm Voxel Beige-Green")
Setiap komponen React yang dibuat wajib memenuhi kontrak visual di Section 7 `PRD.md`:
- **Palette Strictness:** Gunakan CSS variables dari `frontend/src/styles/tokens.css` (Warm Beige `#F4EFE6`, Cream `#FFFDF9`, Cocoa `#4A3728`, Fresh Green `#43B869`, Mint `#69E0A3`, Cube Blue `#4D8BF5`, Amber `#F5A623`, Lava Coral `#F26A4B`). **DILARANG menggunakan pure black `#000000`.**
- **Tactile Voxel Aesthetic:** Kartu melayang (`border: 1.5px solid var(--border-voxel)` + bottom 3D lip shadow), tombol taktil dengan efek tekan (`translateY(2px)` saat active), dan segmented voxel progress bar untuk metrik host.
- **Typography:** `Nunito` untuk teks/heading UI; `JetBrains Mono` dengan `tabular-nums` untuk semua metrik angka, port, IP `192.168.1.6`, cron, log, dan SHA commit.
- **Layout:** Asymmetric bento grid (dilarang 3 kolom sama lebar pada halaman Overview), `min-h-[100dvh]` (dilarang `h-screen`), zero horizontal overflow di bawah `768px`.
- **Forbidden UI Elements:**
  - NO emojis di seluruh teks/tombol/label UI (gunakan **Lucide React** icons saja).
  - NO circular loading spinners (gunakan shimmer block skeletons).
  - NO floating input labels (label selalu di atas input).
  - NO AI marketing clichés (*"Elevate"*, *"Seamless"*, *"Unleash"*, *"Next-Gen"*).
  - NO cursor-tracking animations atau animasi properti layout (hanya `transform` & `opacity`).

---

## 4. Code Quality & Architecture Rules
- **Backend (Python 3.12):** Gunakan type hints penuh, Pydantic/SQLModel validation, async I/O (`aiosqlite`, `httpx.AsyncClient`), dan struktur modular (`routers/` tipis -> business logic di `services/`). Berikan docstring singkat di tiap fungsi utama agar mudah di-maintain.
- **Frontend (React + TypeScript):** Strict TypeScript (`noImplicitAny`), komponen UI reusable (`VoxelCard`, `VoxelButton`, `VoxelBadge`, `VoxelBar`, `SkeletonBlock`), dan pastikan EventSource SSE selalu di-cleanup saat komponen unmount agar tidak bocor koneksi.
- **Graceful Degradation:** Jika `docker-socket-proxy` sedang tidak terjangkau atau sensor suhu `/host/sys/class/thermal` tidak tersedia di mesin dev, backend tidak boleh crash — kembalikan status informatif yang rapi ke UI.

---

## 5. Phase Execution & Verification Protocol
1. Kerjakan **satu fase dalam satu waktu** sesuai perintah pengguna. Jangan lompat ke Phase 2 sebelum Phase 1 selesai diverifikasi.
2. Sebelum menulis kode di setiap fase, tampilkan daftar file yang akan dibuat/diubah secara ringkas.
3. Setelah menyelesaikan sebuah fase, wajib jalankan verifikasi berikut dan laporkan hasilnya secara jujur:
   - Backend lint/syntax check & unit test dasar (minimal untuk auth, vault crypto, dan agent permission gate).
   - Frontend TypeScript check (`tsc --noEmit`) & production build (`npm run build`).
   - Verifikasi `Dockerfile` dan `docker-compose.yml` valid (tidak ada broken path atau missing env var).