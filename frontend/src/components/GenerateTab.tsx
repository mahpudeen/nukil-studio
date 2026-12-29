import { useState } from "react";
import { Loader2, Play, Radar, Sparkles, CheckCircle2 } from "lucide-react";
import { api } from "../api";
import type { Job, Niche, ScanItem } from "../types";

interface Props {
  onJobCreated: (job: Job) => void;
}

export function GenerateTab({ onJobCreated }: Props) {
  const [niche, setNiche] = useState<Niche>("podcast");
  const [url, setUrl] = useState("");
  const [maxClips, setMaxClips] = useState(2);
  const [coldOpen, setColdOpen] = useState(true);
  const [autoUpload, setAutoUpload] = useState(false);
  const [planner, setPlanner] = useState<"auto" | "agy">("auto");
  const [submitting, setSubmitting] = useState(false);

  const [days, setDays] = useState(2);
  const [scanning, setScanning] = useState(false);
  const [scanItems, setScanItems] = useState<ScanItem[]>([]);
  const [error, setError] = useState("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!url.trim()) return;
    setError("");
    setSubmitting(true);
    try {
      const job = await api.createJob({
        niche,
        source_url: url.trim(),
        max_clips: maxClips,
        cold_open: coldOpen,
        auto_upload: autoUpload,
        planner,
      });
      setUrl("");
      onJobCreated(job);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal membuat job");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleScan() {
    setError("");
    setScanning(true);
    try {
      const res = await api.scan(niche, days);
      setScanItems(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal scan kreator");
    } finally {
      setScanning(false);
    }
  }

  async function handlePickScan(item: ScanItem, chosenPlanner: "auto" | "agy") {
    setError("");
    setSubmitting(true);
    try {
      const job = await api.createJob({
        niche,
        source_url: item.url,
        video_title: item.title,
        creator_slug: item.creator_slug,
        max_clips: maxClips,
        cold_open: coldOpen,
        auto_upload: autoUpload,
        planner: chosenPlanner,
      });
      onJobCreated(job);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal enqueue video");
    } finally {
      setSubmitting(false);
    }
  }

  const accent = niche === "podcast" ? "#FF8A00" : "#08E8F8";

  return (
    <div className="space-y-6">
      {/* Niche selector */}
      <div className="grid grid-cols-2 gap-3 sm:max-w-md">
        {(["podcast", "gaming"] as Niche[]).map((n) => {
          const active = niche === n;
          const color = n === "podcast" ? "#FF8A00" : "#08E8F8";
          return (
            <button
              key={n}
              type="button"
              onClick={() => {
                setNiche(n);
                setScanItems([]);
              }}
              className={`rounded-2xl border px-4 py-3 text-left transition ${
                active ? "bg-[#182235]" : "border-white/10 bg-[#0D131E] text-[#94A3B8] hover:border-white/25"
              }`}
              style={active ? { borderColor: color } : undefined}
            >
              <span className="flex items-center gap-2 text-sm font-extrabold text-[#F8FAFC]">
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: color }} />
                Nukil {n === "podcast" ? "Podcast" : "Gaming"}
              </span>
              <span className="mt-0.5 block text-xs text-[#94A3B8]">
                {n === "podcast" ? "Shot-locked · #FF8A00" : "Split facecam · #08E8F8"}
              </span>
            </button>
          );
        })}
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200">
          {error}
        </div>
      )}

      {/* Direct YouTube URL Form */}
      <form
        onSubmit={handleSubmit}
        className="rounded-3xl border border-white/10 bg-[#182235] p-5 sm:p-6"
      >
        <div className="flex items-center gap-2 text-sm font-bold text-[#F8FAFC]">
          <Sparkles className="h-4 w-4" style={{ color: accent }} />
          Generate dari URL YouTube
        </div>

        <div className="mt-4 flex flex-col gap-3 sm:flex-row">
          <input
            type="url"
            required
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://www.youtube.com/watch?v=..."
            className="flex-1 rounded-xl border border-white/15 bg-[#121926] px-4 py-3 text-sm text-[#F8FAFC] placeholder-[#64748B] focus:border-[#08E8F8] focus:outline-none"
          />
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center justify-center gap-2 rounded-xl px-6 py-3 text-sm font-extrabold text-[#0B111E] transition disabled:opacity-60"
            style={{ backgroundColor: accent }}
          >
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
            Generate
          </button>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-5 text-xs font-semibold text-[#CBD5E1]">
          <label className="flex items-center gap-2">
            <span>Maks Klip</span>
            <select
              value={maxClips}
              onChange={(e) => setMaxClips(Number(e.target.value))}
              className="rounded-lg border border-white/15 bg-[#121926] px-2.5 py-1 text-xs text-[#F8FAFC]"
            >
              <option value={1}>1</option>
              <option value={2}>2</option>
              <option value={3}>3</option>
            </select>
          </label>

          <label className="flex items-center gap-2">
            <span>Kurasi Momen</span>
            <select
              value={planner}
              onChange={(e) => setPlanner(e.target.value as "auto" | "agy")}
              className="rounded-lg border border-white/15 bg-[#121926] px-2.5 py-1 text-xs text-[#F8FAFC]"
            >
              <option value="auto">Auto LLM (NBytes / KoboiLLM)</option>
              <option value="agy">Kurasi AGY (Neon)</option>
            </select>
          </label>

          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={coldOpen}
              onChange={(e) => setColdOpen(e.target.checked)}
              className="h-4 w-4 accent-[#08E8F8]"
            />
            Cold Open Teaser (opsional)
          </label>

          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={autoUpload}
              onChange={(e) => setAutoUpload(e.target.checked)}
              className="h-4 w-4 accent-[#FF8A00]"
            />
            Auto-upload YT &amp; FB setelah render
          </label>
        </div>
      </form>

      {/* Scan Creators */}
      <div className="rounded-3xl border border-white/10 bg-[#182235] p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-bold text-[#F8FAFC]">
              <Radar className="h-4 w-4 text-[#08E8F8]" />
              Scan Kreator Terbaru ({niche === "podcast" ? "Podcast" : "Gaming"})
            </h2>
            <p className="mt-0.5 text-xs text-[#94A3B8]">
              Ambil video &amp; stream dari daftar kreator aktif.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <select
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
              className="rounded-xl border border-white/15 bg-[#121926] px-3 py-2 text-xs font-semibold text-[#F8FAFC]"
            >
              <option value={1}>1 Hari</option>
              <option value={2}>2 Hari</option>
              <option value={4}>4 Hari</option>
              <option value={7}>7 Hari</option>
            </select>
            <button
              type="button"
              onClick={handleScan}
              disabled={scanning}
              className="inline-flex items-center gap-2 rounded-xl border border-white/20 bg-[#121926] px-4 py-2 text-xs font-bold text-[#F8FAFC] hover:border-[#08E8F8] disabled:opacity-60"
            >
              {scanning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Radar className="h-3.5 w-3.5" />}
              Scan Sekarang
            </button>
          </div>
        </div>

        {scanItems.length > 0 && (
          <div className="mt-5 divide-y divide-white/10 overflow-hidden rounded-2xl border border-white/10 bg-[#121926]">
            {scanItems.map((it) => (
              <div
                key={it.video_id || it.url}
                className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#94A3B8]">
                    <span className="font-bold text-[#F8FAFC]">{it.creator || "Kreator"}</span>
                    <span>&middot;</span>
                    <span>{it.duration_str || it.duration || "-"}</span>
                    <span>&middot;</span>
                    <span>{it.views_str || (it.views ? `${it.views.toLocaleString("id-ID")} views` : "-")}</span>
                    {it.already_processed && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" /> Sudah diklip
                      </span>
                    )}
                  </div>
                  <p className="mt-1 truncate text-sm font-semibold text-[#E2E8F0]">{it.title}</p>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handlePickScan(it, "agy")}
                    disabled={submitting}
                    title="Transcribe di VPS, lalu kurasi momen via AGY (Neon)"
                    className="rounded-xl px-4 py-2 text-xs font-extrabold text-[#0B111E] transition disabled:opacity-60"
                    style={{ backgroundColor: accent }}
                  >
                    Klip AGY
                  </button>
                  <button
                    type="button"
                    onClick={() => handlePickScan(it, "auto")}
                    disabled={submitting}
                    title="Full otomatis pakai Auto LLM (NBytes / KoboiLLM)"
                    className="rounded-xl border border-white/20 bg-[#182235] px-4 py-2 text-xs font-bold text-[#F8FAFC] transition hover:border-white/40 disabled:opacity-60"
                  >
                    Klip Auto
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
