# Nukil Studio (`content.nukil.my.id`)

Dashboard web ringan untuk menghasilkan, mereview, menjadwalkan, dan mengunggah klip **Nukil Podcast** & **Nukil Gaming** dari VPS **2 vCPU / 4 GB RAM**.

## Arsitektur
- **Backend:** FastAPI + SQLite (`WAL`) + 1-worker FIFO queue (`concurrency=1`) + APScheduler (WIB) + SSE live logs. Idle RAM ±50 MB.
- **Frontend:** React 19 + TypeScript + Vite + Tailwind CSS v4 (hasil `frontend/dist` langsung disajikan oleh FastAPI — 0 proses Node.js di VPS).
- **LLM API:** NBytes OpenAI-compatible (`https://www.nbytes.id/v1` — `deepseek-v4.1-flash-hemat` utama, fallback `glm-5.3-hemat`).
- **Pipeline:** Menggunakan langsung script v2 di `skills/{podcast,gaming}/scripts/`.
- **Akses Aman:** Cloudflare Tunnel (`cloudflared`) + Cloudflare Access (tanpa buka port VPS).

## Menjalankan Lokal (Mac)
1. Salin `.env.example` menjadi `.env` lalu isi `LLM_API_KEY`.
2. **Backend** (port `8000`):
   ```bash
   cd backend
   python3 -m venv .venv
   .venv/bin/pip install -r requirements.txt
   .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
   ```
3. **Frontend Dev** (port `5173`, proxy `/api` ke `:8000`):
   ```bash
   cd frontend
   npm install
   npm run dev
   ```
4. **Mode Produksi (1 server):** jalankan `npm run build` di `frontend/`, lalu akses langsung `http://127.0.0.1:8000`.

## Deploy ke VPS SumoPod (Ubuntu 24.04)
Lihat [deploy/setup-vps.sh](deploy/setup-vps.sh) dan [deploy/nukil-studio.service](deploy/nukil-studio.service).
