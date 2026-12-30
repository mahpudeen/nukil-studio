import { useEffect, useMemo, useState } from "react";
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  ImageDown,
  Link2,
  Loader2,
  RefreshCw,
  Search,
  Send,
  Trash2,
} from "lucide-react";
import { api } from "../api";
import type { ContentItem, PlatformTarget } from "../types";
import { TikTokPublishModal } from "./TikTokPublishModal";
import { MobileVideoPlayer } from "./MobileVideoPlayer";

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

function formatWibShort(iso: string): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return (
    new Intl.DateTimeFormat("id-ID", {
      timeZone: "Asia/Jakarta",
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    }).format(d) + " WIB"
  );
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

function detectMethod(item: ContentItem): "api" | "manual" | "" {
  const vals = Object.values(item.publish_results || {}).filter((r) => r?.ok);
  if (vals.length === 0) return "";
  if (vals.some((r) => r.method === "manual")) return "manual";
  return "api";
}

function platformShort(p: string): string {
  if (p === "youtube") return "YT";
  if (p === "facebook") return "FB";
  if (p === "instagram") return "IG";
  if (p === "tiktok") return "TT";
  return p.toUpperCase();
}

interface Props {
  contents: ContentItem[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onRefresh: () => void;
  isReviewer?: boolean;
}

export function PublishedTab({
  contents,
  selectedId,
  onSelect,
  onRefresh,
  isReviewer = false,
}: Props) {
  const [nicheFilter, setNicheFilter] = useState<"all" | "podcast" | "gaming">("all");
  const [mediaFilter, setMediaFilter] = useState<"all" | "video" | "photo">("all");
  const [methodFilter, setMethodFilter] = useState<"all" | "api" | "manual">("all");
  const [search, setSearch] = useState("");
  const [detail, setDetail] = useState<ContentItem | null>(null);
  const [activeSlide, setActiveSlide] = useState(0);
  const [copied, setCopied] = useState<"" | "youtube" | "facebook" | "instagram" | "tiktok" | "pin">("");
  const [notice, setNotice] = useState("");
  const [manualOpen, setManualOpen] = useState(false);
  const [manualPlatforms, setManualPlatforms] = useState<PlatformTarget[]>([]);
  const [manualUrls, setManualUrls] = useState<Record<string, string>>({});
  const [manualNote, setManualNote] = useState("");
  const [manualBusy, setManualBusy] = useState(false);
  const [ttModalOpen, setTtModalOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const sorted = useMemo(
    () =>
      [...contents].sort((a, b) =>
        (b.published_at || b.updated_at).localeCompare(a.published_at || a.updated_at)
      ),
    [contents]
  );

  const kpi = useMemo(() => {
    let video = 0;
    let photo = 0;
    let apiCount = 0;
    let manualCount = 0;
    for (const c of sorted) {
      if (c.media_type === "photo" || c.media_type === "carousel") photo += 1;
      else video += 1;
      const m = detectMethod(c);
      if (m === "manual") manualCount += 1;
      else if (m === "api") apiCount += 1;
    }
    return { total: sorted.length, video, photo, apiCount, manualCount };
  }, [sorted]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sorted.filter((c) => {
      if (nicheFilter !== "all" && c.niche !== nicheFilter) return false;
      const isPhoto = c.media_type === "photo" || c.media_type === "carousel";
      if (mediaFilter === "video" && isPhoto) return false;
      if (mediaFilter === "photo" && !isPhoto) return false;
      const method = detectMethod(c);
      if (methodFilter !== "all" && method !== methodFilter) return false;
      if (q) {
        const hay = `${c.title_hook} ${c.headline} ${c.caption} ${c.creator_name} ${c.clip_id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [sorted, nicheFilter, mediaFilter, methodFilter, search]);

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
      return;
    }
    let active = true;
    setActiveSlide(0);
    setManualOpen(false);
    setNotice("");
    api
      .getContent(selectedId)
      .then((item) => {
        if (!active) return;
        setDetail(item);
      })
      .catch(() => {
        if (active) setDetail(null);
      });
    return () => {
      active = false;
    };
  }, [selectedId]);

  useEffect(() => {
    if (!selectedId) return;
    const match = contents.find((c) => c.id === selectedId);
    if (!match) return;
    setDetail((prev) => (prev ? { ...prev, ...match, platform_credits: prev.platform_credits } : match));
  }, [contents, selectedId]);

  function openManualForm() {
    if (!detail) return;
    const existingPlats = new Set<PlatformTarget>([
      ...(detail.platforms || []),
      ...(Object.keys(detail.publish_results || {}).filter((k) =>
        ["youtube", "facebook", "instagram", "tiktok"].includes(k)
      ) as PlatformTarget[]),
    ]);
    setManualPlatforms(existingPlats.size > 0 ? Array.from(existingPlats) : ["youtube", "facebook"]);
    const urls: Record<string, string> = {};
    for (const [k, v] of Object.entries(detail.publish_results || {})) {
      if (v?.url) urls[k] = v.url;
    }
    setManualUrls(urls);
    setManualNote("");
    setManualOpen((v) => !v);
  }

  function toggleManualPlatform(p: PlatformTarget) {
    setManualPlatforms((prev) => {
      if (prev.includes(p)) return prev.length > 1 ? prev.filter((x) => x !== p) : prev;
      return [...prev, p];
    });
  }

  async function handleSaveManualLinks() {
    if (!detail || manualPlatforms.length === 0) return;
    setManualBusy(true);
    setNotice("");
    try {
      const res = await api.markContentManualPublished(detail.id, {
        platforms: manualPlatforms,
        urls: manualUrls,
        note: manualNote.trim(),
        cleanup_raw: true,
      });
      setDetail((prev) => (prev ? { ...prev, ...res.content } : res.content));
      setManualOpen(false);
      setNotice("Link & status manual berhasil diperbarui.");
      onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Gagal memperbarui link manual.");
    } finally {
      setManualBusy(false);
    }
  }

  async function handleCopyCaption(plat: "youtube" | "facebook" | "instagram" | "tiktok") {
    if (!detail) return;
    const isPhoto = detail.media_type === "photo" || detail.media_type === "carousel";
    const credit =
      detail.platform_credits?.[plat] ||
      detail.platform_credits?.youtube ||
      (detail.creator_name ? `Sc: ${detail.creator_name}` : "");
    const platformTag =
      plat === "youtube"
        ? isPhoto
          ? ""
          : "#shorts"
        : plat === "tiktok"
        ? "#fyp"
        : isPhoto
        ? ""
        : "#reels";
    const text = buildCopyText(
      detail.caption || "",
      (detail.hashtags || []).join(" "),
      credit,
      platformTag
    );
    await navigator.clipboard.writeText(text);
    setCopied(plat);
    setTimeout(() => setCopied(""), 1800);
  }

  async function handleDelete() {
    if (!detail) return;
    const ok = window.confirm(
      `Hapus permanen "${detail.title_hook || detail.clip_id}" dari arsip Published beserta file output jika tidak dipakai konten lain?`
    );
    if (!ok) return;
    setDeleting(true);
    setNotice("");
    try {
      await api.deleteContent(detail.id);
      setDetail(null);
      onSelect(null);
      onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Gagal menghapus konten.");
    } finally {
      setDeleting(false);
    }
  }

  const ver = detail?.clip?.rev || 1;
  const isPhotoDetail = detail?.media_type === "photo" || detail?.media_type === "carousel";
  const slideFiles =
    isPhotoDetail && detail?.clip?.files?.length
      ? detail.clip.files
      : detail?.file
      ? [detail.file]
      : [];
  const shownFile = slideFiles[activeSlide] || detail?.file || "";

  return (
    <div className="space-y-5">
      {/* KPI Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-emerald-400/25 bg-[#182235] px-4 py-3.5">
          <div className="flex items-center gap-2 text-[11px] font-bold text-[#94A3B8] uppercase">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
            Total Published
          </div>
          <p className="mt-1.5 text-2xl font-black text-[#F8FAFC]">{kpi.total}</p>
        </div>

        <div className="rounded-2xl border border-white/10 bg-[#182235] px-4 py-3.5">
          <div className="text-[11px] font-bold text-[#94A3B8] uppercase">Tipe Media</div>
          <p className="mt-1.5 text-xl font-black text-[#F8FAFC]">
            {kpi.video} <span className="text-xs font-semibold text-[#94A3B8]">Video</span>
            <span className="mx-2 text-white/20">·</span>
            {kpi.photo} <span className="text-xs font-semibold text-[#94A3B8]">Foto/Carousel</span>
          </p>
        </div>

        <div className="rounded-2xl border border-white/10 bg-[#182235] px-4 py-3.5">
          <div className="text-[11px] font-bold text-[#94A3B8] uppercase">Metode Upload</div>
          <p className="mt-1.5 text-xl font-black text-[#F8FAFC]">
            {kpi.apiCount} <span className="text-xs font-semibold text-[#3EEFFF]">API</span>
            <span className="mx-2 text-white/20">·</span>
            {kpi.manualCount} <span className="text-xs font-semibold text-[#FFA940]">Manual</span>
          </p>
        </div>
      </div>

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
            value={mediaFilter}
            onChange={(e) => setMediaFilter(e.target.value as "all" | "video" | "photo")}
            className="flex-1 rounded-xl border border-white/15 bg-[#121926] px-3 py-1.5 text-xs font-bold text-[#F8FAFC] sm:flex-none"
          >
            <option value="all">Semua Tipe</option>
            <option value="video">Video</option>
            <option value="photo">Foto / Carousel</option>
          </select>

          <select
            value={methodFilter}
            onChange={(e) => setMethodFilter(e.target.value as "all" | "api" | "manual")}
            className="flex-1 rounded-xl border border-white/15 bg-[#121926] px-3 py-1.5 text-xs font-bold text-[#F8FAFC] sm:flex-none"
          >
            <option value="all">Semua Metode</option>
            <option value="api">API</option>
            <option value="manual">Manual</option>
          </select>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#121926] px-3 py-1.5 text-xs font-semibold text-[#CBD5E1] hover:border-white/30"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {/* Main 2-column Archive */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left List */}
        <div className="max-h-64 space-y-2.5 overflow-y-auto pr-1 lg:col-span-4 lg:max-h-none lg:overflow-visible lg:pr-0">
          {filtered.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-white/15 bg-[#182235]/50 p-6 text-center text-sm text-[#94A3B8]">
              Belum ada konten published yang cocok dengan filter.
            </div>
          ) : (
            filtered.map((item) => {
              const active = item.id === selectedId;
              const iv = item.clip?.rev || 1;
              const method = detectMethod(item);
              const isPhoto = item.media_type === "photo" || item.media_type === "carousel";
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelect(item.id)}
                  className={`flex w-full gap-3 rounded-2xl border p-3 text-left transition ${
                    active ? "border-emerald-400 bg-[#182235]" : "border-white/10 bg-[#182235]/60 hover:border-white/25"
                  }`}
                >
                  {item.thumb ? (
                    <img
                      src={`/api/contents/${item.id}/files/${item.thumb}?v=${iv}`}
                      alt={item.title_hook}
                      className={`${
                        isPhoto ? "h-16 w-12" : "h-20 w-12"
                      } shrink-0 rounded-lg border border-white/10 bg-black object-cover`}
                    />
                  ) : (
                    <div className="flex h-20 w-12 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-[#121926] text-[10px] font-bold text-[#64748B]">
                      {isPhoto ? "4:5" : "9:16"}
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="rounded-full border border-emerald-400/40 bg-emerald-500/20 px-2 py-0.5 text-[9px] font-bold text-emerald-300 uppercase">
                        PUBLISHED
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
                      {method && (
                        <span
                          className={`rounded-full px-1.5 py-0.5 text-[9px] font-extrabold uppercase ${
                            method === "manual"
                              ? "bg-[#FF8A00]/20 text-[#FFA940]"
                              : "bg-[#08E8F8]/20 text-[#3EEFFF]"
                          }`}
                        >
                          {method}
                        </span>
                      )}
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

                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-[10px] text-[#94A3B8]">
                      <span>{formatWibShort(item.published_at || item.updated_at)}</span>
                      <div className="flex gap-1">
                        {(item.platforms || []).map((p) => (
                          <span
                            key={p}
                            className="rounded border border-white/10 bg-[#121926] px-1.5 py-0.5 text-[9px] font-bold text-[#CBD5E1]"
                          >
                            {platformShort(p)}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Right Detail */}
        <div className="space-y-5 lg:col-span-8">
          {!detail ? (
            <div className="rounded-3xl border border-dashed border-white/15 bg-[#182235]/40 p-10 text-center text-sm text-[#94A3B8]">
              Pilih salah satu arsip published untuk melihat link post, download file, atau salin caption.
            </div>
          ) : (
            <>
              {notice && (
                <div className="rounded-xl border border-[#08E8F8]/35 bg-[#08E8F8]/10 px-4 py-2.5 text-xs text-[#3EEFFF]">
                  {notice}
                </div>
              )}

              {/* Preview + Links Card */}
              <div className="grid gap-5 rounded-3xl border border-white/10 bg-[#182235] p-4 sm:p-5 md:grid-cols-12">
                <div className="md:col-span-4">
                  {isPhotoDetail ? (
                    <>
                      <img
                        key={`${detail.id}-${shownFile}-${ver}`}
                        src={`/api/contents/${detail.id}/files/${shownFile}?v=${ver}`}
                        alt={detail.title_hook}
                        className="mx-auto aspect-[4/5] w-full max-w-[280px] rounded-2xl border border-white/10 bg-black object-cover sm:max-w-full"
                      />
                      {slideFiles.length > 1 && (
                        <div className="mt-2 flex gap-1.5 overflow-x-auto pb-1">
                          {slideFiles.map((f, idx) => (
                            <button
                              key={f}
                              type="button"
                              onClick={() => setActiveSlide(idx)}
                              className={`shrink-0 overflow-hidden rounded-lg border ${
                                idx === activeSlide ? "border-fuchsia-400" : "border-white/15 opacity-70 hover:opacity-100"
                              }`}
                            >
                              <img
                                src={`/api/contents/${detail.id}/files/${f}?v=${ver}`}
                                alt={`Slide ${idx + 1}`}
                                className="h-12 w-10 object-cover"
                              />
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#94A3B8]">
                          {detail.clip_id} &middot; {slideFiles.length} slide
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <a
                            href={`/api/contents/${detail.id}/files/${shownFile}?v=${ver}&download=1`}
                            download={shownFile}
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
                            disabled={deleting}
                            className="inline-flex items-center gap-1 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1 text-xs font-semibold text-red-200 hover:bg-red-500/20 disabled:opacity-50"
                            title="Hapus Permanen"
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
                          {detail.clip_id} &middot; {detail.duration}s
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
                            >
                              <ImageDown className="h-3.5 w-3.5 text-[#FF8A00]" /> Thumb
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={handleDelete}
                            disabled={deleting}
                            className="inline-flex items-center gap-1 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1 text-xs font-semibold text-red-200 hover:bg-red-500/20 disabled:opacity-50"
                            title="Hapus Permanen"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>

                <div className="space-y-4 md:col-span-8">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <span className="rounded-full border border-emerald-400/40 bg-emerald-500/20 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300 uppercase">
                        Published
                      </span>
                      <span className="ml-2 text-xs text-[#94A3B8]">
                        {formatWib(detail.published_at || detail.updated_at)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(["youtube", "facebook", "instagram", "tiktok"] as const).map((plat) => (
                        <button
                          key={plat}
                          type="button"
                          onClick={() => handleCopyCaption(plat)}
                          className="inline-flex items-center gap-1 rounded-xl border border-white/15 bg-[#121926] px-2.5 py-1.5 text-[11px] font-bold text-[#F8FAFC] hover:border-[#08E8F8]"
                        >
                          {copied === plat ? (
                            <Check className="h-3 w-3 text-emerald-400" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                          {copied === plat ? "Tersalin" : `Copy ${platformShort(plat)}`}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Status & Link Publish */}
                  <div className="space-y-3 rounded-2xl border border-emerald-400/25 bg-[#121926] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-bold tracking-wider text-emerald-300 uppercase">
                        Status &amp; Link Publish
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        {!isPhotoDetail && !isReviewer && (
                          <button
                            type="button"
                            onClick={() => setTtModalOpen(true)}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-white/20 bg-white/10 px-3 py-1.5 text-[11px] font-bold text-[#F8FAFC] hover:border-[#08E8F8]"
                          >
                            <Send className="h-3 w-3" /> Publish ke TikTok
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={openManualForm}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-[#FF8A00]/40 bg-[#FF8A00]/10 px-3 py-1.5 text-[11px] font-bold text-[#FFB347] hover:bg-[#FF8A00]/20"
                        >
                          <Link2 className="h-3 w-3" /> Tambah / Update Link Manual
                        </button>
                      </div>
                    </div>

                    {Object.keys(detail.publish_results || {}).length === 0 ? (
                      <p className="text-xs text-[#94A3B8]">Belum ada detail link platform tersimpan.</p>
                    ) : (
                      <div className="space-y-2">
                        {Object.entries(detail.publish_results).map(([plat, r]) => (
                          <div
                            key={plat}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#182235] px-3 py-2 text-xs"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-extrabold text-[#F8FAFC] uppercase">{plat}</span>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                                  r.ok
                                    ? "bg-emerald-500/20 text-emerald-300"
                                    : "bg-red-500/20 text-red-300"
                                }`}
                              >
                                {r.ok ? "OK" : "Gagal"}
                              </span>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                                  r.method === "manual"
                                    ? "bg-[#FF8A00]/20 text-[#FFA940]"
                                    : "bg-[#08E8F8]/20 text-[#3EEFFF]"
                                }`}
                              >
                                {r.method === "manual" ? "Manual" : "API"}
                              </span>
                              {r.published_at && (
                                <span className="text-[11px] text-[#94A3B8]">
                                  {formatWibShort(r.published_at)}
                                </span>
                              )}
                              {r.note && <span className="text-[11px] text-[#CBD5E1]">· {r.note}</span>}
                              {r.error && <span className="text-[11px] text-red-300">· {r.error}</span>}
                            </div>

                            {r.ok && r.url && (
                              <a
                                href={r.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/35 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-bold text-emerald-300 hover:bg-emerald-500/20"
                              >
                                Buka Post <ExternalLink className="h-3 w-3" />
                              </a>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {manualOpen && (
                      <div className="space-y-3 rounded-xl border border-[#FF8A00]/30 bg-[#182235] p-3.5">
                        <div className="flex flex-wrap items-center gap-3 text-xs font-bold text-[#CBD5E1]">
                          {(["youtube", "facebook", "instagram", "tiktok"] as PlatformTarget[]).map((p) => (
                            <label key={p} className="flex cursor-pointer items-center gap-1.5 uppercase">
                              <input
                                type="checkbox"
                                checked={manualPlatforms.includes(p)}
                                onChange={() => toggleManualPlatform(p)}
                                className="h-3.5 w-3.5 accent-[#FF8A00]"
                              />
                              {p}
                            </label>
                          ))}
                        </div>
                        <div className="grid gap-2 sm:grid-cols-2">
                          {manualPlatforms.map((p) => (
                            <input
                              key={p}
                              value={manualUrls[p] || ""}
                              onChange={(e) => setManualUrls((prev) => ({ ...prev, [p]: e.target.value }))}
                              placeholder={`URL ${p.toUpperCase()} (opsional)`}
                              className="rounded-xl border border-white/15 bg-[#121926] px-3 py-1.5 text-xs text-[#F8FAFC] placeholder-[#64748B]"
                            />
                          ))}
                        </div>
                        <input
                          value={manualNote}
                          onChange={(e) => setManualNote(e.target.value)}
                          placeholder="Catatan singkat (opsional)"
                          className="w-full rounded-xl border border-white/15 bg-[#121926] px-3 py-1.5 text-xs text-[#F8FAFC] placeholder-[#64748B]"
                        />
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={handleSaveManualLinks}
                            disabled={manualBusy}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-[#FF8A00] px-3.5 py-1.5 text-xs font-extrabold text-[#0B111E] hover:bg-[#FFA033] disabled:opacity-60"
                          >
                            {manualBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            Simpan Link Manual
                          </button>
                          <button
                            type="button"
                            onClick={() => setManualOpen(false)}
                            className="rounded-xl border border-white/15 bg-[#121926] px-3 py-1.5 text-xs font-semibold text-[#CBD5E1]"
                          >
                            Batal
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Read-only Metadata & Caption Summary */}
              <div className="space-y-3 rounded-3xl border border-white/10 bg-[#182235] p-5">
                <h3 className="text-sm font-extrabold text-[#F8FAFC]">Ringkasan Metadata &amp; Caption</h3>

                <div>
                  <p className="text-[11px] font-semibold text-[#94A3B8]">Title Hook (Opsi A)</p>
                  <p className="mt-0.5 text-sm font-bold text-[#F8FAFC]">
                    {detail.title_hook || detail.headline || "-"}
                  </p>
                </div>

                {detail.clip?.alt_title_hook && (
                  <div>
                    <p className="text-[11px] font-semibold text-[#94A3B8]">Alternatif Judul (Opsi B)</p>
                    <p className="mt-0.5 text-xs text-[#CBD5E1]">{detail.clip.alt_title_hook}</p>
                  </div>
                )}

                {detail.clip?.pinned_comment && (
                  <div className="flex flex-wrap items-start justify-between gap-2 rounded-xl border border-white/10 bg-[#121926] p-3">
                    <div>
                      <p className="text-[11px] font-semibold text-[#94A3B8]">Pinned Comment</p>
                      <p className="mt-0.5 text-xs text-[#F8FAFC]">{detail.clip.pinned_comment}</p>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        await navigator.clipboard.writeText(detail.clip.pinned_comment || "");
                        setCopied("pin");
                        setTimeout(() => setCopied(""), 1800);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-[#182235] px-2.5 py-1 text-[11px] font-bold text-emerald-300"
                    >
                      {copied === "pin" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      {copied === "pin" ? "Tersalin" : "Copy Pin Comment"}
                    </button>
                  </div>
                )}

                <div>
                  <p className="text-[11px] font-semibold text-[#94A3B8]">Caption</p>
                  <p className="mt-0.5 whitespace-pre-line text-xs leading-relaxed text-[#E2E8F0]">
                    {detail.caption || "-"}
                  </p>
                  {(detail.platform_credits?.tiktok || detail.platform_credits?.youtube) && (
                    <p className="mt-1.5 rounded-lg border border-white/10 bg-[#121926]/80 px-2.5 py-1.5 text-[11px] text-[#94A3B8]">
                      <span className="font-bold text-[#3EEFFF]">Source:</span>{" "}
                      {detail.platform_credits.tiktok || detail.platform_credits.youtube}
                    </p>
                  )}
                </div>

                <div>
                  <p className="text-[11px] font-semibold text-[#94A3B8]">Hashtags</p>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {(detail.hashtags || []).length > 0 ? (
                      detail.hashtags.map((h) => (
                        <span
                          key={h}
                          className="rounded-full border border-white/10 bg-[#121926] px-2.5 py-0.5 text-[11px] font-semibold text-[#CBD5E1]"
                        >
                          {h}
                        </span>
                      ))
                    ) : (
                      <span className="text-xs text-[#64748B]">-</span>
                    )}
                  </div>
                </div>
              </div>

              {ttModalOpen && !isPhotoDetail && (
                <TikTokPublishModal
                  open={ttModalOpen}
                  onClose={() => setTtModalOpen(false)}
                  niche={detail.niche}
                  videoUrl={`/api/contents/${detail.id}/files/${detail.file}?v=${ver}`}
                  posterUrl={detail.thumb ? `/api/contents/${detail.id}/files/${detail.thumb}?v=${ver}` : undefined}
                  duration={detail.duration}
                  defaultTitle={detail.title_hook || detail.caption || detail.clip_id}
                  jobId={detail.job_id}
                  clipId={detail.clip_id}
                  contentId={detail.id}
                  onPublished={() => {
                    setNotice("Upload ke TikTok dimulai.");
                    onRefresh();
                  }}
                />
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
