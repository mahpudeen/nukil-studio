import { useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarClock,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  ImageDown,
  Loader2,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Send,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  XCircle,
} from "lucide-react";
import { api } from "../api";
import type { ClipMeta, ContentItem, ContentStatus, JobLog, PhotoPostMeta, PlatformTarget, RenderOpts } from "../types";
import { PhotoEditorCard } from "./PhotoEditorCard";
import { TikTokPublishModal } from "./TikTokPublishModal";
import { MobileVideoPlayer } from "./MobileVideoPlayer";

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

const STATUS_STYLE: Record<ContentStatus, string> = {
  saved: "bg-slate-500/20 text-slate-200 border-slate-400/30",
  scheduled: "bg-sky-500/20 text-sky-300 border-sky-400/40",
  publishing: "bg-indigo-500/20 text-indigo-300 border-indigo-400/40",
  published: "bg-emerald-500/20 text-emerald-300 border-emerald-400/40",
  failed: "bg-red-500/20 text-red-300 border-red-400/40",
};

function defaultScheduleInput(existingIso?: string): string {
  if (existingIso) {
    // Expect "YYYY-MM-DDTHH:MM:SS+07:00"
    const m = existingIso.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
    if (m) return `${m[1]}T${m[2]}`;
  }
  const d = new Date(Date.now() + 2 * 3600 * 1000);
  const wibMs = d.getTime() + 7 * 3600 * 1000;
  const wib = new Date(wibMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${wib.getUTCFullYear()}-${pad(wib.getUTCMonth() + 1)}-${pad(wib.getUTCDate())}T${pad(wib.getUTCHours())}:00`;
}

function formatWibShort(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return iso;
  return `${m[3]}/${m[2]} ${m[4]}:${m[5]} WIB`;
}

function buildCopyText(
  caption: string,
  hashtagsText: string,
  creditLine: string,
  platformTag: string
): string {
  const body = (caption || "").trim();
  const hasSc = body.toLowerCase().includes("sc:");
  const drop = new Set(["#fyp", "#shorts", "#reels", "#foryou", "#viral"]);
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const raw of (hashtagsText || "").split(/\s+/)) {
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
  return [body, !hasSc && creditLine ? creditLine : "", capped.join(" ")].filter(Boolean).join("\n\n");
}

interface Props {
  contents: ContentItem[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onRefresh: () => void;
  onGoSchedule: () => void;
  onGoPublished?: (id?: string) => void;
  isReviewer?: boolean;
}

export function ContentTab({
  contents,
  selectedId,
  onSelect,
  onRefresh,
  onGoSchedule,
  onGoPublished,
  isReviewer = false,
}: Props) {
  const [nicheFilter, setNicheFilter] = useState<"all" | "podcast" | "gaming">("all");
  const [statusFilter, setStatusFilter] = useState<"all" | ContentStatus>("all");
  const [search, setSearch] = useState("");
  const [detail, setDetail] = useState<ContentItem | null>(null);
  const [logs, setLogs] = useState<JobLog[]>([]);

  const [titleHook, setTitleHook] = useState("");
  const [altTitleHook, setAltTitleHook] = useState("");
  const [pinnedComment, setPinnedComment] = useState("");
  const [hooksBusy, setHooksBusy] = useState(false);
  const [caption, setCaption] = useState("");
  const [hashtagsText, setHashtagsText] = useState("");
  const [platforms, setPlatforms] = useState<PlatformTarget[]>(["youtube", "facebook"]);
  const [ttModalOpen, setTtModalOpen] = useState(false);
  const [scheduleInput, setScheduleInput] = useState(defaultScheduleInput());
  const [clipDraft, setClipDraft] = useState<ClipMeta | null>(null);
  const [improvePrompt, setImprovePrompt] = useState("");

  const [busyMsg, setBusyMsg] = useState("");
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState<"" | "youtube" | "facebook" | "instagram" | "tiktok" | "pin">("");
  const [guardWarning, setGuardWarning] = useState<{
    action: "schedule";
    reasons: string[];
    suggested_slot: string;
  } | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualUrls, setManualUrls] = useState<Record<string, string>>({});
  const [manualCleanup, setManualCleanup] = useState(true);
  const [manualBusy, setManualBusy] = useState(false);
  const [lastPublishedId, setLastPublishedId] = useState<string | null>(null);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [cleanupDays, setCleanupDays] = useState(7);
  const [cleanupPreviewCount, setCleanupPreviewCount] = useState<number | null>(null);
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const logBoxRef = useRef<HTMLDivElement | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return contents.filter((c) => {
      if (c.status === "published") return false;
      if (nicheFilter !== "all" && c.niche !== nicheFilter) return false;
      if (statusFilter !== "all" && c.status !== statusFilter) return false;
      if (q) {
        const hay = `${c.title_hook} ${c.headline} ${c.caption} ${c.creator_name} ${c.clip_id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [contents, nicheFilter, statusFilter, search]);

  useEffect(() => {
    if ((!selectedId || !contents.some((c) => c.id === selectedId)) && filtered.length > 0) {
      onSelect(filtered[0].id);
    } else if (selectedId && contents.length === 0) {
      onSelect(null);
    }
  }, [selectedId, contents, filtered, onSelect]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setLogs([]);
      return;
    }
    let active = true;
    api
      .getContent(selectedId)
      .then((item) => {
        if (!active) return;
        setDetail(item);
        setLogs(item.logs || []);
        setTitleHook(item.title_hook || "");
        setAltTitleHook(item.clip?.alt_title_hook || "");
        setPinnedComment(item.clip?.pinned_comment || "");
        setCaption(item.caption || "");
        setGuardWarning(null);
        setHashtagsText((item.hashtags || []).join(" "));
        setPlatforms(item.platforms?.length ? item.platforms : ["youtube", "facebook"]);
        setScheduleInput(defaultScheduleInput(item.scheduled_at));
        setClipDraft(item.clip || null);
      })
      .catch(() => {
        if (active) setDetail(null);
      });
    return () => {
      active = false;
    };
  }, [selectedId]);

  // Keep status/rev fresh when parent polls or background task finishes
  useEffect(() => {
    if (!selectedId) return;
    const match = contents.find((c) => c.id === selectedId);
    if (!match) return;
    setDetail((prev) => {
      if (!prev) return match;
      const revChanged = (match.clip?.rev || 1) !== (prev.clip?.rev || 1);
      if (revChanged) {
        setTitleHook(match.title_hook || "");
        setCaption(match.caption || "");
        setHashtagsText((match.hashtags || []).join(" "));
        setClipDraft(match.clip || null);
      }
      return { ...prev, ...match, logs: prev.logs };
    });
  }, [contents, selectedId]);

  // Stream live SSE logs from parent job
  useEffect(() => {
    if (!detail?.job_id) return;
    let active = true;
    const es = new EventSource(`/api/jobs/${detail.job_id}/events`);
    es.addEventListener("status", (ev) => {
      const updatedJob = JSON.parse((ev as MessageEvent).data) as { status?: string };
      if (!active) return;
      setDetail((prev) => (prev ? { ...prev, job_status: updatedJob.status } : prev));
      if (updatedJob.status === "review" || updatedJob.status === "done") {
        api.getContent(detail.id).then((fresh) => {
          if (!active) return;
          setDetail(fresh);
          setTitleHook(fresh.title_hook || "");
          setCaption(fresh.caption || "");
          setHashtagsText((fresh.hashtags || []).join(" "));
          setClipDraft(fresh.clip || null);
          onRefresh();
        }).catch(() => {});
      }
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
  }, [detail?.job_id, detail?.id]);

  useEffect(() => {
    const el = logBoxRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logs.length]);

  function togglePlatform(p: PlatformTarget) {
    setPlatforms((prev) => {
      if (prev.includes(p)) {
        return prev.length > 1 ? prev.filter((x) => x !== p) : prev;
      }
      return [...prev, p];
    });
  }

  function updateClipDraft<K extends keyof ClipMeta>(key: K, val: ClipMeta[K]) {
    setClipDraft((prev) => (prev ? { ...prev, [key]: val } : prev));
  }

  function updateRenderOpt(key: keyof RenderOpts, val: boolean) {
    setClipDraft((prev) =>
      prev
        ? {
            ...prev,
            render_opts: { ...DEFAULT_RENDER_OPTS, ...(prev.render_opts || {}), [key]: val },
          }
        : prev
    );
  }

  async function handleSaveMeta() {
    if (!detail) return;
    setSaving(true);
    setBusyMsg("");
    try {
      const updated = await api.updateContent(detail.id, {
        title_hook: titleHook,
        alt_title_hook: altTitleHook,
        pinned_comment: pinnedComment,
        caption,
        hashtags: hashtagsText.split(/\s+/).filter(Boolean),
        headline: clipDraft?.headline ?? detail.headline,
        platforms,
      });
      setDetail((prev) => ({ ...(prev || updated), ...updated }));
      setBusyMsg("Metadata tersimpan & disinkronkan ke meta.json.");
      onRefresh();
    } catch (err) {
      setBusyMsg(err instanceof Error ? err.message : "Gagal menyimpan metadata");
    } finally {
      setSaving(false);
    }
  }

  async function handleGenerateHooks() {
    if (!detail) return;
    setHooksBusy(true);
    setBusyMsg("");
    try {
      const res = await api.generateContentHooks(detail.id);
      const upd = res.content;
      setDetail((prev) => ({ ...(prev || upd), ...upd }));
      setAltTitleHook(upd.clip?.alt_title_hook || "");
      setPinnedComment(upd.clip?.pinned_comment || "");
      setBusyMsg(`A/B Hook & Pin Comment dibuat via ${res.model} (${res.tokens} token).`);
      onRefresh();
    } catch (err) {
      setBusyMsg(err instanceof Error ? err.message : "Gagal membuat A/B hook");
    } finally {
      setHooksBusy(false);
    }
  }

  function _tryParseGuard(err: unknown): { reasons: string[]; suggested_slot: string } | null {
    const msg = err instanceof Error ? err.message : "";
    if (!msg.startsWith("{")) return null;
    try {
      const obj = JSON.parse(msg);
      if (obj?.code === "publish_guard" && Array.isArray(obj.reasons)) {
        return { reasons: obj.reasons, suggested_slot: String(obj.suggested_slot || "") };
      }
    } catch {
      /* ignore */
    }
    return null;
  }

  async function handleSchedule(force = false, overrideSlot?: string) {
    if (!detail) return;
    const slot = overrideSlot || scheduleInput;
    setBusyMsg("");
    setGuardWarning(null);
    try {
      const updated = await api.scheduleContent(detail.id, slot, platforms, force);
      setDetail((prev) => ({ ...(prev || updated), ...updated }));
      setBusyMsg(`Terjadwal pada ${formatWibShort(updated.scheduled_at)}.`);
      onRefresh();
    } catch (err) {
      const g = _tryParseGuard(err);
      if (g) {
        setGuardWarning({ action: "schedule", ...g });
      } else {
        setBusyMsg(err instanceof Error ? err.message : "Gagal menjadwalkan content");
      }
    }
  }

  async function handleUnschedule() {
    if (!detail) return;
    setBusyMsg("");
    try {
      const updated = await api.unscheduleContent(detail.id);
      setDetail((prev) => ({ ...(prev || updated), ...updated }));
      setBusyMsg("Jadwal dibatalkan, status kembali ke Saved.");
      onRefresh();
    } catch (err) {
      setBusyMsg(err instanceof Error ? err.message : "Gagal membatalkan jadwal");
    }
  }

  async function handleImprove() {
    if (!detail || !improvePrompt.trim()) return;
    setBusyMsg("");
    try {
      await api.improveContent(detail.id, improvePrompt.trim());
      setBusyMsg(`AI sedang merevisi ${detail.clip_id}... pantau di Log.`);
      setImprovePrompt("");
      setDetail((prev) => (prev ? { ...prev, job_status: "running" } : prev));
    } catch (err) {
      setBusyMsg(err instanceof Error ? err.message : "Gagal memulai AI improve");
    }
  }

  async function handleRerender() {
    if (!detail || !clipDraft) return;
    setBusyMsg("");
    try {
      await api.rerenderContent(detail.id, {
        ...clipDraft,
        title_hook: titleHook,
        caption,
        hashtags: hashtagsText.split(/\s+/).filter(Boolean),
      });
      setBusyMsg(`Re-render ${detail.clip_id} dimulai... pantau di Log.`);
      setDetail((prev) => (prev ? { ...prev, job_status: "running" } : prev));
    } catch (err) {
      setBusyMsg(err instanceof Error ? err.message : "Gagal memulai re-render");
    }
  }

  async function handleDelete() {
    if (!detail) return;
    try {
      await api.deleteContent(detail.id);
      setDetail(null);
      onSelect(null);
      onRefresh();
    } catch (err) {
      setBusyMsg(err instanceof Error ? err.message : "Gagal menghapus content");
    }
  }

  async function handleCopyCaption(target: "youtube" | "facebook" | "instagram" | "tiktok") {
    const credit =
      detail?.platform_credits?.[target] || detail?.platform_credits?.youtube || "";
    const isPhotoItem = detail?.media_type === "photo" || detail?.media_type === "carousel";
    const tag = isPhotoItem
      ? target === "tiktok"
        ? "#fyp"
        : ""
      : target === "tiktok"
      ? "#fyp"
      : target === "youtube"
      ? "#shorts"
      : "#reels";
    const bodyTxt = buildCopyText(caption, hashtagsText, credit, tag);
    const txt =
      target === "youtube" && titleHook.trim()
        ? `${titleHook.trim()}\n\n${bodyTxt}`
        : bodyTxt;
    await navigator.clipboard.writeText(txt);
    setCopied(target);
    setTimeout(() => setCopied(""), 1800);
  }

  async function handleRerenderContentPhoto(updated: PhotoPostMeta) {
    if (!detail) return;
    const res = await api.rerenderContentPhoto(detail.id, updated);
    if (res.content) {
      setDetail((prev) => (prev ? { ...prev, ...res.content, logs: prev.logs } : res.content));
      setClipDraft(res.content.clip || null);
    }
    onRefresh();
  }

  async function handleMarkManualPublished() {
    if (!detail) return;
    if (platforms.length === 0) {
      setBusyMsg("Pilih minimal 1 platform untuk Publish Manual.");
      return;
    }
    setManualBusy(true);
    setBusyMsg("");
    try {
      const res = await api.markContentManualPublished(detail.id, {
        platforms,
        urls: manualUrls,
        cleanup_raw: manualCleanup,
      });
      setDetail((prev) => (prev ? { ...prev, ...res.content } : res.content));
      setManualOpen(false);
      setManualUrls({});
      const freedText = res.freed_mb > 0 ? ` · cleanup ${res.freed_mb} MB` : "";
      const prunedText = res.job_pruned ? " · job selesai ikut dibersihkan" : "";
      setLastPublishedId(detail.id);
      setBusyMsg(
        `Konten dipindah ke tab Published (${platforms.map((p) => p.toUpperCase()).join(", ")})${freedText}${prunedText}.`
      );
      onRefresh();
    } catch (err) {
      setBusyMsg(err instanceof Error ? err.message : "Gagal menandai Publish Manual.");
    } finally {
      setManualBusy(false);
    }
  }

  async function loadCleanupPreview(days: number) {
    setCleanupBusy(true);
    try {
      const res = await api.cleanupStaleContents({
        older_than_days: days,
        niche: nicheFilter === "all" ? "" : nicheFilter,
        dry_run: true,
      });
      setCleanupPreviewCount(res.matched_count ?? 0);
    } catch (err) {
      setBusyMsg(err instanceof Error ? err.message : "Gagal mengecek stok lama");
    } finally {
      setCleanupBusy(false);
    }
  }

  async function handleRunCleanup() {
    setCleanupBusy(true);
    setBusyMsg("");
    try {
      const res = await api.cleanupStaleContents({
        older_than_days: cleanupDays,
        niche: nicheFilter === "all" ? "" : nicheFilter,
        dry_run: false,
      });
      setBusyMsg(
        `Stok dibersihkan: ${res.deleted_count ?? 0} konten dihapus · hemat ${res.freed_mb ?? 0} MB.`
      );
      setCleanupOpen(false);
      setCleanupPreviewCount(null);
      onRefresh();
    } catch (err) {
      setBusyMsg(err instanceof Error ? err.message : "Gagal membersihkan stok lama");
    } finally {
      setCleanupBusy(false);
    }
  }

  const ver = detail?.clip?.rev || 1;
  const isJobBusy = detail?.job_status === "running" || detail?.job_status === "uploading";
  const isPublishing = detail?.status === "publishing";
  const ro: RenderOpts = { ...DEFAULT_RENDER_OPTS, ...(clipDraft?.render_opts || {}) };

  return (
    <div className="space-y-5">
      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-[#182235] p-3.5">
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <div className="relative w-full sm:w-auto">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari judul, kreator, caption..."
              className="w-full rounded-xl border border-white/15 bg-[#121926] py-1.5 pr-3 pl-8 text-xs text-[#F8FAFC] placeholder-[#64748B] sm:w-56"
            />
          </div>

          <select
            value={nicheFilter}
            onChange={(e) => setNicheFilter(e.target.value as "all" | "podcast" | "gaming")}
            className="flex-1 rounded-xl border border-white/15 bg-[#121926] px-3 py-1.5 text-xs font-bold text-[#F8FAFC] sm:flex-none"
          >
            <option value="all">Semua Niche</option>
            <option value="podcast">Podcast</option>
            <option value="gaming">Gaming</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as "all" | ContentStatus)}
            className="flex-1 rounded-xl border border-white/15 bg-[#121926] px-3 py-1.5 text-xs font-bold text-[#F8FAFC] sm:flex-none"
          >
            <option value="all">Semua Status</option>
            <option value="saved">Saved</option>
            <option value="scheduled">Scheduled</option>
            <option value="publishing">Publishing</option>
            <option value="failed">Failed</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              const next = !cleanupOpen;
              setCleanupOpen(next);
              if (next) loadCleanupPreview(cleanupDays);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-1.5 text-xs font-bold text-rose-200 hover:bg-rose-500/20"
          >
            <Trash2 className="h-3.5 w-3.5" /> Bersihkan Stok
          </button>
          <button
            type="button"
            onClick={onGoSchedule}
            className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/35 bg-sky-500/10 px-3 py-1.5 text-xs font-bold text-sky-300 hover:bg-sky-500/20"
          >
            <CalendarClock className="h-3.5 w-3.5" /> Lihat Schedule
          </button>
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#121926] px-3 py-1.5 text-xs font-semibold text-[#CBD5E1] hover:border-white/30"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>
      </div>

      {cleanupOpen && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-100">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="font-bold">Hapus stok Saved/Failed lebih lama dari:</span>
            <select
              value={cleanupDays}
              onChange={(e) => {
                const d = Number(e.target.value);
                setCleanupDays(d);
                loadCleanupPreview(d);
              }}
              className="rounded-lg border border-white/20 bg-[#121926] px-2.5 py-1 text-xs font-bold text-[#F8FAFC]"
            >
              <option value={3}>3 hari</option>
              <option value={7}>7 hari</option>
              <option value={14}>14 hari</option>
            </select>
            <span className="text-[#CBD5E1]">
              {cleanupBusy
                ? "Menghitung..."
                : `${cleanupPreviewCount ?? 0} konten akan dihapus (Schedule & Published aman).`}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={cleanupBusy || !cleanupPreviewCount}
              onClick={handleRunCleanup}
              className="rounded-xl bg-rose-500 px-3.5 py-1.5 font-extrabold text-white hover:bg-rose-400 disabled:opacity-50"
            >
              Hapus Sekarang
            </button>
            <button
              type="button"
              onClick={() => setCleanupOpen(false)}
              className="rounded-xl border border-white/20 px-3 py-1.5 font-semibold text-[#CBD5E1] hover:text-white"
            >
              Batal
            </button>
          </div>
        </div>
      )}

      {/* Main 2-column Workspace */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left List */}
        <div className="max-h-64 space-y-2.5 overflow-y-auto pr-1 lg:col-span-4 lg:max-h-none lg:overflow-visible lg:pr-0">
          {filtered.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/15 bg-[#182235]/50 p-6 text-center text-sm text-[#94A3B8]">
              Belum ada content tersimpan. Simpan klip dari tab <strong>Jobs</strong>.
            </div>
          ) : (
            filtered.map((item) => {
              const active = item.id === selectedId;
              const iv = item.clip?.rev || 1;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelect(item.id)}
                  className={`flex w-full gap-3 rounded-2xl border p-3 text-left transition ${
                    active ? "border-[#08E8F8] bg-[#182235]" : "border-white/10 bg-[#182235]/60 hover:border-white/25"
                  }`}
                >
                  {item.thumb ? (
                    <img
                      src={`/api/contents/${item.id}/files/${item.thumb}?v=${iv}`}
                      alt={item.title_hook}
                      className="h-20 w-12 shrink-0 rounded-lg border border-white/10 bg-black object-cover"
                    />
                  ) : (
                    <div className="flex h-20 w-12 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-[#121926] text-[10px] font-bold text-[#64748B]">
                      9:16
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${STATUS_STYLE[item.status]}`}
                      >
                        {item.status}
                      </span>
                      {item.media_type === "carousel" ? (
                        <span className="rounded-full bg-fuchsia-500/20 px-1.5 py-0.5 text-[9px] font-extrabold text-fuchsia-200 uppercase">
                          CAROUSEL
                        </span>
                      ) : item.media_type === "photo" ? (
                        <span className="rounded-full bg-violet-500/20 px-1.5 py-0.5 text-[9px] font-extrabold text-violet-200 uppercase">
                          PHOTO
                        </span>
                      ) : null}
                      <span
                        className="text-[10px] font-extrabold uppercase"
                        style={{ color: item.niche === "podcast" ? "#FFA940" : "#3EEFFF" }}
                      >
                        {item.niche}
                      </span>
                    </div>
                    <p className="mt-1.5 line-clamp-2 text-xs font-bold text-[#F8FAFC]">
                      {item.title_hook || item.headline || item.clip_id}
                    </p>
                    <p className="mt-1 text-[11px] text-[#94A3B8]">
                      {item.media_type === "carousel"
                        ? `${item.clip?.files?.length || item.clip?.slides?.length || 1} slide`
                        : item.media_type === "photo"
                        ? "1 foto"
                        : `${item.duration}s`}{" "}
                      {iv > 1 ? `· v${iv}` : ""}
                      {item.status === "scheduled" && item.scheduled_at
                        ? ` · ${formatWibShort(item.scheduled_at)}`
                        : ""}
                    </p>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Right Detail Workspace */}
        <div className="space-y-5 lg:col-span-8">
          {!detail ? (
            <div className="rounded-3xl border border-dashed border-white/15 bg-[#182235]/40 p-10 text-center text-sm text-[#94A3B8]">
              Pilih salah satu content untuk preview, publish, jadwalkan, atau improve video.
            </div>
          ) : (
            <>
              {busyMsg && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#08E8F8]/35 bg-[#08E8F8]/10 px-4 py-2.5 text-xs text-[#3EEFFF]">
                  <span>{busyMsg}</span>
                  {lastPublishedId && onGoPublished && (
                    <button
                      type="button"
                      onClick={() => onGoPublished(lastPublishedId)}
                      className="rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-bold text-emerald-300 hover:bg-emerald-500/25"
                    >
                      Lihat di Published &rarr;
                    </button>
                  )}
                </div>
              )}

              {detail.error && (
                <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-2.5 text-xs text-red-200">
                  {detail.error}
                </div>
              )}

              {/* Preview + Publish / Schedule Card */}
              <div className="grid gap-5 rounded-3xl border border-white/10 bg-[#182235] p-4 sm:p-5 md:grid-cols-12">
                <div className="md:col-span-4">
                  {detail.media_type === "photo" || detail.media_type === "carousel" ? (
                    <>
                      <img
                        key={`${detail.id}-${ver}`}
                        src={`/api/contents/${detail.id}/files/${detail.file}?v=${ver}`}
                        alt={detail.title_hook}
                        className="mx-auto aspect-[4/5] w-full max-w-[280px] rounded-2xl border border-white/10 bg-black object-cover sm:max-w-full"
                      />
                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#94A3B8]">
                          {detail.clip_id} &middot;{" "}
                          {detail.media_type === "carousel"
                            ? `${detail.clip?.files?.length || 1} slide`
                            : "1 foto"}{" "}
                          {ver > 1 ? `· v${ver}` : ""}
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <a
                            href={`/api/contents/${detail.id}/files/${detail.file}?v=${ver}&download=1`}
                            download={detail.file}
                            className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-[#121926] px-2.5 py-1 text-xs font-semibold text-[#CBD5E1] hover:border-white/30"
                          >
                            <Download className="h-3.5 w-3.5" /> JPG
                          </a>
                          {detail.media_type === "carousel" && (
                            <a
                              href={`/api/contents/${detail.id}/download-zip`}
                              className="inline-flex items-center gap-1 rounded-lg border border-fuchsia-400/40 bg-fuchsia-500/15 px-2.5 py-1 text-xs font-bold text-fuchsia-200 hover:bg-fuchsia-500/25"
                            >
                              <Download className="h-3.5 w-3.5" /> ZIP
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={handleDelete}
                            disabled={isPublishing}
                            className="inline-flex items-center gap-1 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1 text-xs font-semibold text-red-200 hover:bg-red-500/20 disabled:opacity-50"
                            title="Hapus dari Content"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </>
                  ) : (
                    <>
                      <MobileVideoPlayer
                        key={`${detail.id}-${ver}`}
                        poster={detail.thumb ? `/api/contents/${detail.id}/files/${detail.thumb}?v=${ver}` : undefined}
                        src={`/api/contents/${detail.id}/files/${detail.file}?v=${ver}`}
                      />
                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#94A3B8]">
                          {detail.clip_id} &middot; {detail.duration}s {ver > 1 ? `· v${ver}` : ""}
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <a
                            href={`/api/contents/${detail.id}/files/${detail.file}?v=${ver}&download=1`}
                            download={detail.file}
                            className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-[#121926] px-2.5 py-1 text-xs font-semibold text-[#CBD5E1] hover:border-white/30"
                          >
                            <Download className="h-3.5 w-3.5" /> MP4
                          </a>
                          {detail.thumb && (
                            <a
                              href={`/api/contents/${detail.id}/files/${detail.thumb}?v=${ver}&download=1`}
                              download={`${detail.clip_id}_thumb.jpg`}
                              className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-[#121926] px-2.5 py-1 text-xs font-semibold text-[#CBD5E1] hover:border-[#FF8A00]/60"
                              title="Download thumbnail untuk YouTube Shorts"
                            >
                              <ImageDown className="h-3.5 w-3.5 text-[#FF8A00]" /> Thumb
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={handleDelete}
                            disabled={isPublishing}
                            className="inline-flex items-center gap-1 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1 text-xs font-semibold text-red-200 hover:bg-red-500/20 disabled:opacity-50"
                            title="Hapus dari Content"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>

                <div className="space-y-4 md:col-span-8">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase ${STATUS_STYLE[detail.status]}`}
                      >
                        {detail.status}
                      </span>
                      {detail.creator_name && (
                        <span className="ml-2 text-xs text-[#94A3B8]">Sc: {detail.creator_name}</span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleCopyCaption("youtube")}
                        className="inline-flex items-center gap-1 rounded-xl border border-white/15 bg-[#121926] px-2.5 py-1.5 text-[11px] font-bold text-[#F8FAFC] hover:border-rose-400"
                      >
                        {copied === "youtube" ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                        {copied === "youtube" ? "Tersalin" : "Copy YT"}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleCopyCaption("facebook")}
                        className="inline-flex items-center gap-1 rounded-xl border border-white/15 bg-[#121926] px-2.5 py-1.5 text-[11px] font-bold text-[#F8FAFC] hover:border-blue-400"
                      >
                        {copied === "facebook" ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                        {copied === "facebook" ? "Tersalin" : "Copy FB"}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleCopyCaption("instagram")}
                        className="inline-flex items-center gap-1 rounded-xl border border-white/15 bg-[#121926] px-2.5 py-1.5 text-[11px] font-bold text-[#F8FAFC] hover:border-pink-400"
                      >
                        {copied === "instagram" ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                        {copied === "instagram" ? "Tersalin" : "Copy IG"}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleCopyCaption("tiktok")}
                        className="inline-flex items-center gap-1 rounded-xl border border-white/15 bg-[#121926] px-2.5 py-1.5 text-[11px] font-bold text-[#F8FAFC] hover:border-[#08E8F8]"
                      >
                        {copied === "tiktok" ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                        {copied === "tiktok" ? "Tersalin" : "Copy TikTok"}
                      </button>
                    </div>
                  </div>

                  {/* Antrean Jadwal Upload (AGY / Manual) */}
                  <div className="space-y-3 rounded-2xl border border-[#08E8F8]/30 bg-[#121926] p-4">
                    <div>
                      <p className="text-xs font-bold tracking-wider text-[#3EEFFF] uppercase">
                        Antrean Jadwal Upload (AGY / Manual)
                      </p>
                      <p className="mt-0.5 text-[11px] text-[#94A3B8]">
                        Upload via API dinonaktifkan. Masukkan ke tab Schedule untuk upload via AGY Browser (Native Schedule) atau tandai Publish Manual.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-4 text-xs font-bold text-[#CBD5E1]">
                      {(() => {
                        const blockedSet = new Set(detail.blocked_platforms || []);
                        const isPhotoDetail =
                          detail.media_type === "photo" || detail.media_type === "carousel";
                        const ytBlocked = blockedSet.has("youtube");
                        return (
                          <>
                            {isPhotoDetail ? (
                              <span
                                className="flex items-center gap-1.5 text-[#64748B]"
                                title="YouTube Shorts hanya mendukung video MP4"
                              >
                                YouTube (video only)
                              </span>
                            ) : (
                              <label
                                className={`flex items-center gap-2 ${
                                  ytBlocked ? "cursor-not-allowed text-rose-300/80" : "cursor-pointer"
                                }`}
                                title={ytBlocked ? "Diblokir oleh aturan kreator/copyright" : undefined}
                              >
                                <input
                                  type="checkbox"
                                  disabled={ytBlocked}
                                  checked={!ytBlocked && platforms.includes("youtube")}
                                  onChange={() => togglePlatform("youtube")}
                                  className="h-4 w-4 accent-[#FF8A00]"
                                />
                                <span className={ytBlocked ? "line-through" : ""}>YouTube Shorts</span>
                                {ytBlocked && (
                                  <span className="rounded border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-200">
                                    Diblokir
                                  </span>
                                )}
                              </label>
                            )}
                            {(
                              [
                                [
                                  "facebook",
                                  isPhotoDetail ? "Facebook Photo" : "Facebook Reels",
                                  "accent-[#08E8F8]",
                                ],
                                [
                                  "instagram",
                                  detail.media_type === "carousel"
                                    ? "Instagram Carousel"
                                    : detail.media_type === "photo"
                                    ? "Instagram Photo"
                                    : "Instagram Reels",
                                  "accent-pink-500",
                                ],
                                ["tiktok", "TikTok", "accent-white"],
                              ] as const
                            ).map(([pk, label, acc]) => {
                              const b = blockedSet.has(pk);
                              return (
                                <label
                                  key={pk}
                                  className={`flex items-center gap-2 ${
                                    b ? "cursor-not-allowed text-rose-300/80" : "cursor-pointer"
                                  }`}
                                  title={b ? "Diblokir oleh aturan kreator/copyright" : undefined}
                                >
                                  <input
                                    type="checkbox"
                                    disabled={b}
                                    checked={!b && platforms.includes(pk)}
                                    onChange={() => togglePlatform(pk)}
                                    className={`h-4 w-4 ${acc}`}
                                  />
                                  <span className={b ? "line-through" : ""}>{label}</span>
                                  {b && (
                                    <span className="rounded border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-200">
                                      Diblokir
                                    </span>
                                  )}
                                </label>
                              );
                            })}
                          </>
                        );
                      })()}
                    </div>

                    <div className="flex flex-wrap items-end gap-2.5">
                      <div className="w-full min-w-0 flex-1 sm:min-w-[190px]">
                        <label className="text-[11px] font-semibold text-[#94A3B8]">
                          Waktu Jadwal (WIB)
                        </label>
                        <input
                          type="datetime-local"
                          value={scheduleInput}
                          onChange={(e) => setScheduleInput(e.target.value)}
                          className="mt-1 w-full rounded-xl border border-white/15 bg-[#182235] px-3 py-2 text-xs text-[#F8FAFC]"
                        />
                      </div>

                      <button
                        type="button"
                        onClick={() => handleSchedule(false)}
                        disabled={isPublishing || isJobBusy}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#08E8F8] px-4 py-2 text-xs font-extrabold text-[#0B111E] hover:bg-[#47F0FF] disabled:opacity-50"
                      >
                        <CalendarClock className="h-3.5 w-3.5" />
                        {detail.status === "scheduled" ? "Update Jadwal" : "Jadwalkan Upload (AGY)"}
                      </button>

                      {detail.media_type !== "photo" && detail.media_type !== "carousel" && (
                        <button
                          type="button"
                          onClick={() => setTtModalOpen(true)}
                          disabled={isJobBusy}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-white px-4 py-2 text-xs font-extrabold text-[#0B111E] hover:bg-slate-200 disabled:opacity-50"
                        >
                          <Send className="h-3.5 w-3.5" />
                          Publish TikTok (Direct Post)
                        </button>
                      )}

                      {!isReviewer && (
                        <button
                          type="button"
                          onClick={() => setManualOpen((v) => !v)}
                          disabled={isPublishing || isJobBusy}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-extrabold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Publish Manual
                        </button>
                      )}

                      {detail.status === "scheduled" && (
                        <button
                          type="button"
                          onClick={handleUnschedule}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#182235] px-3 py-2 text-xs font-semibold text-[#CBD5E1] hover:border-amber-400/50"
                        >
                          <XCircle className="h-3.5 w-3.5" /> Batalkan Jadwal
                        </button>
                      )}
                    </div>

                    {guardWarning && (
                      <div className="space-y-2 rounded-xl border border-amber-400/40 bg-amber-500/10 p-3 text-xs text-amber-200">
                        <p className="font-bold">Peringatan Guard Anti-Duplikat / Jarak Upload</p>
                        <ul className="list-disc space-y-0.5 pl-4 text-[11px]">
                          {guardWarning.reasons.map((r, i) => (
                            <li key={i}>{r}</li>
                          ))}
                        </ul>
                        <div className="flex flex-wrap gap-2 pt-1">
                          {guardWarning.suggested_slot && (
                            <button
                              type="button"
                              onClick={() => {
                                setScheduleInput(guardWarning.suggested_slot);
                                handleSchedule(false, guardWarning.suggested_slot);
                              }}
                              className="rounded-lg bg-[#08E8F8] px-3 py-1 text-[11px] font-extrabold text-[#0B111E]"
                            >
                              Pakai Slot Aman ({guardWarning.suggested_slot.replace("T", " ")} WIB)
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleSchedule(true)}
                            className="rounded-lg border border-amber-300/50 bg-amber-500/20 px-3 py-1 text-[11px] font-bold text-amber-100"
                          >
                            Tetap Lanjutkan (Force)
                          </button>
                        </div>
                      </div>
                    )}

                    {manualOpen && !isReviewer && (
                      <div className="space-y-3 rounded-xl border border-emerald-400/30 bg-[#182235] p-3.5 text-xs">
                        <p className="font-bold text-emerald-300">
                          Tandai Sudah Upload Manual ({platforms.map((p) => p.toUpperCase()).join(", ") || "pilih platform"})
                        </p>
                        <div className="grid gap-2 sm:grid-cols-2">
                          {platforms.map((plat) => (
                            <div key={plat}>
                              <label className="text-[10px] font-bold text-[#94A3B8] uppercase">
                                URL {plat} (opsional)
                              </label>
                              <input
                                value={manualUrls[plat] || ""}
                                onChange={(e) =>
                                  setManualUrls((prev) => ({ ...prev, [plat]: e.target.value }))
                                }
                                placeholder={`Tempel link ${plat} untuk analisa...`}
                                className="mt-1 w-full rounded-lg border border-white/15 bg-[#121926] px-2.5 py-1.5 text-xs text-[#F8FAFC] placeholder:text-[#64748B]"
                              />
                            </div>
                          ))}
                        </div>
                        <label className="flex cursor-pointer items-center gap-2 text-[11px] text-[#CBD5E1]">
                          <input
                            type="checkbox"
                            checked={manualCleanup}
                            onChange={(e) => setManualCleanup(e.target.checked)}
                            className="h-4 w-4 accent-emerald-400"
                          />
                          Hapus audio/raw bekas render (tetap simpan MP4, thumbnail &amp; caption)
                        </label>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={handleMarkManualPublished}
                            disabled={manualBusy || platforms.length === 0}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-400 px-3.5 py-1.5 text-xs font-extrabold text-[#0B111E] hover:bg-emerald-300 disabled:opacity-50"
                          >
                            {manualBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                            Simpan sebagai Publish Manual
                          </button>
                          <button
                            type="button"
                            onClick={() => setManualOpen(false)}
                            className="rounded-xl border border-white/15 px-3 py-1.5 text-xs font-semibold text-[#CBD5E1]"
                          >
                            Batal
                          </button>
                        </div>
                      </div>
                    )}

                    {Object.keys(detail.publish_results || {}).length > 0 && (
                      <div className="flex flex-wrap gap-2 pt-1">
                        {Object.entries(detail.publish_results).map(([plat, r]) => (
                          <span
                            key={plat}
                            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-bold ${
                              r.ok
                                ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300"
                                : "border-red-400/40 bg-red-500/15 text-red-300"
                            }`}
                          >
                            {plat.toUpperCase()}
                            {r.ok && r.method ? ` · ${r.method.toUpperCase()}` : ""}:{" "}
                            {r.ok ? "Terkirim" : "Gagal"}
                            {r.ok && r.url && (
                              <a
                                href={r.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center underline"
                              >
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            )}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* AI Improve Box */}
                  <div className="rounded-2xl border border-[#FF8A00]/30 bg-[#121926]/80 p-3.5">
                    <p className="flex items-center gap-1.5 text-xs font-bold text-[#FFB347]">
                      <Sparkles className="h-3.5 w-3.5" /> Improve / Ubah Video dengan AI
                    </p>
                    <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                      <input
                        value={improvePrompt}
                        onChange={(e) => setImprovePrompt(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleImprove();
                          }
                        }}
                        placeholder="Mis. buat headline lebih bikin penasaran, tambah cold open 2s..."
                        disabled={isJobBusy || isPublishing}
                        className="flex-1 rounded-xl border border-white/15 bg-[#182235] px-3 py-2 text-xs text-[#F8FAFC] placeholder-[#64748B] disabled:opacity-50"
                      />
                      <button
                        type="button"
                        onClick={handleImprove}
                        disabled={isJobBusy || isPublishing || !improvePrompt.trim()}
                        className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#FF8A00] px-4 py-2 text-xs font-extrabold text-[#0B111E] hover:bg-[#FFA033] disabled:opacity-50"
                      >
                        {isJobBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                        Improve AI
                      </button>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {QUICK_IMPROVE_CHIPS.map((chip) => (
                        <button
                          key={chip}
                          type="button"
                          disabled={isJobBusy || isPublishing}
                          onClick={() => setImprovePrompt(chip)}
                          className="rounded-full border border-white/10 bg-[#182235] px-2.5 py-1 text-[11px] font-semibold text-[#CBD5E1] hover:border-[#FF8A00]/60 hover:text-[#FFB347] disabled:opacity-50"
                        >
                          {chip}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              {/* Metadata Edit Form */}
              <div className="space-y-3 rounded-3xl border border-white/10 bg-[#182235] p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-extrabold text-[#F8FAFC]">Edit Metadata</h3>
                  <button
                    type="button"
                    onClick={handleSaveMeta}
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#08E8F8] px-4 py-2 text-xs font-extrabold text-[#0B111E] hover:bg-[#47F0FF] disabled:opacity-60"
                  >
                    {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                    Simpan Perubahan
                  </button>
                </div>

                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-xs font-semibold text-[#94A3B8]">Title Hook (YT Shorts — Opsi A)</label>
                    <button
                      type="button"
                      onClick={handleGenerateHooks}
                      disabled={hooksBusy}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#FF8A00]/40 bg-[#FF8A00]/10 px-2.5 py-1 text-[11px] font-bold text-[#FFB347] hover:bg-[#FF8A00]/20 disabled:opacity-50"
                    >
                      {hooksBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
                      Generate A/B &amp; Pin Comment
                    </button>
                  </div>
                  <input
                    value={titleHook}
                    onChange={(e) => setTitleHook(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-white/15 bg-[#121926] px-3.5 py-2 text-sm text-[#F8FAFC]"
                  />
                </div>

                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-xs font-semibold text-[#94A3B8]">Judul Alternatif (A/B Hook B)</label>
                    {altTitleHook.trim() && (
                      <button
                        type="button"
                        onClick={() => {
                          const prevA = titleHook;
                          setTitleHook(altTitleHook);
                          setAltTitleHook(prevA);
                        }}
                        className="text-[11px] font-bold text-[#08E8F8] hover:underline"
                      >
                        Swap ke Judul Utama
                      </button>
                    )}
                  </div>
                  <input
                    value={altTitleHook}
                    onChange={(e) => setAltTitleHook(e.target.value)}
                    placeholder="Alternatif judul B anti-spoiler..."
                    className="mt-1 w-full rounded-xl border border-white/15 bg-[#121926] px-3.5 py-2 text-sm text-[#F8FAFC]"
                  />
                </div>

                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-xs font-semibold text-[#94A3B8]">Pinned Comment (Pemicu Debat A vs B)</label>
                    {pinnedComment.trim() && (
                      <button
                        type="button"
                        onClick={async () => {
                          await navigator.clipboard.writeText(pinnedComment.trim());
                          setCopied("pin");
                          setTimeout(() => setCopied(""), 1800);
                        }}
                        className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-300 hover:underline"
                      >
                        {copied === "pin" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        {copied === "pin" ? "Tersalin" : "Copy Pin Comment"}
                      </button>
                    )}
                  </div>
                  <input
                    value={pinnedComment}
                    onChange={(e) => setPinnedComment(e.target.value)}
                    placeholder="Mis. Kalian tim A atau tim B? Tulis alasan di bawah!"
                    className="mt-1 w-full rounded-xl border border-white/15 bg-[#121926] px-3.5 py-2 text-sm text-[#F8FAFC]"
                  />
                </div>

                <div>
                  <label className="text-xs font-semibold text-[#94A3B8]">Caption (TikTok / IG / FB)</label>
                  <textarea
                    rows={3}
                    value={caption}
                    onChange={(e) => setCaption(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-white/15 bg-[#121926] px-3.5 py-2 text-sm text-[#F8FAFC]"
                  />
                  {detail.platform_credits?.youtube && (
                    <p className="mt-1.5 rounded-lg border border-white/10 bg-[#121926]/80 px-2.5 py-1.5 text-[11px] text-[#94A3B8]">
                      <span className="font-bold text-[#3EEFFF]">Source otomatis:</span>{" "}
                      {detail.platform_credits.tiktok || detail.platform_credits.youtube}
                    </p>
                  )}
                </div>

                <div>
                  <label className="text-xs font-semibold text-[#94A3B8]">Hashtags (pisah spasi · maks 5 total IG)</label>
                  <input
                    value={hashtagsText}
                    onChange={(e) => setHashtagsText(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-white/15 bg-[#121926] px-3.5 py-2 text-sm text-[#F8FAFC]"
                  />
                </div>

                {/* Manual Photo Slide Editor OR Video Edit & Re-render */}
                {detail.media_type === "photo" || detail.media_type === "carousel" ? (
                  <PhotoEditorCard
                    compact
                    photo={{
                      id: detail.clip_id,
                      media_type: detail.media_type,
                      mode: detail.media_type === "carousel" ? "carousel" : "single",
                      style: detail.clip?.style || detail.layout || "hot_take",
                      file: detail.file,
                      files: detail.clip?.files || [detail.file],
                      slides: detail.clip?.slides || [],
                      title_hook: titleHook,
                      caption,
                      hashtags: hashtagsText.split(/\s+/).filter(Boolean),
                      speaker: detail.clip?.speaker || detail.creator_name || "",
                      rev: detail.clip?.rev || 1,
                      platform_credits: detail.platform_credits,
                      reason: detail.clip?.reason,
                    }}
                    fileBaseUrl={`/api/contents/${detail.id}/files`}
                    zipUrl={`/api/contents/${detail.id}/download-zip`}
                    onRerender={handleRerenderContentPhoto}
                  />
                ) : clipDraft && (
                  <details className="rounded-2xl border border-white/10 bg-[#121926]/60 p-3.5">
                    <summary className="flex cursor-pointer items-center gap-2 text-xs font-bold text-[#3EEFFF]">
                      <SlidersHorizontal className="h-3.5 w-3.5" />
                      Edit Video &amp; Re-render Manual
                    </summary>
                    <div className="mt-3 space-y-3">
                      <div className="grid gap-3 sm:grid-cols-3">
                        <div className="sm:col-span-2">
                          <label className="text-[11px] font-semibold text-[#94A3B8]">Headline Banner (2.6s)</label>
                          <input
                            value={clipDraft.headline || ""}
                            onChange={(e) => updateClipDraft("headline", e.target.value)}
                            className="mt-1 w-full rounded-lg border border-white/15 bg-[#182235] px-3 py-1.5 text-xs text-[#F8FAFC]"
                          />
                        </div>
                        <div>
                          <label className="text-[11px] font-semibold text-[#94A3B8]">Layout</label>
                          <select
                            value={clipDraft.layout || "face"}
                            onChange={(e) => updateClipDraft("layout", e.target.value)}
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
                            value={clipDraft.start ?? ""}
                            onChange={(e) =>
                              updateClipDraft("start", e.target.value === "" ? undefined : Number(e.target.value))
                            }
                            className="mt-1 w-full rounded-lg border border-white/15 bg-[#182235] px-2.5 py-1.5 text-xs text-[#F8FAFC]"
                          />
                        </div>
                        <div>
                          <label className="text-[11px] font-semibold text-[#94A3B8]">End (s)</label>
                          <input
                            type="number"
                            step="0.1"
                            value={clipDraft.end ?? ""}
                            onChange={(e) =>
                              updateClipDraft("end", e.target.value === "" ? undefined : Number(e.target.value))
                            }
                            className="mt-1 w-full rounded-lg border border-white/15 bg-[#182235] px-2.5 py-1.5 text-xs text-[#F8FAFC]"
                          />
                        </div>
                        <div>
                          <label className="text-[11px] font-semibold text-[#94A3B8]">Cold Open S</label>
                          <input
                            type="number"
                            step="0.1"
                            value={clipDraft.hook_start ?? ""}
                            onChange={(e) =>
                              updateClipDraft("hook_start", e.target.value === "" ? null : Number(e.target.value))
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
                            value={clipDraft.hook_end ?? ""}
                            onChange={(e) =>
                              updateClipDraft("hook_end", e.target.value === "" ? null : Number(e.target.value))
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
                              onChange={(e) => updateRenderOpt(key, e.target.checked)}
                              className="h-3.5 w-3.5 accent-[#08E8F8]"
                            />
                            {label}
                          </label>
                        ))}
                      </div>

                      <button
                        type="button"
                        disabled={isJobBusy || isPublishing}
                        onClick={handleRerender}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#08E8F8] px-4 py-2 text-xs font-extrabold text-[#0B111E] hover:bg-[#47F0FF] disabled:opacity-50"
                      >
                        <RotateCcw className="h-3.5 w-3.5" /> Re-render Video
                      </button>
                    </div>
                  </details>
                )}
              </div>

              {/* Live Log */}
              <div className="rounded-3xl border border-white/10 bg-[#0D131E] p-4">
                <p className="mb-2 text-xs font-bold tracking-wider text-[#94A3B8] uppercase">
                  Log Aktivitas (Job {detail.job_id})
                </p>
                <div ref={logBoxRef} className="max-h-52 overflow-y-auto rounded-xl bg-[#090D15] p-3 font-mono text-xs leading-relaxed">
                  {logs.length === 0 ? (
                    <p className="text-[#64748B]">Belum ada log...</p>
                  ) : (
                    logs.slice(-100).map((l) => (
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
      </div>

      {detail && (
        <TikTokPublishModal
          open={ttModalOpen}
          onClose={() => setTtModalOpen(false)}
          niche={detail.niche}
          jobId={detail.job_id}
          clipId={detail.clip_id}
          contentId={detail.id}
          videoUrl={`/api/contents/${detail.id}/files/${detail.file}?v=${ver}`}
          posterUrl={detail.thumb ? `/api/contents/${detail.id}/files/${detail.thumb}?v=${ver}` : undefined}
          duration={detail.duration}
          defaultTitle={buildCopyText(
            caption,
            hashtagsText,
            detail.platform_credits?.tiktok || detail.platform_credits?.youtube || "",
            "#fyp"
          )}
          onPublished={(pid, st) => {
            setBusyMsg(`TikTok Direct Post: ${st} (publish_id=${pid})`);
            onRefresh();
          }}
        />
      )}
    </div>
  );
}
