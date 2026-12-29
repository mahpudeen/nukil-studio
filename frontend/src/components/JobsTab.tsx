import { useEffect, useRef, useState } from "react";
import {
  BookmarkCheck,
  BookmarkPlus,
  Check,
  Copy,
  Download,
  ImagePlus,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  UploadCloud,
  RefreshCw,
} from "lucide-react";
import { api } from "../api";
import type { ClipMeta, Job, JobLog, JobStatus, PhotoPostMeta, RenderOpts } from "../types";
import { PHOTO_STYLES, PhotoEditorCard } from "./PhotoEditorCard";
import { TikTokPublishModal } from "./TikTokPublishModal";

const DEFAULT_RENDER_OPTS: RenderOpts = {
  jump_cut: true,
  punch_zoom: true,
  audio_polish: true,
  progress_bar: true,
};

const QUICK_IMPROVE_CHIPS = [
  "Headline lebih hook & anti-spoiler",
  "Caption lebih debat & pemicu komentar",
  "Tambah cold open 2 detik di awal",
  "Cari momen lain yang lebih kuat",
];

function buildCopyText(
  caption: string,
  hashtags: string[],
  creditLine: string,
  platformTag: string
): string {
  const body = (caption || "").trim();
  const hasSc = body.toLowerCase().includes("sc:");
  const drop = new Set(["#fyp", "#shorts", "#reels", "#foryou", "#viral"]);
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const raw of hashtags || []) {
    let t = raw.trim();
    if (!t) continue;
    if (!t.startsWith("#")) t = `#${t}`;
    const low = t.toLowerCase();
    if (drop.has(low) || seen.has(low)) continue;
    seen.add(low);
    tags.push(t);
  }
  const capped = tags.slice(0, platformTag ? 4 : 5);
  if (platformTag && !capped.some((x) => x.toLowerCase() === platformTag.toLowerCase())) {
    capped.push(platformTag);
  }
  const parts = [body, !hasSc && creditLine ? creditLine : "", capped.join(" ")].filter(Boolean);
  return parts.join("\n\n");
}

interface Props {
  jobs: Job[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onRefresh: () => void;
  savedContentMap?: Map<string, string>;
  onSavedContent?: (contentId?: string) => void;
}

const STATUS_STYLE: Record<JobStatus, string> = {
  queued: "bg-slate-500/20 text-slate-300 border-slate-500/30",
  running: "bg-sky-500/20 text-sky-300 border-sky-500/40",
  awaiting_plan: "bg-fuchsia-500/20 text-fuchsia-300 border-fuchsia-500/40",
  review: "bg-amber-500/20 text-amber-300 border-amber-500/40",
  uploading: "bg-indigo-500/20 text-indigo-300 border-indigo-500/40",
  done: "bg-emerald-500/20 text-emerald-300 border-emerald-500/40",
  failed: "bg-red-500/20 text-red-300 border-red-500/40",
  stopped: "bg-orange-500/20 text-orange-300 border-orange-500/40",
};

export function JobsTab({ jobs, selectedId, onSelect, onRefresh, savedContentMap, onSavedContent }: Props) {
  const [detail, setDetail] = useState<Job | null>(null);
  const [logs, setLogs] = useState<JobLog[]>([]);
  const [clipsDraft, setClipsDraft] = useState<ClipMeta[]>([]);
  const [saving, setSaving] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [improvePrompts, setImprovePrompts] = useState<Record<string, string>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [ttClip, setTtClip] = useState<ClipMeta | null>(null);
  const [showAddClip, setShowAddClip] = useState(false);
  const [addClipPlanner, setAddClipPlanner] = useState<"auto" | "agy">("auto");
  const [addClipPrompt, setAddClipPrompt] = useState("");
  const [addClipBusy, setAddClipBusy] = useState(false);
  const [showGenPhoto, setShowGenPhoto] = useState(false);
  const [photoMode, setPhotoMode] = useState<"auto" | "single" | "carousel">("auto");
  const [photoStyle, setPhotoStyle] = useState("auto");
  const [photoPrompt, setPhotoPrompt] = useState("");
  const [photoBusy, setPhotoBusy] = useState(false);
  const logBoxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (selectedId && jobs.length > 0 && !jobs.some((j) => j.id === selectedId)) {
      onSelect(jobs[0].id);
    }
  }, [jobs, selectedId, onSelect]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setLogs([]);
      return;
    }
    let active = true;
    api
      .getJob(selectedId)
      .then((j) => {
        if (!active) return;
        setDetail(j);
        setLogs(j.logs || []);
        setClipsDraft(j.clips || []);
      })
      .catch(() => {
        if (!active) return;
        setDetail(null);
        onSelect(jobs.find((j) => j.id !== selectedId)?.id ?? null);
      });

    const es = new EventSource(`/api/jobs/${selectedId}/events`);
    es.addEventListener("status", (ev) => {
      const updated = JSON.parse((ev as MessageEvent).data) as Job;
      if (!active) return;
      setDetail((prev) => ({ ...(prev || updated), ...updated }));
      if (updated.clips && updated.clips.length > 0 && (updated.status === "review" || updated.status === "done")) {
        setClipsDraft(updated.clips);
      }
      onRefresh();
    });
    es.addEventListener("log", (ev) => {
      const entry = JSON.parse((ev as MessageEvent).data) as JobLog;
      if (!active) return;
      setLogs((prev) => (prev.some((l) => l.id === entry.id) ? prev : [...prev, entry]));
    });
    return () => {
      active = false;
      es.close();
    };
  }, [selectedId]);

  useEffect(() => {
    const el = logBoxRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logs.length]);

  function updateClipField<K extends keyof ClipMeta>(idx: number, key: K, val: ClipMeta[K]) {
    setClipsDraft((prev) => prev.map((c, i) => (i === idx ? { ...c, [key]: val } : c)));
  }

  function updateRenderOpt(idx: number, key: keyof RenderOpts, val: boolean) {
    setClipsDraft((prev) =>
      prev.map((c, i) =>
        i === idx
          ? {
              ...c,
              render_opts: {
                ...DEFAULT_RENDER_OPTS,
                ...(c.render_opts || {}),
                [key]: val,
              },
            }
          : c
      )
    );
  }

  async function handleImprove(clip: ClipMeta) {
    if (!detail) return;
    const instruction = (improvePrompts[clip.id] || "").trim();
    if (!instruction) return;
    setNotice("");
    try {
      await api.improveClip(detail.id, clip.id, instruction);
      setNotice(`AI sedang merevisi ${clip.id}... pantau di Live Pipeline Log.`);
      setImprovePrompts((prev) => ({ ...prev, [clip.id]: "" }));
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Gagal memulai AI improve");
    }
  }

  async function handleRerender(clip: ClipMeta) {
    if (!detail) return;
    setNotice("");
    try {
      await api.rerenderClip(detail.id, clip.id, clip);
      setNotice(`Re-render ${clip.id} dimulai... pantau di Live Pipeline Log.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Gagal memulai re-render");
    }
  }

  async function handleSaveMeta() {
    if (!detail) return;
    setSaving(true);
    setNotice("");
    try {
      await api.updateMeta(detail.id, clipsDraft);
      setNotice("Metadata & caption.txt tersimpan.");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Gagal menyimpan metadata");
    } finally {
      setSaving(false);
    }
  }

  async function handleUpload(platform: "youtube" | "facebook" | "instagram") {
    if (!detail) return;
    setNotice("");
    try {
      await api.uploadJob(detail.id, platform);
      setNotice(`Upload ke ${platform.toUpperCase()} dimulai.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Gagal memulai upload");
    }
  }

  async function handleCleanup() {
    if (!detail) return;
    try {
      const res = await api.cleanupJob(detail.id);
      setNotice(`File mentah dibersihkan (${res.freed_mb} MB hemat).`);
      const fresh = await api.getJob(detail.id);
      setDetail(fresh);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Gagal cleanup");
    }
  }

  async function handleStop() {
    if (!detail) return;
    setStopping(true);
    setNotice("");
    try {
      const updated = await api.stopJob(detail.id);
      setDetail((prev) => ({ ...(prev || updated), ...updated }));
      setNotice("Permintaan stop dikirim...");
      onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Gagal menghentikan job");
    } finally {
      setStopping(false);
    }
  }

  async function handleRetry() {
    if (!detail) return;
    setNotice("");
    try {
      const updated = await api.retryJob(detail.id);
      setDetail((prev) => ({ ...(prev || updated), ...updated }));
      setNotice("Job di-retry, masuk antrean...");
      onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Gagal retry job");
    }
  }

  async function handleDelete() {
    if (!detail) return;
    try {
      await api.deleteJob(detail.id);
      setDetail(null);
      onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Gagal menghapus job");
    }
  }

  async function handleSaveToContent(clipId?: string) {
    if (!detail) return;
    setNotice("");
    try {
      const res = await api.saveFromJob(detail.id, clipId);
      setNotice(
        clipId
          ? `Klip ${clipId} tersimpan di tab Content.`
          : `${res.count} klip tersimpan di tab Content.`
      );
      onRefresh();
      if (clipId && res.saved[0]?.id) {
        onSavedContent?.();
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Gagal menyimpan ke Content");
    }
  }

  async function handleCopyCaption(clip: ClipMeta, target: "tiktok" | "instagram") {
    const credit =
      clip.platform_credits?.[target] || clip.platform_credits?.youtube || "";
    const tag = target === "tiktok" ? "#fyp" : "#reels";
    const txt = buildCopyText(clip.caption, clip.hashtags || [], credit, tag);
    await navigator.clipboard.writeText(txt);
    setCopiedId(`${clip.id}:${target}`);
    setTimeout(() => setCopiedId(null), 1800);
  }

  async function handleAddClip() {
    if (!detail) return;
    setAddClipBusy(true);
    setNotice("");
    try {
      const res = await api.addJobClip(detail.id, {
        planner: addClipPlanner,
        instruction: addClipPrompt.trim(),
      });
      setShowAddClip(false);
      setAddClipPrompt("");
      if (res.mode === "agy") {
        setNotice("Job siap menunggu 1 klip tambahan dari AGY (Neon) — ketik /nukil di Mac.");
      } else {
        setNotice("Mencari & merender 1 klip tambahan di background...");
      }
      onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Gagal menambah klip");
    } finally {
      setAddClipBusy(false);
    }
  }

  async function handleGeneratePhoto() {
    if (!detail) return;
    setPhotoBusy(true);
    setNotice("");
    try {
      await api.generateJobPhoto(detail.id, {
        mode: photoMode,
        style: photoStyle,
        instruction: photoPrompt.trim(),
      });
      setShowGenPhoto(false);
      setPhotoPrompt("");
      setNotice("Menganalisa & membuat konten foto di background...");
      onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Gagal generate konten foto");
    } finally {
      setPhotoBusy(false);
    }
  }

  async function handleRerenderPhoto(photoId: string, updated: PhotoPostMeta) {
    if (!detail) return;
    const res = await api.rerenderJobPhoto(detail.id, photoId, updated);
    if (res.job) {
      setDetail((prev) => (prev ? { ...prev, ...res.job, logs: prev.logs } : res.job));
    }
    onRefresh();
  }

  async function handleSavePhotoToContent(photoId: string) {
    if (!detail) return;
    try {
      const res = await api.saveFromJob(detail.id, undefined, photoId);
      setNotice(`Konten foto ${photoId} tersimpan di tab Content.`);
      onRefresh();
      if (res.saved[0]?.id) {
        onSavedContent?.();
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Gagal menyimpan foto ke Content");
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      {/* Left: Job list */}
      <div className="lg:col-span-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-bold text-[#F8FAFC]">Riwayat &amp; Antrean ({jobs.length})</h2>
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#182235] px-2.5 py-1.5 text-xs text-[#CBD5E1] hover:border-white/25"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>

        <div className="space-y-2.5">
          {jobs.length === 0 && (
            <div className="rounded-2xl border border-dashed border-white/15 bg-[#182235]/50 p-6 text-center text-sm text-[#94A3B8]">
              Belum ada job. Mulai dari tab Generate.
            </div>
          )}

          {jobs.map((j) => {
            const active = j.id === selectedId;
            return (
              <button
                key={j.id}
                type="button"
                onClick={() => onSelect(j.id)}
                className={`w-full rounded-2xl border p-4 text-left transition ${
                  active ? "border-[#08E8F8] bg-[#182235]" : "border-white/10 bg-[#182235]/60 hover:border-white/25"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase ${STATUS_STYLE[j.status]}`}
                  >
                    {j.status}
                  </span>
                  <span className="text-[11px] font-bold text-[#94A3B8]">
                    {j.niche === "podcast" ? "PODCAST" : "GAMING"}
                  </span>
                </div>
                <p className="mt-2 line-clamp-2 text-sm font-bold text-[#F8FAFC]">
                  {j.video_title || j.source_url}
                </p>
                <div className="mt-2 flex items-center justify-between text-[11px] text-[#94A3B8]">
                  <span>
                    {j.step} &middot; {j.progress}%
                  </span>
                  <span>{j.tokens_used > 0 ? `${j.tokens_used.toLocaleString("id-ID")} tok` : j.id}</span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Right: Detail & Review */}
      <div className="space-y-5 lg:col-span-8">
        {!detail ? (
          <div className="rounded-3xl border border-dashed border-white/15 bg-[#182235]/40 p-10 text-center text-sm text-[#94A3B8]">
            Pilih salah satu job untuk melihat progress live, preview video, dan edit caption.
          </div>
        ) : (
          <>
            <div className="rounded-3xl border border-white/10 bg-[#182235] p-5">
              <div className="flex flex-col gap-3">
                <div className="min-w-0">
                  <h3 className="break-words text-lg font-extrabold leading-snug text-[#F8FAFC]">
                    {detail.video_title || detail.source_url}
                  </h3>
                  <p className="mt-1 truncate text-xs text-[#94A3B8]">{detail.source_url}</p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {(detail.status === "queued" || detail.status === "running" || detail.status === "uploading") && (
                    <button
                      type="button"
                      onClick={handleStop}
                      disabled={stopping}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-red-500 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-red-600 disabled:opacity-60"
                    >
                      {stopping ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Square className="h-3.5 w-3.5 fill-current" />
                      )}
                      Stop
                    </button>
                  )}
                  {detail.workdir && detail.status !== "running" && detail.status !== "uploading" && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setShowAddClip((v) => !v);
                          setShowGenPhoto(false);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[#08E8F8]/40 bg-[#08E8F8]/10 px-3 py-2 text-xs font-bold text-[#3EEFFF] hover:bg-[#08E8F8]/20"
                      >
                        <Plus className="h-3.5 w-3.5" /> Tambah Klip
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowGenPhoto((v) => !v);
                          setShowAddClip(false);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-fuchsia-400/40 bg-fuchsia-500/15 px-3 py-2 text-xs font-bold text-fuchsia-200 hover:bg-fuchsia-500/25"
                      >
                        <ImagePlus className="h-3.5 w-3.5" /> Generate Foto
                      </button>
                    </>
                  )}
                  {(detail.status === "failed" || detail.status === "stopped" || detail.status === "review" || detail.status === "done") && (
                    <button
                      type="button"
                      onClick={handleRetry}
                      className={
                        detail.status === "failed" || detail.status === "stopped"
                          ? "inline-flex items-center gap-1.5 rounded-xl bg-[#FF8A00] px-3.5 py-2 text-xs font-extrabold text-[#0B111E] hover:bg-[#FFA033]"
                          : "inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#121926] px-3 py-2 text-xs font-semibold text-[#CBD5E1] hover:border-[#FF8A00]/60"
                      }
                    >
                      <RotateCcw className="h-3.5 w-3.5" /> Retry
                    </button>
                  )}
                  {detail.has_raw && detail.status !== "running" && (
                    <button
                      type="button"
                      onClick={handleCleanup}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#121926] px-3 py-2 text-xs font-semibold text-[#CBD5E1] hover:border-amber-400/50"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Bersihkan Raw
                    </button>
                  )}
                  {detail.status !== "running" && detail.status !== "uploading" && (
                    <button
                      type="button"
                      onClick={handleDelete}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-200 hover:bg-red-500/20"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Hapus Job
                    </button>
                  )}
                </div>
              </div>

              <div className="mt-4 h-2 overflow-hidden rounded-full bg-[#121926]">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${detail.progress}%`,
                    backgroundColor: detail.niche === "podcast" ? "#FF8A00" : "#08E8F8",
                  }}
                />
              </div>

              {detail.status === "awaiting_plan" && (
                <div className="mt-3 rounded-xl border border-fuchsia-500/40 bg-fuchsia-500/10 px-3.5 py-2.5 text-xs text-fuchsia-200">
                  <p className="font-bold">Transkrip siap di VPS — Menunggu kurasi AGY (Neon)</p>
                  <p className="mt-0.5 text-[11px] text-fuchsia-200/85">
                    Jalankan <code className="rounded bg-black/30 px-1.5 py-0.5 font-mono">/nukil</code> di AGY (Mac) untuk memilih momen terbaik, membuat headline anti-spoiler, dan otomatis lanjut render.
                  </p>
                </div>
              )}

              {detail.error && (
                <div className="mt-3 rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
                  {detail.error}
                </div>
              )}

              {notice && (
                <div className="mt-3 rounded-xl border border-[#08E8F8]/35 bg-[#08E8F8]/10 px-3 py-2 text-xs text-[#3EEFFF]">
                  {notice}
                </div>
              )}

              {showAddClip && (
                <div className="mt-3 space-y-2.5 rounded-2xl border border-[#08E8F8]/35 bg-[#121926] p-3.5">
                  <p className="text-xs font-bold text-[#3EEFFF]">Tambah 1 Klip Video Baru (tanpa download ulang)</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={addClipPlanner}
                      onChange={(e) => setAddClipPlanner(e.target.value as "auto" | "agy")}
                      className="rounded-lg border border-white/15 bg-[#182235] px-2.5 py-1.5 text-xs text-[#F8FAFC]"
                    >
                      <option value="auto">Auto LLM (NBytes / KoboiLLM)</option>
                      <option value="agy">Kurasi AGY (Neon)</option>
                    </select>
                    <input
                      value={addClipPrompt}
                      onChange={(e) => setAddClipPrompt(e.target.value)}
                      placeholder="Instruksi opsional (mis: cari bagian bahas gaji / clutch ronde 2)"
                      className="min-w-[200px] flex-1 rounded-lg border border-white/15 bg-[#182235] px-3 py-1.5 text-xs text-[#F8FAFC]"
                    />
                    <button
                      type="button"
                      disabled={addClipBusy}
                      onClick={handleAddClip}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#08E8F8] px-3.5 py-1.5 text-xs font-extrabold text-[#0B111E] disabled:opacity-60"
                    >
                      {addClipBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                      Proses
                    </button>
                  </div>
                </div>
              )}

              {showGenPhoto && (
                <div className="mt-3 space-y-2.5 rounded-2xl border border-fuchsia-400/35 bg-[#121926] p-3.5">
                  <p className="text-xs font-bold text-fuchsia-200">Generate Konten Foto (4:5 · FB / IG / TikTok)</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={photoMode}
                      onChange={(e) => setPhotoMode(e.target.value as "auto" | "single" | "carousel")}
                      className="rounded-lg border border-white/15 bg-[#182235] px-2.5 py-1.5 text-xs text-[#F8FAFC]"
                    >
                      <option value="auto">Auto Analisa (Skip jika kurang cocok)</option>
                      <option value="single">Paksa Single Photo</option>
                      <option value="carousel">Paksa Carousel (4–5 Slide)</option>
                    </select>
                    <select
                      value={photoStyle}
                      onChange={(e) => setPhotoStyle(e.target.value)}
                      className="rounded-lg border border-white/15 bg-[#182235] px-2.5 py-1.5 text-xs text-[#F8FAFC]"
                    >
                      <option value="auto">Gaya: Auto Terbaik</option>
                      {PHOTO_STYLES.map((st) => (
                        <option key={st.value} value={st.value}>
                          {st.label} ({st.group})
                        </option>
                      ))}
                    </select>
                    <input
                      value={photoPrompt}
                      onChange={(e) => setPhotoPrompt(e.target.value)}
                      placeholder="Instruksi opsional (mis: fokus quote soal disiplin)"
                      className="min-w-[200px] flex-1 rounded-lg border border-white/15 bg-[#182235] px-3 py-1.5 text-xs text-[#F8FAFC]"
                    />
                    <button
                      type="button"
                      disabled={photoBusy}
                      onClick={handleGeneratePhoto}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-fuchsia-500 px-3.5 py-1.5 text-xs font-extrabold text-white disabled:opacity-60"
                    >
                      {photoBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImagePlus className="h-3.5 w-3.5" />}
                      Generate
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Rendered Clips Review */}
            {clipsDraft.length > 0 && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-bold text-[#F8FAFC]">Preview &amp; Review Klip ({clipsDraft.length})</h4>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleSaveToContent()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500/20 px-3.5 py-2 text-xs font-extrabold text-emerald-300 ring-1 ring-emerald-400/40 hover:bg-emerald-500/30"
                    >
                      <BookmarkPlus className="h-3.5 w-3.5" /> Simpan Semua ke Content
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveMeta}
                      disabled={saving}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-white/20 bg-[#182235] px-3.5 py-2 text-xs font-bold text-[#F8FAFC] hover:border-[#08E8F8]"
                    >
                      {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                      Simpan Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => handleUpload("youtube")}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#FF8A00] px-3.5 py-2 text-xs font-extrabold text-[#0B111E] hover:bg-[#FFA033]"
                    >
                      <UploadCloud className="h-3.5 w-3.5" /> Upload YT
                    </button>
                    <button
                      type="button"
                      onClick={() => handleUpload("facebook")}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#08E8F8] px-3.5 py-2 text-xs font-extrabold text-[#0B111E] hover:bg-[#47F0FF]"
                    >
                      <UploadCloud className="h-3.5 w-3.5" /> Upload FB
                    </button>
                    <button
                      type="button"
                      onClick={() => handleUpload("instagram")}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-pink-500 px-3.5 py-2 text-xs font-extrabold text-white hover:bg-pink-600"
                    >
                      <UploadCloud className="h-3.5 w-3.5" /> Upload IG
                    </button>
                  </div>
                </div>

                {clipsDraft.map((clip, idx) => {
                  const busy = detail.status === "running" || detail.status === "uploading";
                  const ro: RenderOpts = { ...DEFAULT_RENDER_OPTS, ...(clip.render_opts || {}) };
                  const ver = clip.rev || 1;
                  return (
                  <div
                    key={clip.id}
                    className="grid gap-5 rounded-3xl border border-white/10 bg-[#182235] p-5 md:grid-cols-12"
                  >
                    <div className="md:col-span-4">
                      <video
                        key={`${clip.id}-${ver}`}
                        controls
                        preload="metadata"
                        poster={clip.thumb ? `/api/jobs/${detail.id}/files/${clip.thumb}?v=${ver}` : undefined}
                        src={`/api/jobs/${detail.id}/files/${clip.file}?v=${ver}`}
                        className="aspect-[9/16] w-full rounded-2xl border border-white/10 bg-black object-cover"
                      />
                      <div className="mt-2.5 flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#94A3B8]">
                          {clip.id} &middot; {clip.duration}s {ver > 1 ? `· v${ver}` : ""}
                        </span>
                        <a
                          href={`/api/jobs/${detail.id}/files/${clip.file}?v=${ver}`}
                          download={clip.file}
                          className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-[#121926] px-2.5 py-1 text-xs font-semibold text-[#CBD5E1] hover:border-white/30"
                        >
                          <Download className="h-3.5 w-3.5" /> MP4
                        </a>
                      </div>
                    </div>

                    <div className="space-y-3 md:col-span-8">
                      {/* AI Improve Bar */}
                      <div className="rounded-2xl border border-[#FF8A00]/30 bg-[#121926]/80 p-3.5">
                        <p className="flex items-center gap-1.5 text-xs font-bold text-[#FFB347]">
                          <Sparkles className="h-3.5 w-3.5" /> Improve / Ubah dengan AI
                        </p>
                        <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                          <input
                            value={improvePrompts[clip.id] || ""}
                            onChange={(e) =>
                              setImprovePrompts((prev) => ({ ...prev, [clip.id]: e.target.value }))
                            }
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                handleImprove(clip);
                              }
                            }}
                            placeholder="Mis. buat headline lebih bikin penasaran, tambah cold open 2s, atau geser momen..."
                            disabled={busy}
                            className="flex-1 rounded-xl border border-white/15 bg-[#182235] px-3 py-2 text-xs text-[#F8FAFC] placeholder-[#64748B] focus:border-[#FF8A00] focus:outline-none disabled:opacity-50"
                          />
                          <button
                            type="button"
                            onClick={() => handleImprove(clip)}
                            disabled={busy || !(improvePrompts[clip.id] || "").trim()}
                            className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#FF8A00] px-4 py-2 text-xs font-extrabold text-[#0B111E] hover:bg-[#FFA033] disabled:opacity-50"
                          >
                            <Sparkles className="h-3.5 w-3.5" /> Improve AI
                          </button>
                        </div>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {QUICK_IMPROVE_CHIPS.map((chip) => (
                            <button
                              key={chip}
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                setImprovePrompts((prev) => ({ ...prev, [clip.id]: chip }))
                              }
                              className="rounded-full border border-white/10 bg-[#182235] px-2.5 py-1 text-[11px] font-semibold text-[#CBD5E1] hover:border-[#FF8A00]/60 hover:text-[#FFB347] disabled:opacity-50"
                            >
                              {chip}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <label className="text-xs font-semibold text-[#94A3B8]">Title Hook (YT Shorts)</label>
                        <input
                          value={clip.title_hook}
                          onChange={(e) => updateClipField(idx, "title_hook", e.target.value)}
                          className="mt-1 w-full rounded-xl border border-white/15 bg-[#121926] px-3.5 py-2 text-sm text-[#F8FAFC]"
                        />
                      </div>

                      <div>
                        <label className="text-xs font-semibold text-[#94A3B8]">Caption (TikTok / IG / FB)</label>
                        <textarea
                          rows={3}
                          value={clip.caption}
                          onChange={(e) => updateClipField(idx, "caption", e.target.value)}
                          className="mt-1 w-full rounded-xl border border-white/15 bg-[#121926] px-3.5 py-2 text-sm text-[#F8FAFC]"
                        />
                        {clip.platform_credits?.youtube && (
                          <p className="mt-1.5 rounded-lg border border-white/10 bg-[#121926]/80 px-2.5 py-1.5 text-[11px] text-[#94A3B8]">
                            <span className="font-bold text-[#3EEFFF]">Source otomatis:</span>{" "}
                            {clip.platform_credits.tiktok || clip.platform_credits.youtube}
                          </p>
                        )}
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <label className="text-xs font-semibold text-[#94A3B8]">Hashtags (pisah spasi · maks 5 total IG)</label>
                          <input
                            value={(clip.hashtags || []).join(" ")}
                            onChange={(e) =>
                              updateClipField(
                                idx,
                                "hashtags",
                                e.target.value.split(/\s+/).filter(Boolean)
                              )
                            }
                            className="mt-1 w-full rounded-xl border border-white/15 bg-[#121926] px-3.5 py-2 text-sm text-[#F8FAFC]"
                          />
                        </div>
                        <div>
                          <label className="text-xs font-semibold text-[#94A3B8]">Jadwal Tayang</label>
                          <input
                            value={clip.schedule}
                            onChange={(e) => updateClipField(idx, "schedule", e.target.value)}
                            className="mt-1 w-full rounded-xl border border-white/15 bg-[#121926] px-3.5 py-2 text-sm text-[#F8FAFC]"
                          />
                        </div>
                      </div>

                      {/* Manual Video Edit & Re-render */}
                      <details className="rounded-2xl border border-white/10 bg-[#121926]/60 p-3">
                        <summary className="flex cursor-pointer items-center gap-2 text-xs font-bold text-[#3EEFFF]">
                          <SlidersHorizontal className="h-3.5 w-3.5" />
                          Edit Video &amp; Re-render Manual
                        </summary>
                        <div className="mt-3 space-y-3">
                          <div className="grid gap-3 sm:grid-cols-3">
                            <div className="sm:col-span-2">
                              <label className="text-[11px] font-semibold text-[#94A3B8]">Headline Banner (2.6s)</label>
                              <input
                                value={clip.headline || ""}
                                onChange={(e) => updateClipField(idx, "headline", e.target.value)}
                                className="mt-1 w-full rounded-lg border border-white/15 bg-[#182235] px-3 py-1.5 text-xs text-[#F8FAFC]"
                              />
                            </div>
                            <div>
                              <label className="text-[11px] font-semibold text-[#94A3B8]">Layout</label>
                              <select
                                value={clip.layout || "face"}
                                onChange={(e) => updateClipField(idx, "layout", e.target.value)}
                                className="mt-1 w-full rounded-lg border border-white/15 bg-[#182235] px-2.5 py-1.5 text-xs text-[#F8FAFC]"
                              >
                                <option value="face">face</option>
                                <option value="split">split</option>
                                <option value="blur">blur</option>
                                <option value="center">center</option>
                              </select>
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                            <div>
                              <label className="text-[11px] font-semibold text-[#94A3B8]">Start (s)</label>
                              <input
                                type="number"
                                step="0.1"
                                value={clip.start ?? ""}
                                onChange={(e) =>
                                  updateClipField(idx, "start", e.target.value === "" ? undefined : Number(e.target.value))
                                }
                                className="mt-1 w-full rounded-lg border border-white/15 bg-[#182235] px-2.5 py-1.5 text-xs text-[#F8FAFC]"
                              />
                            </div>
                            <div>
                              <label className="text-[11px] font-semibold text-[#94A3B8]">End (s)</label>
                              <input
                                type="number"
                                step="0.1"
                                value={clip.end ?? ""}
                                onChange={(e) =>
                                  updateClipField(idx, "end", e.target.value === "" ? undefined : Number(e.target.value))
                                }
                                className="mt-1 w-full rounded-lg border border-white/15 bg-[#182235] px-2.5 py-1.5 text-xs text-[#F8FAFC]"
                              />
                            </div>
                            <div>
                              <label className="text-[11px] font-semibold text-[#94A3B8]">Cold Open S</label>
                              <input
                                type="number"
                                step="0.1"
                                value={clip.hook_start ?? ""}
                                onChange={(e) =>
                                  updateClipField(idx, "hook_start", e.target.value === "" ? null : Number(e.target.value))
                                }
                                placeholder="opsional"
                                className="mt-1 w-full rounded-lg border border-white/15 bg-[#182235] px-2.5 py-1.5 text-xs text-[#F8FAFC]"
                              />
                            </div>
                            <div>
                              <label className="text-[11px] font-semibold text-[#94A3B8]">Cold Open E</label>
                              <input
                                type="number"
                                step="0.1"
                                value={clip.hook_end ?? ""}
                                onChange={(e) =>
                                  updateClipField(idx, "hook_end", e.target.value === "" ? null : Number(e.target.value))
                                }
                                placeholder="opsional"
                                className="mt-1 w-full rounded-lg border border-white/15 bg-[#182235] px-2.5 py-1.5 text-xs text-[#F8FAFC]"
                              />
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-4 text-[11px] font-semibold text-[#CBD5E1]">
                            {(
                              [
                                ["jump_cut", "Jump-cut"],
                                ["punch_zoom", "Punch Zoom"],
                                ["audio_polish", "Audio Polish"],
                                ["progress_bar", "Progress Bar"],
                              ] as [keyof RenderOpts, string][]
                            ).map(([key, label]) => (
                              <label key={key} className="flex cursor-pointer items-center gap-1.5">
                                <input
                                  type="checkbox"
                                  checked={ro[key]}
                                  onChange={(e) => updateRenderOpt(idx, key, e.target.checked)}
                                  className="h-3.5 w-3.5 accent-[#08E8F8]"
                                />
                                {label}
                              </label>
                            ))}
                          </div>

                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleRerender(clip)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-[#08E8F8] px-4 py-2 text-xs font-extrabold text-[#0B111E] hover:bg-[#47F0FF] disabled:opacity-50"
                          >
                            <RotateCcw className="h-3.5 w-3.5" /> Re-render Klip Ini
                          </button>
                        </div>
                      </details>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {(() => {
                          const savedId = savedContentMap?.get(`${detail.id}:${clip.id}`);
                          return savedId ? (
                            <button
                              type="button"
                              onClick={() => onSavedContent?.(savedId)}
                              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-bold text-emerald-300 hover:bg-emerald-500/25"
                            >
                              <BookmarkCheck className="h-3.5 w-3.5" /> Tersimpan &middot; Buka di Content
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleSaveToContent(clip.id)}
                              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500/20 px-3.5 py-2 text-xs font-bold text-emerald-300 ring-1 ring-emerald-400/40 hover:bg-emerald-500/30"
                            >
                              <BookmarkPlus className="h-3.5 w-3.5" /> Simpan ke Content
                            </button>
                          );
                        })()}
                        <button
                          type="button"
                          onClick={() => setTtClip(clip)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-xs font-extrabold text-[#0B111E] hover:bg-slate-200"
                        >
                          <UploadCloud className="h-3.5 w-3.5" /> Publish TikTok
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCopyCaption(clip, "tiktok")}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#121926] px-3.5 py-2 text-xs font-bold text-[#F8FAFC] hover:border-[#08E8F8]"
                        >
                          {copiedId === `${clip.id}:tiktok` ? (
                            <Check className="h-3.5 w-3.5 text-emerald-400" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                          {copiedId === `${clip.id}:tiktok` ? "Tersalin" : "Copy TikTok"}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCopyCaption(clip, "instagram")}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#121926] px-3.5 py-2 text-xs font-bold text-[#F8FAFC] hover:border-pink-400"
                        >
                          {copiedId === `${clip.id}:instagram` ? (
                            <Check className="h-3.5 w-3.5 text-emerald-400" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                          {copiedId === `${clip.id}:instagram` ? "Tersalin" : "Copy IG"}
                        </button>
                      </div>
                    </div>
                  </div>
                  );
                })}
              </div>
            )}

            {/* Photo Posts (Single / Carousel) */}
            {((detail.photos && detail.photos.length > 0) ||
              (detail.photo_analysis && detail.photo_analysis.reason)) && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-bold text-[#F8FAFC]">
                    Konten Foto (Single / Carousel) ({(detail.photos || []).length})
                  </h4>
                  {detail.photo_analysis?.suitable === false && (
                    <button
                      type="button"
                      onClick={() => {
                        setPhotoMode("single");
                        setShowGenPhoto(true);
                      }}
                      className="rounded-xl border border-fuchsia-400/40 bg-fuchsia-500/15 px-3 py-1.5 text-xs font-bold text-fuchsia-200 hover:bg-fuchsia-500/25"
                    >
                      Tetap Generate Foto
                    </button>
                  )}
                </div>

                {detail.photo_analysis?.suitable === false &&
                  (!detail.photos || detail.photos.length === 0) && (
                    <div className="rounded-2xl border border-white/10 bg-[#182235] px-4 py-3 text-xs text-[#CBD5E1]">
                      <span className="font-bold text-amber-300">Konten foto di-skip otomatis:</span>{" "}
                      {detail.photo_analysis.reason}
                    </div>
                  )}

                {(detail.photos || []).map((ph) => {
                  const savedId = savedContentMap?.get(`${detail.id}:${ph.id}`);
                  return (
                    <PhotoEditorCard
                      key={ph.id}
                      photo={ph}
                      fileBaseUrl={`/api/jobs/${detail.id}/files`}
                      zipUrl={`/api/jobs/${detail.id}/photos/${ph.id}/download-zip`}
                      savedContentId={savedId}
                      onSaveToContent={() => handleSavePhotoToContent(ph.id)}
                      onOpenContent={(cid) => onSavedContent?.(cid)}
                      onRerender={(upd) => handleRerenderPhoto(ph.id, upd)}
                    />
                  );
                })}
              </div>
            )}

            {/* Live SSE Log Terminal */}
            <div className="rounded-3xl border border-white/10 bg-[#0D131E] p-4">
              <p className="mb-2 text-xs font-bold tracking-wider text-[#94A3B8] uppercase">
                Live Pipeline Log
              </p>
              <div ref={logBoxRef} className="max-h-64 overflow-y-auto rounded-xl bg-[#090D15] p-3 font-mono text-xs leading-relaxed">
                {logs.length === 0 ? (
                  <p className="text-[#64748B]">Menunggu log...</p>
                ) : (
                  logs.map((l) => (
                    <div
                      key={l.id}
                      className={
                        l.level === "error"
                          ? "text-red-400"
                          : l.level === "warn"
                          ? "text-amber-300"
                          : "text-slate-300"
                      }
                    >
                      <span className="text-slate-500">[{l.ts.slice(11, 19)}] </span>
                      {l.message}
                    </div>
                  ))
                )}
              </div>
            </div>
          </>
        )}
      </div>

      {detail && ttClip && (
        <TikTokPublishModal
          open={true}
          onClose={() => setTtClip(null)}
          niche={detail.niche}
          jobId={detail.id}
          clipId={ttClip.id}
          videoUrl={`/api/jobs/${detail.id}/files/${ttClip.file}?v=${ttClip.rev || 1}`}
          posterUrl={ttClip.thumb ? `/api/jobs/${detail.id}/files/${ttClip.thumb}?v=${ttClip.rev || 1}` : undefined}
          duration={ttClip.duration}
          defaultTitle={buildCopyText(
            ttClip.caption,
            ttClip.hashtags || [],
            ttClip.platform_credits?.tiktok || ttClip.platform_credits?.youtube || "",
            "#fyp"
          )}
          onPublished={(pid, st) => {
            setNotice(`TikTok Direct Post ${ttClip.id}: ${st} (publish_id=${pid})`);
            onRefresh();
          }}
        />
      )}
    </div>
  );
}
