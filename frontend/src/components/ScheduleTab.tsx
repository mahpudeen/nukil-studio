import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  ImageDown,
  Loader2,
  Pencil,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import { api } from "../api";
import type { ContentItem, PlatformTarget } from "../types";
import { MobileVideoPlayer } from "./MobileVideoPlayer";

const ALL_PLATFORMS: PlatformTarget[] = ["youtube", "facebook", "instagram", "tiktok"];

function platformLabel(p: string): string {
  if (p === "youtube") return "YT Shorts";
  if (p === "facebook") return "FB Reels";
  if (p === "instagram") return "IG Reels";
  if (p === "tiktok") return "TikTok";
  return p.toUpperCase();
}

function platformShort(p: string): string {
  if (p === "youtube") return "YT";
  if (p === "facebook") return "FB";
  if (p === "instagram") return "IG";
  if (p === "tiktok") return "TT";
  return p.toUpperCase();
}

function toDatetimeLocal(iso: string): string {
  const m = (iso || "").match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
  if (m) return `${m[1]}T${m[2]}`;
  const d = new Date(Date.now() + 2 * 3600 * 1000 + 7 * 3600 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:00`;
}

function formatWib(iso: string): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return (
    new Intl.DateTimeFormat("id-ID", {
      timeZone: "Asia/Jakarta",
      weekday: "short",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(d) + " WIB"
  );
}

function getWibDateKey(iso: string): string {
  if (!iso) return "9999-99-99";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10) || "9999-99-99";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || "00";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function formatWibDateHeader(dateKey: string): string {
  if (dateKey === "9999-99-99") return "Tanpa Tanggal";
  const d = new Date(`${dateKey}T12:00:00+07:00`);
  if (Number.isNaN(d.getTime())) return dateKey;
  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    weekday: "long",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(d);
}

function isOverdue(iso: string): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  return !Number.isNaN(t) && t < Date.now();
}

function buildCopyCaption(item: ContentItem, plat: PlatformTarget): string {
  const body = (item.caption || "").trim();
  const hasSc = body.toLowerCase().includes("sc:");
  const credits = item.platform_credits || {};
  const creditLine = credits[plat] || credits.youtube || "";
  const platTag =
    plat === "youtube" ? "#shorts" : plat === "tiktok" ? "#fyp" : "#reels";
  const drop = new Set(["#fyp", "#shorts", "#reels", "#foryou", "#viral"]);
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const raw of item.hashtags || []) {
    let t = String(raw || "").trim();
    if (!t) continue;
    if (!t.startsWith("#")) t = `#${t}`;
    const low = t.toLowerCase();
    if (drop.has(low) || seen.has(low)) continue;
    seen.add(low);
    tags.push(t);
  }
  const capped = tags.slice(0, 4);
  if (!capped.some((x) => x.toLowerCase() === platTag)) {
    capped.push(platTag);
  }
  return [body, !hasSc && creditLine ? creditLine : "", capped.join(" ")]
    .filter(Boolean)
    .join("\n\n");
}

interface Props {
  contents: ContentItem[];
  onRefresh: () => void;
  onOpenContent: (id: string) => void;
}

export function ScheduleTab({ contents, onRefresh, onOpenContent }: Props) {
  const [view, setView] = useState<"queue" | "history">("queue");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTime, setEditTime] = useState("");
  const [editPlatforms, setEditPlatforms] = useState<PlatformTarget[]>(["youtube", "facebook"]);

  const [manualId, setManualId] = useState<string | null>(null);
  const [manualPlatforms, setManualPlatforms] = useState<PlatformTarget[]>([]);
  const [manualUrls, setManualUrls] = useState<Record<string, string>>({});
  const [manualNote, setManualNote] = useState("");
  const [manualCleanup, setManualCleanup] = useState(true);
  const [manualBusy, setManualBusy] = useState(false);

  const [previewItem, setPreviewItem] = useState<ContentItem | null>(null);
  const [swapSlot, setSwapSlot] = useState<ContentItem | null>(null);
  const [swapTab, setSwapTab] = useState<"saved" | "published">("saved");
  const [swapSearch, setSwapSearch] = useState("");
  const [swapBusyId, setSwapBusyId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState("");

  const [notice, setNotice] = useState("");

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setPreviewItem(null);
        setSwapSlot(null);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const queueItems = useMemo(
    () =>
      contents
        .filter((c) => c.status === "scheduled" || c.status === "publishing")
        .sort((a, b) => (a.scheduled_at || "").localeCompare(b.scheduled_at || "")),
    [contents]
  );

  const queueGroups = useMemo(() => {
    const map = new Map<string, ContentItem[]>();
    for (const item of queueItems) {
      const k = getWibDateKey(item.scheduled_at);
      if (!map.has(k)) map.set(k, []);
      map.get(k)!.push(item);
    }
    return Array.from(map.entries()).map(([dateKey, list]) => ({
      dateKey,
      label: formatWibDateHeader(dateKey),
      items: list,
    }));
  }, [queueItems]);

  const historyItems = useMemo(
    () =>
      contents
        .filter((c) => c.status === "published" || c.status === "failed")
        .sort((a, b) =>
          (b.published_at || b.updated_at).localeCompare(a.published_at || a.updated_at)
        ),
    [contents]
  );

  const swapCandidates = useMemo(() => {
    if (!swapSlot) return [];
    const q = swapSearch.trim().toLowerCase();
    return contents
      .filter((c) => {
        if (c.id === swapSlot.id || c.niche !== swapSlot.niche) return false;
        if (swapTab === "saved") {
          if (c.status !== "saved" && c.status !== "failed") return false;
        } else {
          if (c.status !== "published") return false;
        }
        if (q) {
          const hay = `${c.title_hook} ${c.headline} ${c.creator_name} ${c.caption}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => (b.updated_at || b.created_at).localeCompare(a.updated_at || a.created_at));
  }, [contents, swapSlot, swapTab, swapSearch]);

  function openReschedule(item: ContentItem) {
    setManualId(null);
    setEditingId(item.id);
    setEditTime(toDatetimeLocal(item.scheduled_at));
    setEditPlatforms(item.platforms?.length ? item.platforms : ["youtube", "facebook"]);
    setNotice("");
  }

  function openManual(item: ContentItem) {
    setEditingId(null);
    setManualId(item.id);
    const targets = item.platforms?.length
      ? item.platforms
      : (["youtube", "facebook"] as PlatformTarget[]);
    const pending = targets.filter((p) => !item.publish_results?.[p]?.ok);
    setManualPlatforms(pending.length > 0 ? pending : targets);
    const urls: Record<string, string> = {};
    for (const p of ALL_PLATFORMS) {
      if (item.publish_results?.[p]?.url) urls[p] = item.publish_results[p].url || "";
    }
    setManualUrls(urls);
    setManualNote("");
    setManualCleanup(true);
    setNotice("");
  }

  function openSwap(item: ContentItem) {
    setSwapSlot(item);
    setSwapSearch("");
    const isYtOnly =
      item.niche === "gaming" &&
      item.platforms?.length === 1 &&
      item.platforms[0] === "youtube";
    setSwapTab(isYtOnly ? "published" : "saved");
  }

  function togglePlatform(p: PlatformTarget) {
    setEditPlatforms((prev) => {
      if (prev.includes(p)) return prev.length > 1 ? prev.filter((x) => x !== p) : prev;
      return [...prev, p];
    });
  }

  function toggleManualPlatform(p: PlatformTarget) {
    setManualPlatforms((prev) =>
      prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]
    );
  }

  async function handleCopyCaption(item: ContentItem, plat: PlatformTarget) {
    try {
      await navigator.clipboard.writeText(buildCopyCaption(item, plat));
      const key = `${item.id}:${plat}`;
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? "" : cur)), 1800);
    } catch {
      setNotice("Gagal menyalin caption ke clipboard.");
    }
  }

  async function handleSaveReschedule(id: string) {
    setNotice("");
    try {
      await api.scheduleContent(id, editTime, editPlatforms);
      setEditingId(null);
      setNotice("Jadwal berhasil diperbarui.");
      onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Gagal memperbarui jadwal");
    }
  }

  async function handleSwap(candidate: ContentItem) {
    if (!swapSlot) return;
    setSwapBusyId(candidate.id);
    setNotice("");
    try {
      await api.swapScheduleContent(swapSlot.id, candidate.id);
      setNotice(
        `Slot ditukar ke "${candidate.title_hook || candidate.headline || candidate.clip_id}". Konten lama dikembalikan ke status sebelumnya.`
      );
      setSwapSlot(null);
      onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Gagal menukar konten pada slot.");
    } finally {
      setSwapBusyId(null);
    }
  }

  async function handleMarkManual(item: ContentItem, partial: boolean) {
    if (manualPlatforms.length === 0) {
      setNotice("Pilih minimal 1 platform untuk ditandai.");
      return;
    }
    setManualBusy(true);
    setNotice("");
    try {
      const res = await api.markContentManualPublished(item.id, {
        platforms: manualPlatforms,
        urls: manualUrls,
        note: manualNote,
        cleanup_raw: partial ? false : manualCleanup,
        partial,
      });
      if (res.partial) {
        setNotice(
          `Progress tersimpan (${manualPlatforms.map((p) => p.toUpperCase()).join(", ")}). Sisa platform masih di antrean.`
        );
      } else {
        const freedNote = res.freed_mb > 0 ? ` · hemat ${res.freed_mb} MB` : "";
        setNotice(`Selesai! Konten dipindahkan ke tab Published${freedNote}.`);
        setManualId(null);
      }
      onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Gagal menyimpan status manual");
    } finally {
      setManualBusy(false);
    }
  }

  async function handleUnschedule(id: string) {
    setNotice("");
    try {
      await api.unscheduleContent(id);
      setNotice("Jadwal dibatalkan. Konten kembali ke status sebelumnya.");
      onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Gagal membatalkan jadwal");
    }
  }

  function renderCard(item: ContentItem) {
    const overdue = item.status === "scheduled" && isOverdue(item.scheduled_at);
    const isPublishing = item.status === "publishing";
    const iv = item.clip?.rev || 1;
    const isEditing = editingId === item.id;
    const isManualOpen = manualId === item.id;
    const isPhoto = item.media_type === "photo" || item.media_type === "carousel";
    const targets = item.platforms?.length
      ? item.platforms
      : (["youtube", "facebook"] as PlatformTarget[]);

    return (
      <div
        key={item.id}
        className="rounded-3xl border border-white/10 bg-[#182235] p-4 sm:p-5"
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
          <button
            type="button"
            onClick={() => setPreviewItem(item)}
            className="group relative h-28 w-16 shrink-0 overflow-hidden rounded-xl border border-white/10 bg-black"
            title="Tonton / preview konten"
          >
            {item.thumb ? (
              <img
                src={`/api/contents/${item.id}/files/${item.thumb}?v=${iv}`}
                alt={item.title_hook}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center bg-[#121926] text-[10px] font-bold text-[#64748B]">
                {isPhoto ? "4:5" : "9:16"}
              </div>
            )}
            <span className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition group-hover:opacity-100">
              <Play className="h-5 w-5 fill-white text-white" />
            </span>
          </button>

          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="rounded-full px-2.5 py-0.5 text-[10px] font-extrabold uppercase"
                style={{
                  backgroundColor:
                    item.niche === "podcast"
                      ? "rgba(255,138,0,0.16)"
                      : "rgba(8,232,248,0.14)",
                  color: item.niche === "podcast" ? "#FFA940" : "#3EEFFF",
                }}
              >
                Nukil {item.niche}
              </span>

              <span className="rounded-full border border-white/15 bg-[#121926] px-2.5 py-0.5 text-[10px] font-bold text-[#CBD5E1] uppercase">
                {item.status === "scheduled" ? "Siap Upload" : item.status}
              </span>

              {item.media_type === "carousel" ? (
                <span className="rounded-full bg-fuchsia-500/20 px-2 py-0.5 text-[10px] font-extrabold text-fuchsia-200 uppercase">
                  CAROUSEL
                </span>
              ) : item.media_type === "photo" ? (
                <span className="rounded-full bg-violet-500/20 px-2 py-0.5 text-[10px] font-extrabold text-violet-200 uppercase">
                  PHOTO
                </span>
              ) : null}

              {overdue && (
                <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/40 bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-bold text-amber-300">
                  <AlertTriangle className="h-3 w-3" /> Lewat jadwal
                </span>
              )}

              {targets.map((p) => {
                const done = Boolean(item.publish_results?.[p]?.ok);
                return (
                  <span
                    key={p}
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
                      done
                        ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300"
                        : "border-white/10 bg-[#121926] text-[#94A3B8]"
                    }`}
                  >
                    {done ? (
                      <Check className="h-2.5 w-2.5" />
                    ) : (
                      <Clock className="h-2.5 w-2.5" />
                    )}
                    {platformLabel(p)}
                  </span>
                );
              })}
            </div>

            <h3 className="text-base font-extrabold text-[#F8FAFC]">
              {item.title_hook || item.headline || item.clip_id}
            </h3>

            <p className="text-xs text-[#94A3B8]">
              {view === "queue"
                ? `Target tayang: ${formatWib(item.scheduled_at)}`
                : `Dipublish: ${formatWib(item.published_at || item.updated_at)}`}
              {" · "}
              {item.creator_name ? `${item.creator_name} · ` : ""}
              {item.media_type === "carousel"
                ? `${item.clip?.files?.length || item.clip?.slides?.length || 1} slide`
                : item.media_type === "photo"
                ? "1 foto"
                : `${item.duration}s`}
            </p>

            {item.schedule_note && (
              <p className="inline-flex items-start gap-1.5 rounded-xl border border-[#FF8A00]/25 bg-[#FF8A00]/10 px-3 py-1.5 text-[11px] text-[#FFD08A]">
                <Sparkles className="mt-0.5 h-3 w-3 shrink-0 text-[#FF8A00]" />
                <span>{item.schedule_note}</span>
              </p>
            )}

            {item.error && (
              <p className="rounded-xl border border-red-500/35 bg-red-500/10 px-3 py-1.5 text-xs text-red-200">
                {item.error}
              </p>
            )}

            {Object.keys(item.publish_results || {}).length > 0 && (
              <div className="flex flex-wrap gap-2">
                {Object.entries(item.publish_results).map(([plat, r]) => (
                  <span
                    key={plat}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
                      r.ok
                        ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300"
                        : "border-red-400/40 bg-red-500/15 text-red-300"
                    }`}
                  >
                    {plat.toUpperCase()}: {r.ok ? "OK" : "Gagal"}
                    {r.ok && r.url && (
                      <a href={r.url} target="_blank" rel="noreferrer" className="underline">
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </span>
                ))}
              </div>
            )}

            {/* Quick actions */}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {item.status === "scheduled" && (
                <>
                  <button
                    type="button"
                    onClick={() => (isManualOpen ? setManualId(null) : openManual(item))}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500/20 px-3.5 py-1.5 text-xs font-extrabold text-emerald-200 ring-1 ring-emerald-400/40 hover:bg-emerald-500/30"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Tandai Upload Manual
                  </button>
                  <button
                    type="button"
                    onClick={() => openSwap(item)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#FF8A00]/40 bg-[#FF8A00]/10 px-3 py-1.5 text-xs font-extrabold text-[#FFB347] hover:bg-[#FF8A00]/20"
                  >
                    <ArrowLeftRight className="h-3.5 w-3.5" /> Ganti Konten
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => setPreviewItem(item)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#121926] px-3 py-1.5 text-xs font-bold text-[#F8FAFC] hover:border-[#08E8F8]"
              >
                <Play className="h-3.5 w-3.5" /> Tonton
              </button>

              {isPhoto ? (
                <a
                  href={`/api/contents/${item.id}/download-zip`}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#121926] px-3 py-1.5 text-xs font-bold text-[#F8FAFC] hover:border-[#08E8F8]"
                >
                  <Download className="h-3.5 w-3.5" /> ZIP Foto
                </a>
              ) : (
                <>
                  <a
                    href={`/api/contents/${item.id}/files/${item.file}?download=1`}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#121926] px-3 py-1.5 text-xs font-bold text-[#F8FAFC] hover:border-[#08E8F8]"
                  >
                    <Download className="h-3.5 w-3.5" /> MP4
                  </a>
                  {item.thumb && (
                    <a
                      href={`/api/contents/${item.id}/files/${item.thumb}?download=1`}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#121926] px-3 py-1.5 text-xs font-bold text-[#F8FAFC] hover:border-[#FF8A00]"
                    >
                      <ImageDown className="h-3.5 w-3.5" /> Thumb
                    </a>
                  )}
                </>
              )}

              {/* Quick copy caption buttons */}
              {targets.map((p) => {
                const ck = `${item.id}:${p}`;
                return (
                  <button
                    key={`copy:${p}`}
                    type="button"
                    onClick={() => handleCopyCaption(item, p)}
                    className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-[#121926] px-2.5 py-1.5 text-[11px] font-bold text-[#CBD5E1] hover:border-[#08E8F8]/50 hover:text-[#08E8F8]"
                    title={`Salin caption ${platformLabel(p)}`}
                  >
                    {copiedKey === ck ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    {copiedKey === ck ? "OK" : `Cap ${platformShort(p)}`}
                  </button>
                );
              })}

              {isPublishing && (
                <span className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-500/20 px-3 py-1.5 text-xs font-bold text-indigo-300">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Memproses...
                </span>
              )}

              <button
                type="button"
                onClick={() => onOpenContent(item.id)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#121926] px-3 py-1.5 text-xs font-bold text-[#F8FAFC] hover:border-[#08E8F8]"
              >
                <Pencil className="h-3.5 w-3.5" />{" "}
                {item.status === "published" ? "Lihat" : "Edit"}
              </button>

              {item.status === "scheduled" && (
                <>
                  <button
                    type="button"
                    onClick={() => (isEditing ? setEditingId(null) : openReschedule(item))}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/35 bg-sky-500/10 px-3 py-1.5 text-xs font-bold text-sky-300 hover:bg-sky-500/20"
                  >
                    <CalendarClock className="h-3.5 w-3.5" /> Ubah Jam
                  </button>
                  <button
                    type="button"
                    onClick={() => handleUnschedule(item.id)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#121926] px-3 py-1.5 text-xs font-semibold text-[#CBD5E1] hover:border-amber-400/50"
                  >
                    <XCircle className="h-3.5 w-3.5" /> Batalkan
                  </button>
                </>
              )}
            </div>

            {/* Inline Manual Progress / Complete Form */}
            {isManualOpen && (
              <div className="mt-3 space-y-3 rounded-2xl border border-emerald-400/35 bg-[#121926] p-4 text-xs">
                <p className="font-bold text-emerald-300">
                  Checklist Upload Manual / Native Schedule
                </p>

                <div className="flex flex-wrap items-center gap-3 font-bold text-[#CBD5E1]">
                  {ALL_PLATFORMS.filter((p) => !(isPhoto && p === "youtube")).map((p) => (
                    <label key={p} className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={manualPlatforms.includes(p)}
                        onChange={() => toggleManualPlatform(p)}
                        className="h-3.5 w-3.5 accent-emerald-400"
                      />
                      {platformLabel(p)}
                    </label>
                  ))}
                </div>

                {manualPlatforms.length > 0 && (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {manualPlatforms.map((plat) => (
                      <div key={plat}>
                        <label className="text-[10px] font-bold text-[#94A3B8] uppercase">
                          URL {plat} (opsional)
                        </label>
                        <input
                          value={manualUrls[plat] || ""}
                          onChange={(e) =>
                            setManualUrls((prev) => ({ ...prev, [plat]: e.target.value }))
                          }
                          placeholder={`Tempel link ${plat}...`}
                          className="mt-1 w-full rounded-lg border border-white/15 bg-[#182235] px-2.5 py-1.5 text-xs text-[#F8FAFC] placeholder:text-[#64748B]"
                        />
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3">
                  <input
                    value={manualNote}
                    onChange={(e) => setManualNote(e.target.value)}
                    placeholder="Catatan opsional (mis. dijadwalkan native 19:00 WIB)..."
                            className="w-full min-w-0 flex-1 rounded-lg border border-white/15 bg-[#182235] px-2.5 py-1.5 text-xs text-[#F8FAFC] placeholder:text-[#64748B] sm:min-w-[220px]"
                  />
                  <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[#CBD5E1]">
                    <input
                      type="checkbox"
                      checked={manualCleanup}
                      onChange={(e) => setManualCleanup(e.target.checked)}
                      className="h-3.5 w-3.5 accent-emerald-400"
                    />
                    Bersihkan raw saat selesai
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={manualBusy || manualPlatforms.length === 0}
                    onClick={() => handleMarkManual(item, true)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/40 bg-[#182235] px-3.5 py-2 text-xs font-bold text-emerald-200 hover:bg-emerald-500/15 disabled:opacity-50"
                  >
                    {manualBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    Simpan Progress
                  </button>
                  <button
                    type="button"
                    disabled={manualBusy || manualPlatforms.length === 0}
                    onClick={() => handleMarkManual(item, false)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-400 px-3.5 py-2 text-xs font-extrabold text-[#0B111E] hover:bg-emerald-300 disabled:opacity-50"
                  >
                    {manualBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    Selesai Semua &rarr; Published
                  </button>
                  <button
                    type="button"
                    onClick={() => setManualId(null)}
                    className="rounded-xl border border-white/15 px-3 py-2 text-xs font-semibold text-[#94A3B8] hover:text-white"
                  >
                    Tutup
                  </button>
                </div>
              </div>
            )}

            {/* Inline Reschedule Form */}
            {isEditing && (
              <div className="mt-3 flex flex-wrap items-end gap-3 rounded-2xl border border-sky-400/30 bg-[#121926] p-3.5">
                <div>
                  <label className="text-[11px] font-semibold text-[#94A3B8]">
                    Jadwal Baru (WIB)
                  </label>
                  <input
                    type="datetime-local"
                    value={editTime}
                    onChange={(e) => setEditTime(e.target.value)}
                    className="mt-1 block rounded-xl border border-white/15 bg-[#182235] px-3 py-1.5 text-xs text-[#F8FAFC]"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-3 pb-1 text-xs font-bold text-[#CBD5E1]">
                  {!isPhoto && (() => {
                    const b = (item.blocked_platforms || []).includes("youtube");
                    return (
                      <label
                        className={`flex items-center gap-1.5 ${b ? "cursor-not-allowed text-rose-300/70 line-through" : "cursor-pointer"}`}
                        title={b ? "Diblokir oleh aturan kreator/copyright" : undefined}
                      >
                        <input
                          type="checkbox"
                          disabled={b}
                          checked={!b && editPlatforms.includes("youtube")}
                          onChange={() => togglePlatform("youtube")}
                          className="h-3.5 w-3.5 accent-[#FF8A00]"
                        />
                        YT Shorts{b ? " (diblokir)" : ""}
                      </label>
                    );
                  })()}
                  {(
                    [
                      ["facebook", "FB Reels", "accent-[#08E8F8]"],
                      ["instagram", "IG Reels", "accent-pink-500"],
                      ["tiktok", "TikTok", "accent-white"],
                    ] as const
                  ).map(([pk, lbl, acc]) => {
                    const b = (item.blocked_platforms || []).includes(pk);
                    return (
                      <label
                        key={pk}
                        className={`flex items-center gap-1.5 ${b ? "cursor-not-allowed text-rose-300/70 line-through" : "cursor-pointer"}`}
                        title={b ? "Diblokir oleh aturan kreator/copyright" : undefined}
                      >
                        <input
                          type="checkbox"
                          disabled={b}
                          checked={!b && editPlatforms.includes(pk)}
                          onChange={() => togglePlatform(pk)}
                          className={`h-3.5 w-3.5 ${acc}`}
                        />
                        {lbl}{b ? " (diblokir)" : ""}
                      </label>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={() => handleSaveReschedule(item.id)}
                  className="rounded-xl bg-[#08E8F8] px-4 py-2 text-xs font-extrabold text-[#0B111E] hover:bg-[#47F0FF]"
                >
                  Simpan Jadwal
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-extrabold text-[#F8FAFC]">
            <CalendarClock className="h-5 w-5 text-[#08E8F8]" />
            Antrean Upload Manual — WIB
          </h2>
          <p className="mt-1 text-sm text-[#94A3B8]">
            Cek video, tukar konten bila kurang cocok, download MP4/thumb, copy caption, lalu
            upload manual / native schedule.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setView("queue")}
            className={`rounded-xl px-3.5 py-2 text-xs font-bold transition ${
              view === "queue"
                ? "bg-[#08E8F8] text-[#0B111E]"
                : "border border-white/15 bg-[#182235] text-[#CBD5E1]"
            }`}
          >
            Siap Upload ({queueItems.length})
          </button>
          <button
            type="button"
            onClick={() => setView("history")}
            className={`rounded-xl px-3.5 py-2 text-xs font-bold transition ${
              view === "history"
                ? "bg-[#FF8A00] text-[#0B111E]"
                : "border border-white/15 bg-[#182235] text-[#CBD5E1]"
            }`}
          >
            Riwayat Publish ({historyItems.length})
          </button>
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1 rounded-xl border border-white/15 bg-[#182235] px-3 py-2 text-xs font-semibold text-[#CBD5E1] hover:border-white/30"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {notice && (
        <div className="rounded-xl border border-[#08E8F8]/35 bg-[#08E8F8]/10 px-4 py-2.5 text-xs text-[#3EEFFF]">
          {notice}
        </div>
      )}

      {view === "queue" ? (
        queueItems.length === 0 ? (
          <div className="rounded-3xl border border-dashed border-white/15 bg-[#182235]/50 p-10 text-center text-sm text-[#94A3B8]">
            Belum ada konten dalam antrean upload. Jalankan{" "}
            <code className="text-[#08E8F8]">/nukil plan</code> di AGY atau jadwalkan dari tab
            Content.
          </div>
        ) : (
          <div className="space-y-6">
            {queueGroups.map((group) => (
              <div key={group.dateKey} className="space-y-3">
                <div className="flex items-center justify-between border-b border-white/10 pb-2">
                  <h3 className="text-sm font-extrabold text-[#F8FAFC]">{group.label}</h3>
                  <span className="rounded-full border border-white/10 bg-[#182235] px-2.5 py-0.5 text-[11px] font-bold text-[#94A3B8]">
                    {group.items.length} slot
                  </span>
                </div>
                <div className="space-y-3">{group.items.map((item) => renderCard(item))}</div>
              </div>
            ))}
          </div>
        )
      ) : historyItems.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-white/15 bg-[#182235]/50 p-10 text-center text-sm text-[#94A3B8]">
          Belum ada riwayat publish.
        </div>
      ) : (
        <div className="space-y-3">{historyItems.map((item) => renderCard(item))}</div>
      )}

      {/* Preview Video / Photo Modal */}
      {previewItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-4"
          onClick={() => setPreviewItem(null)}
        >
          <div
            className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-white/15 bg-[#182235] p-3.5 shadow-2xl sm:rounded-3xl sm:p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="line-clamp-2 text-sm font-extrabold text-[#F8FAFC]">
                  {previewItem.title_hook || previewItem.headline || previewItem.clip_id}
                </h3>
                <p className="text-[11px] text-[#94A3B8]">
                  Nukil {previewItem.niche} · {previewItem.duration}s
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewItem(null)}
                className="rounded-lg p-1 text-[#94A3B8] hover:bg-white/10 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            {previewItem.media_type === "photo" || previewItem.media_type === "carousel" ? (
              <div className="flex max-h-[70vh] flex-col gap-2 overflow-y-auto">
                {(previewItem.clip?.files?.length
                  ? previewItem.clip.files
                  : [previewItem.file]
                ).map((fn) => (
                  <img
                    key={fn}
                    src={`/api/contents/${previewItem.id}/files/${fn}?v=${previewItem.clip?.rev || 1}`}
                    alt={fn}
                    className="w-full rounded-xl border border-white/10 object-contain"
                  />
                ))}
              </div>
            ) : (
              <MobileVideoPlayer
                src={`/api/contents/${previewItem.id}/files/${previewItem.file}?v=${previewItem.clip?.rev || 1}`}
                poster={previewItem.thumb ? `/api/contents/${previewItem.id}/files/${previewItem.thumb}?v=${previewItem.clip?.rev || 1}` : undefined}
                autoPlay
              />
            )}
          </div>
        </div>
      )}

      {/* Swap Content Modal */}
      {swapSlot && (
        <div
          className="fixed inset-0 z-40 flex items-end justify-center bg-black/75 p-2 sm:items-center sm:p-4"
          onClick={() => setSwapSlot(null)}
        >
          <div
            className="flex max-h-[88dvh] w-full max-w-2xl flex-col rounded-2xl border border-white/15 bg-[#182235] p-4 shadow-2xl sm:max-h-[85vh] sm:rounded-3xl sm:p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="flex items-center gap-2 text-base font-extrabold text-[#F8FAFC]">
                  <ArrowLeftRight className="h-4 w-4 text-[#FF8A00]" />
                  Ganti Konten Slot
                </h3>
                <p className="mt-0.5 text-xs text-[#94A3B8]">
                  Slot: <strong className="text-[#08E8F8]">{formatWib(swapSlot.scheduled_at)}</strong>{" "}
                  · {(swapSlot.platforms || []).map(platformShort).join(", ")} · Nukil{" "}
                  {swapSlot.niche}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSwapSlot(null)}
                className="rounded-lg p-1 text-[#94A3B8] hover:bg-white/10 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setSwapTab("saved")}
                className={`rounded-xl px-3 py-1.5 text-xs font-bold transition ${
                  swapTab === "saved"
                    ? "bg-[#08E8F8] text-[#0B111E]"
                    : "border border-white/15 bg-[#121926] text-[#CBD5E1]"
                }`}
              >
                Stok Saved
              </button>
              <button
                type="button"
                onClick={() => setSwapTab("published")}
                className={`rounded-xl px-3 py-1.5 text-xs font-bold transition ${
                  swapTab === "published"
                    ? "bg-[#FF8A00] text-[#0B111E]"
                    : "border border-white/15 bg-[#121926] text-[#CBD5E1]"
                }`}
              >
                Published (Repurpose YT)
              </button>
              <div className="relative flex-1 sm:max-w-xs">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]" />
                <input
                  value={swapSearch}
                  onChange={(e) => setSwapSearch(e.target.value)}
                  placeholder="Cari judul / kreator..."
                  className="w-full rounded-xl border border-white/15 bg-[#121926] py-1.5 pr-3 pl-8 text-xs text-[#F8FAFC] placeholder-[#64748B]"
                />
              </div>
            </div>

            <div className="mt-4 flex-1 space-y-2.5 overflow-y-auto pr-1">
              {swapCandidates.length === 0 ? (
                <p className="rounded-xl border border-dashed border-white/15 bg-[#121926]/60 py-8 text-center text-xs text-[#94A3B8]">
                  Tidak ada konten pengganti yang cocok di tab ini.
                </p>
              ) : (
                swapCandidates.map((cand) => {
                  const slotPlats = swapSlot.platforms || [];
                  const blockedHits = (cand.blocked_platforms || []).filter((p) =>
                    slotPlats.includes(p)
                  );
                  const isBlocked = blockedHits.length > 0;
                  return (
                  <div
                    key={cand.id}
                    className={`flex items-center gap-3 rounded-2xl border bg-[#121926] p-3 ${
                      isBlocked ? "border-rose-500/30 opacity-70" : "border-white/10"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setPreviewItem(cand)}
                      className="group relative h-16 w-10 shrink-0 overflow-hidden rounded-lg border border-white/10 bg-black"
                      title="Preview"
                    >
                      {cand.thumb ? (
                        <img
                          src={`/api/contents/${cand.id}/files/${cand.thumb}?v=${cand.clip?.rev || 1}`}
                          alt={cand.title_hook}
                          className="h-full w-full object-cover"
                        />
                      ) : null}
                      <span className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 group-hover:opacity-100">
                        <Play className="h-3.5 w-3.5 fill-white text-white" />
                      </span>
                    </button>

                    <div className="min-w-0 flex-1">
                      <p className="line-clamp-2 text-xs font-bold text-[#F8FAFC]">
                        {cand.title_hook || cand.headline || cand.clip_id}
                      </p>
                      <p className="mt-0.5 text-[10px] text-[#94A3B8]">
                        {cand.creator_name ? `${cand.creator_name} · ` : ""}
                        {cand.duration}s · {cand.status}
                        {cand.status === "published" &&
                        Object.keys(cand.publish_results || {}).length > 0
                          ? ` (${Object.keys(cand.publish_results).map(platformShort).join("/")})`
                          : ""}
                      </p>
                      {isBlocked && (
                        <p className="mt-1 inline-block rounded border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-bold text-rose-200">
                          ⛔ Blokir {blockedHits.map(platformShort).join(", ")} (copyright)
                        </p>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={isBlocked || swapBusyId === cand.id}
                      onClick={() => handleSwap(cand)}
                      title={
                        isBlocked
                          ? `Diblokir untuk ${blockedHits.map(platformLabel).join(", ")}`
                          : "Ganti slot dengan konten ini"
                      }
                      className="shrink-0 rounded-xl bg-[#08E8F8] px-3 py-1.5 text-xs font-extrabold text-[#0B111E] hover:bg-[#47F0FF] disabled:cursor-not-allowed disabled:bg-slate-600 disabled:text-slate-300"
                    >
                      {isBlocked ? "Diblokir" : swapBusyId === cand.id ? "..." : "Pakai Ini"}
                    </button>
                  </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
