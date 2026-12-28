#!/usr/bin/env bash
set -euo pipefail

# Bootstrap Ubuntu 24.04 (2 vCPU / 4 GB RAM) untuk Nukil Studio
# Selaras dengan layout VPS: /home/ubuntu/nukil/.venv & /swap.img (4G)
APP_DIR="${APP_DIR:-/home/ubuntu/nukil/studio}"
VIDEO_VENV="${VIDEO_VENV:-/home/ubuntu/nukil/.venv}"

echo "==> 1) Cek swap (>= 3.5 GB) agar aman saat render Whisper + FFmpeg"
SWAP_BYTES="$(swapon --show=SIZE --bytes --noheadings 2>/dev/null | awk '{s+=$1} END {print s+0}')"
if [ "${SWAP_BYTES:-0}" -lt 3758096384 ]; then
  if [ -f /swap.img ]; then
    sudo swapoff /swap.img || true
    sudo fallocate -l 4G /swap.img
    sudo chmod 600 /swap.img
    sudo mkswap /swap.img
    sudo swapon /swap.img
  else
    sudo fallocate -l 4G /swapfile
    sudo chmod 600 /swapfile
    sudo mkswap /swapfile
    sudo swapon /swapfile
    grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
  fi
else
  echo "Swap sudah mencukupi (${SWAP_BYTES} bytes), lewati pembuatan swap baru."
fi

echo "==> 2) Pastikan paket sistem tersedia (ffmpeg, node 22, font Linux, python venv)"
sudo apt-get update -y
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y ffmpeg python3-venv python3-pip fonts-dejavu-core fonts-liberation curl ca-certificates git

if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y nodejs
fi

echo "==> 3) Siapkan struktur ${APP_DIR}"
mkdir -p "${APP_DIR}/data/projects"

echo "==> 4) Install / update venv backend FastAPI (${APP_DIR}/backend/.venv)"
if [ ! -x "${APP_DIR}/backend/.venv/bin/python" ]; then
  python3 -m venv "${APP_DIR}/backend/.venv"
fi
"${APP_DIR}/backend/.venv/bin/pip" install --upgrade pip
"${APP_DIR}/backend/.venv/bin/pip" install -r "${APP_DIR}/backend/requirements.txt"

echo "==> 5) Reuse venv pipeline video (${VIDEO_VENV})"
if [ ! -x "${VIDEO_VENV}/bin/python" ]; then
  python3 -m venv "${VIDEO_VENV}"
  "${VIDEO_VENV}/bin/pip" install --upgrade pip
  "${VIDEO_VENV}/bin/pip" install yt-dlp faster-whisper "av==15.1.0" opencv-python-headless pillow numpy openai
else
  echo "Reuse ${VIDEO_VENV} (sudah terpasang)."
fi
sudo ln -sf "${VIDEO_VENV}/bin/yt-dlp" /usr/local/bin/yt-dlp

echo "==> 6) Build frontend React Vite"
cd "${APP_DIR}/frontend"
npm ci || npm install
npm run build

echo ""
echo "Selesai! Langkah lanjut:"
echo "1. Salin ${APP_DIR}/.env.example -> ${APP_DIR}/.env lalu isi:"
echo "   SKILLS_DIR=/home/ubuntu/nukil/skills"
echo "   VIDEO_PYTHON=${VIDEO_VENV}/bin/python"
echo "   LLM_API_KEY=... & TIKTOK_CLIENT_KEY=... & TIKTOK_CLIENT_SECRET=..."
echo "2. Pastikan skills (podcast & gaming) + token YT/FB ada di VPS."
echo "3. sudo cp ${APP_DIR}/deploy/nukil-studio.service /etc/systemd/system/"
echo "4. sudo systemctl daemon-reload && sudo systemctl enable --now nukil-studio"
echo "5. Pasang Cloudflare Tunnel (cloudflared) -> arahkan content.nukil.my.id ke http://127.0.0.1:8000"
echo "   dan aktifkan Cloudflare Access (izinkan hanya email kamu)."
