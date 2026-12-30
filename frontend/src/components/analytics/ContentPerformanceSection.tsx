import { useMemo, useState } from "react";
import {
  ArrowUpRight,
  Bookmark,
  Grid2x2,
  Heart,
  List,
  MessageCircle,
  Search,
  Share2,
  Video,
} from "lucide-react";
import type {
  AnalyticsClipMatrixItem,
  AnalyticsPlatformKey,
  AnalyticsVideoItem,
} from "../../types";

type ViewMode = "matrix" | "all";
type DateRange = "7d" | "30d" | "all";
type PlatformFilter = "all" | AnalyticsPlatformKey;
type SortKey = "views" | "newest" | "likes" | "shares" | "saved" | "engagement";

const PLATFORM_META: Record<
  AnalyticsPlatformKey,
  { label: string; badgeClass: string; short: string }
> = {
  youtube: {
    label: "YouTube",
    short: "YT",
    badgeClass: "border-rose-500/40 bg-rose-500/15 text-rose-300",
  },
  facebook: {
    label: "Facebook",
    short: "FB",
    badgeClass: "border-blue-500/40 bg-blue-500/15 text-blue-300",
  },
  instagram: {
    label: "Instagram",
    short: "IG",
    badgeClass: "border-pink-500/40 bg-pink-500/15 text-pink-300",
  },
  tiktok: {
    label: "TikTok",
    short: "TT",
    badgeClass: "border-[#08E8F8]/40 bg-[#08E8F8]/15 text-[#08E8F8]",
  },
};

function fmtNum(val: number | null | undefined): string {
  if (val === null || val === undefined) return "—";
  return val.toLocaleString("id-ID");
}

function fmtDuration(sec: number | null | undefined): string {
  if (!sec || sec <= 0) return "—";
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function fmtWib(iso: string | undefined): string {
  if (!iso) return "—";
  const norm = iso.replace(/\+0000$/, "+00:00");
  const d = new Date(norm);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  return (
    d.toLocaleString("id-ID", {
      timeZone: "Asia/Jakarta",
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    }) + " WIB"
  );
}

function inDateRange(iso: string | undefined, range: DateRange): boolean {
  if (range === "all") return true;
  if (!iso) return false;
  const norm = iso.replace(/\+0000$/, "+00:00");
  const t = new Date(norm).getTime();
  if (Number.isNaN(t)) return false;
  const days = range === "7d" ? 7 : 30;
  return t >= Date.now() - days * 86400_000;
}

interface ContentPerformanceSectionProps {
  videos: AnalyticsVideoItem[];
  clipMatrix: AnalyticsClipMatrixItem[];
  onOpenContent?: (id: string) => void;
}

export function ContentPerformanceSection({
  videos,
  clipMatrix,
  onOpenContent,
}: ContentPerformanceSectionProps) {
  const [viewMode, setViewMode] = useState<ViewMode>("matrix");
  const [dateRange, setDateRange] = useState<DateRange>("all");
  const [platformFilter, setPlatformFilter] = useState<PlatformFilter>("all");
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<SortKey>("views");

  const query = search.trim().toLowerCase();

  const filteredMatrix = useMemo(() => {
    const rows = clipMatrix.filter((row) => {
      if (!inDateRange(row.published_at, dateRange)) return false;
      if (query) {
        const hay = `${row.title} ${row.creator}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
    return [...rows].sort((a, b) => {
      if (sortBy === "newest") return (b.published_at || "").localeCompare(a.published_at || "");
      if (sortBy === "likes") return b.total_likes - a.total_likes || b.total_views - a.total_views;
      if (sortBy === "shares")
        return b.total_shares - a.total_shares || b.total_views - a.total_views;
      if (sortBy === "saved") return b.total_saved - a.total_saved || b.total_views - a.total_views;
      return b.total_views - a.total_views || b.total_likes - a.total_likes;
    });
  }, [clipMatrix, dateRange, query, sortBy]);

  const filteredVideos = useMemo(() => {
    const rows = videos.filter((v) => {
      if (platformFilter !== "all" && v.platform !== platformFilter) return false;
      if (!inDateRange(v.published_at, dateRange)) return false;
      if (query) {
        const hay = `${v.title} ${v.creator || ""} ${v.caption || ""}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
    return [...rows].sort((a, b) => {
      if (sortBy === "views") return (b.views ?? -1) - (a.views ?? -1) || b.likes - a.likes;
      if (sortBy === "likes") return b.likes - a.likes || (b.views ?? -1) - (a.views ?? -1);
      if (sortBy === "shares")
        return (b.shares ?? -1) - (a.shares ?? -1) || (b.views ?? -1) - (a.views ?? -1);
      if (sortBy === "saved")
        return (b.saved ?? -1) - (a.saved ?? -1) || (b.views ?? -1) - (a.views ?? -1);
      if (sortBy === "engagement")
        return (b.engagement_rate ?? -1) - (a.engagement_rate ?? -1) || b.likes - a.likes;
      return (b.published_at || "").localeCompare(a.published_at || "");
    });
  }, [videos, platformFilter, dateRange, query, sortBy]);

  return (
    <div className="rounded-2xl border border-white/10 bg-[#182235] p-5">
      {/* Top controls */}
      <div className="mb-4 flex flex-col gap-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="inline-flex w-fit rounded-xl border border-white/10 bg-[#121926] p-0.5 text-xs font-bold">
            <button
              type="button"
              onClick={() => setViewMode("matrix")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition ${
                viewMode === "matrix"
                  ? "bg-[#08E8F8] text-[#0B111E]"
                  : "text-[#94A3B8] hover:text-[#F8FAFC]"
              }`}
            >
              <Grid2x2 className="h-3.5 w-3.5" />
              Matrix Per Klip ({filteredMatrix.length})
            </button>
            <button
              type="button"
              onClick={() => setViewMode("all")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition ${
                viewMode === "all"
                  ? "bg-[#08E8F8] text-[#0B111E]"
                  : "text-[#94A3B8] hover:text-[#F8FAFC]"
              }`}
            >
              <List className="h-3.5 w-3.5" />
              Semua Konten ({filteredVideos.length})
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="inline-flex rounded-xl border border-white/10 bg-[#121926] p-0.5 text-[11px] font-bold">
              {(
                [
                  { key: "7d", label: "7H" },
                  { key: "30d", label: "30H" },
                  { key: "all", label: "Semua" },
                ] as const
              ).map((r) => (
                <button
                  key={r.key}
                  type="button"
                  onClick={() => setDateRange(r.key)}
                  className={`rounded-lg px-2.5 py-1 transition ${
                    dateRange === r.key
                      ? "bg-[#FF8A00] text-[#0B111E]"
                      : "text-[#94A3B8] hover:text-[#F8FAFC]"
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>

            <span className="text-[#94A3B8]">Urutkan:</span>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortKey)}
              className="rounded-lg border border-white/15 bg-[#121926] px-2.5 py-1.5 text-xs font-bold text-[#F8FAFC] focus:border-[#08E8F8] focus:outline-none"
            >
              <option value="views">Views Tertinggi</option>
              <option value="newest">Terbaru</option>
              <option value="likes">Likes Tertinggi</option>
              <option value="shares">Shares Tertinggi</option>
              <option value="saved">Saved Tertinggi</option>
              {viewMode === "all" && <option value="engagement">Engagement %</option>}
            </select>
          </div>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 sm:max-w-sm">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari judul atau kreator..."
              className="w-full rounded-xl border border-white/10 bg-[#121926] py-1.5 pr-3 pl-9 text-xs text-[#F8FAFC] placeholder-[#64748B] focus:border-[#08E8F8] focus:outline-none"
            />
          </div>

          {viewMode === "all" && (
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { key: "all", label: "Semua" },
                  { key: "youtube", label: "YouTube" },
                  { key: "facebook", label: "Facebook" },
                  { key: "instagram", label: "Instagram" },
                  { key: "tiktok", label: "TikTok" },
                ] as { key: PlatformFilter; label: string }[]
              ).map((item) => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setPlatformFilter(item.key)}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
                    platformFilter === item.key
                      ? "border-[#08E8F8]/50 bg-[#08E8F8]/15 text-[#08E8F8]"
                      : "border-white/10 bg-[#121926] text-[#94A3B8] hover:text-[#F8FAFC]"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Mode 1: Matrix Per Klip */}
      {viewMode === "matrix" ? (
        filteredMatrix.length === 0 ? (
          <p className="py-8 text-center text-xs text-[#94A3B8]">
            Belum ada klip pada filter ini.
          </p>
        ) : (
          <>
            {/* Mobile cards */}
            <div className="space-y-3 md:hidden">
              {filteredMatrix.map((row) => (
                <div
                  key={`m:${row.clip_key}`}
                  className="space-y-3 rounded-2xl border border-white/10 bg-[#121926] p-3.5"
                >
                  <div className="flex items-start gap-3">
                    {row.thumbnail_url ? (
                      <img
                        src={row.thumbnail_url}
                        alt={row.title}
                        className="h-14 w-11 shrink-0 rounded-lg border border-white/10 object-cover"
                        loading="lazy"
                      />
                    ) : (
                      <div className="flex h-14 w-11 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-[#182235] text-[#64748B]">
                        <Video className="h-4 w-4" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1">
                        {row.creator && (
                          <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] font-bold text-emerald-300">
                            {row.creator}
                          </span>
                        )}
                        <span className="rounded border border-white/10 bg-[#182235] px-1.5 py-0.5 text-[9px] font-bold text-[#94A3B8]">
                          {row.platform_count}/4
                        </span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-xs font-bold text-[#F8FAFC]">{row.title}</p>
                      <p className="mt-0.5 text-[10px] text-[#94A3B8]">
                        Total <strong className="text-[#F8FAFC]">{fmtNum(row.total_views)}</strong> views ·{" "}
                        {fmtNum(row.total_likes)} like
                      </p>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(["youtube", "facebook", "instagram", "tiktok"] as const).map((plat) => {
                      const cell = row.platforms[plat];
                      const isBest = plat === row.best_platform && row.platform_count > 1;
                      if (!cell) {
                        return (
                          <div
                            key={plat}
                            className="flex items-center justify-between rounded-lg border border-white/5 bg-[#182235]/40 px-2.5 py-1.5 text-[11px] text-[#475569]"
                          >
                            <span>{PLATFORM_META[plat].label}</span>
                            <span>—</span>
                          </div>
                        );
                      }
                      const box = (
                        <div
                          className={`flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-[11px] ${
                            isBest
                              ? "border-[#FF8A00]/50 bg-[#FF8A00]/15 text-[#FF8A00]"
                              : "border-white/10 bg-[#182235] text-[#CBD5E1]"
                          }`}
                        >
                          <span className="font-bold">{PLATFORM_META[plat].short}</span>
                          <span className="font-extrabold">{fmtNum(cell.views)}</span>
                        </div>
                      );
                      return cell.url ? (
                        <a key={plat} href={cell.url} target="_blank" rel="noreferrer">
                          {box}
                        </a>
                      ) : (
                        <div key={plat}>{box}</div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop table */}
            <div className="hidden overflow-x-auto md:block">
            <table className="w-full min-w-[760px] text-left text-xs">
              <thead>
                <tr className="border-b border-white/10 text-[10px] font-bold tracking-wider text-[#94A3B8] uppercase">
                  <th className="pb-2.5 pr-3">Klip</th>
                  <th className="pb-2.5 px-2 text-center text-rose-300">YouTube</th>
                  <th className="pb-2.5 px-2 text-center text-blue-300">Facebook</th>
                  <th className="pb-2.5 px-2 text-center text-pink-300">Instagram</th>
                  <th className="pb-2.5 px-2 text-center text-[#08E8F8]">TikTok</th>
                  <th className="pb-2.5 pl-3 text-right">Total Views</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {filteredMatrix.map((row) => (
                  <tr key={row.clip_key} className="hover:bg-white/[0.02]">
                    <td className="py-3 pr-3">
                      <div className="flex items-center gap-3">
                        {row.thumbnail_url ? (
                          <img
                            src={row.thumbnail_url}
                            alt={row.title}
                            className="h-12 w-10 shrink-0 rounded-md border border-white/10 object-cover"
                            loading="lazy"
                          />
                        ) : (
                          <div className="flex h-12 w-10 shrink-0 items-center justify-center rounded-md border border-white/10 bg-[#121926] text-[#64748B]">
                            <Video className="h-4 w-4" />
                          </div>
                        )}
                        <div className="min-w-0 max-w-xs">
                          <div className="flex flex-wrap items-center gap-1">
                            {row.creator && (
                              <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] font-bold text-emerald-300">
                                {row.creator}
                              </span>
                            )}
                            <span className="rounded border border-white/10 bg-[#121926] px-1.5 py-0.5 text-[9px] font-bold text-[#94A3B8]">
                              {row.platform_count}/4 platform
                            </span>
                            {row.content_id && onOpenContent && (
                              <button
                                type="button"
                                onClick={() => onOpenContent(row.content_id)}
                                className="rounded border border-[#08E8F8]/35 bg-[#08E8F8]/10 px-1.5 py-0.5 text-[9px] font-bold text-[#08E8F8] hover:bg-[#08E8F8]/20"
                              >
                                Content
                              </button>
                            )}
                          </div>
                          <p className="mt-1 line-clamp-2 font-semibold text-[#F8FAFC]">
                            {row.title}
                          </p>
                          <p className="mt-0.5 text-[10px] text-[#64748B]">
                            {fmtWib(row.published_at)}
                            {row.duration_sec ? ` · ${fmtDuration(row.duration_sec)}` : ""}
                          </p>
                        </div>
                      </div>
                    </td>

                    {(["youtube", "facebook", "instagram", "tiktok"] as const).map((plat) => {
                      const cell = row.platforms[plat];
                      const isBest = plat === row.best_platform && row.platform_count > 1;
                      if (!cell) {
                        return (
                          <td key={plat} className="px-2 py-3 text-center text-[#475569]">
                            —
                          </td>
                        );
                      }
                      const inner = (
                        <div
                          className={`inline-flex min-w-[74px] flex-col items-center rounded-lg border px-2 py-1.5 transition ${
                            isBest
                              ? "border-[#FF8A00]/50 bg-[#FF8A00]/15"
                              : "border-white/10 bg-[#121926] hover:border-white/25"
                          }`}
                        >
                          <span
                            className={`text-xs font-extrabold ${
                              isBest ? "text-[#FF8A00]" : "text-[#F8FAFC]"
                            }`}
                          >
                            {fmtNum(cell.views)}
                          </span>
                          <span className="text-[9px] text-[#94A3B8]">
                            {cell.likes}❤ {cell.shares ? `· ${cell.shares}↗` : ""}
                          </span>
                        </div>
                      );
                      return (
                        <td key={plat} className="px-2 py-3 text-center whitespace-nowrap">
                          {cell.url ? (
                            <a href={cell.url} target="_blank" rel="noreferrer" title={`Buka di ${PLATFORM_META[plat].label}`}>
                              {inner}
                            </a>
                          ) : (
                            inner
                          )}
                        </td>
                      );
                    })}

                    <td className="py-3 pl-3 text-right whitespace-nowrap">
                      <p className="text-sm font-black text-[#F8FAFC]">{fmtNum(row.total_views)}</p>
                      <p className="text-[10px] text-[#94A3B8]">
                        {fmtNum(row.total_likes)} like
                        {row.total_shares > 0 ? ` · ${fmtNum(row.total_shares)} share` : ""}
                        {row.total_saved > 0 ? ` · ${fmtNum(row.total_saved)} save` : ""}
                      </p>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </>
        )
      ) : filteredVideos.length === 0 ? (
        <p className="py-8 text-center text-xs text-[#94A3B8]">
          Belum ada konten pada filter ini.
        </p>
      ) : (
        <>
          {/* Mobile cards */}
          <div className="space-y-2.5 md:hidden">
            {filteredVideos.map((v) => {
              const meta = PLATFORM_META[v.platform];
              return (
                <div
                  key={`mv:${v.platform}:${v.id}`}
                  className="space-y-2.5 rounded-2xl border border-white/10 bg-[#121926] p-3.5"
                >
                  <div className="flex items-start gap-3">
                    {v.thumbnail_url ? (
                      <img
                        src={v.thumbnail_url}
                        alt={v.title}
                        className="h-14 w-11 shrink-0 rounded-lg border border-white/10 object-cover"
                        loading="lazy"
                      />
                    ) : (
                      <div className="flex h-14 w-11 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-[#182235] text-[#64748B]">
                        <Video className="h-4 w-4" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1">
                        <span className={`rounded border px-1.5 py-0.5 text-[9px] font-bold ${meta.badgeClass}`}>
                          {meta.label}
                        </span>
                        {v.creator && (
                          <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] font-bold text-emerald-300">
                            {v.creator}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 line-clamp-2 text-xs font-bold text-[#F8FAFC]">{v.title}</p>
                      <p className="mt-0.5 text-[10px] text-[#64748B]">
                        {fmtWib(v.published_at)}
                        {v.duration_sec ? ` · ${fmtDuration(v.duration_sec)}` : ""}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/5 pt-2 text-[11px]">
                    <div className="flex flex-wrap items-center gap-2.5 text-[#CBD5E1]">
                      <strong className="text-[#F8FAFC]">{fmtNum(v.views)} views</strong>
                      <span>{fmtNum(v.likes)}❤</span>
                      <span>{fmtNum(v.comments)}💬</span>
                      {v.shares ? <span>{fmtNum(v.shares)}↗</span> : null}
                      {v.saved ? <span>{fmtNum(v.saved)}🔖</span> : null}
                      {v.engagement_rate !== null && (
                        <span className="font-bold text-[#08E8F8]">{v.engagement_rate}%</span>
                      )}
                    </div>
                    {v.url && (
                      <a
                        href={v.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-[#182235] px-2.5 py-1 font-bold text-[#CBD5E1]"
                      >
                        Buka <ArrowUpRight className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop table */}
          <div className="hidden overflow-x-auto md:block">
          <table className="w-full min-w-[780px] text-left text-xs">
            <thead>
              <tr className="border-b border-white/10 text-[10px] font-bold tracking-wider text-[#94A3B8] uppercase">
                <th className="pb-2.5 pr-3">Konten</th>
                <th className="pb-2.5 pr-3">Upload</th>
                <th className="pb-2.5 pr-3 text-right">Durasi</th>
                <th className="pb-2.5 pr-3 text-right">Views</th>
                <th className="pb-2.5 pr-3 text-right">Likes</th>
                <th className="pb-2.5 pr-3 text-right">Komen</th>
                <th className="pb-2.5 pr-3 text-right">Share / Save</th>
                <th className="pb-2.5 pr-3 text-right">Eng %</th>
                <th className="pb-2.5 text-right">Link</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {filteredVideos.map((v) => {
                const meta = PLATFORM_META[v.platform];
                const hasShares = v.shares !== null && v.shares !== undefined;
                const hasSaved = v.saved !== null && v.saved !== undefined;
                return (
                  <tr key={`${v.platform}:${v.id}`} className="hover:bg-white/[0.02]">
                    <td className="py-3 pr-3">
                      <div className="flex items-center gap-3">
                        {v.thumbnail_url ? (
                          <img
                            src={v.thumbnail_url}
                            alt={v.title}
                            className="h-12 w-10 shrink-0 rounded-md border border-white/10 object-cover"
                            loading="lazy"
                          />
                        ) : (
                          <div className="flex h-12 w-10 shrink-0 items-center justify-center rounded-md border border-white/10 bg-[#121926] text-[#64748B]">
                            <Video className="h-4 w-4" />
                          </div>
                        )}
                        <div className="min-w-0 max-w-xs">
                          <div className="flex flex-wrap items-center gap-1">
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[9px] font-bold ${meta.badgeClass}`}
                            >
                              {meta.label}
                            </span>
                            {v.creator && (
                              <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] font-bold text-emerald-300">
                                {v.creator}
                              </span>
                            )}
                            {v.media_format && v.media_format !== "video" && (
                              <span className="rounded border border-amber-400/35 bg-amber-500/10 px-1.5 py-0.5 text-[9px] font-bold uppercase text-amber-200">
                                {v.media_format}
                              </span>
                            )}
                          </div>
                          <p className="mt-1 line-clamp-2 font-semibold text-[#F8FAFC]">
                            {v.title}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 pr-3 whitespace-nowrap text-[#94A3B8]">
                      {fmtWib(v.published_at)}
                    </td>
                    <td className="py-3 pr-3 text-right whitespace-nowrap text-[#CBD5E1]">
                      {fmtDuration(v.duration_sec)}
                    </td>
                    <td className="py-3 pr-3 text-right whitespace-nowrap">
                      <p className="font-extrabold text-[#F8FAFC]">{fmtNum(v.views)}</p>
                      {v.reach !== null && v.reach !== undefined && (
                        <p className="text-[9px] text-[#94A3B8]">reach {fmtNum(v.reach)}</p>
                      )}
                    </td>
                    <td className="py-3 pr-3 text-right whitespace-nowrap text-[#CBD5E1]">
                      <span className="inline-flex items-center gap-1">
                        <Heart className="h-3 w-3 text-pink-400/80" />
                        {fmtNum(v.likes)}
                      </span>
                    </td>
                    <td className="py-3 pr-3 text-right whitespace-nowrap text-[#CBD5E1]">
                      <span className="inline-flex items-center gap-1">
                        <MessageCircle className="h-3 w-3 text-sky-400/80" />
                        {fmtNum(v.comments)}
                      </span>
                    </td>
                    <td className="py-3 pr-3 text-right whitespace-nowrap text-[#CBD5E1]">
                      {hasShares || hasSaved ? (
                        <div className="inline-flex items-center gap-2 text-[11px]">
                          {hasShares && (
                            <span className="inline-flex items-center gap-0.5" title="Shares">
                              <Share2 className="h-3 w-3 text-[#08E8F8]/80" />
                              {fmtNum(v.shares)}
                            </span>
                          )}
                          {hasSaved && (
                            <span className="inline-flex items-center gap-0.5" title="Saved">
                              <Bookmark className="h-3 w-3 text-[#FF8A00]/80" />
                              {fmtNum(v.saved)}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-[#475569]">—</span>
                      )}
                    </td>
                    <td className="py-3 pr-3 text-right font-bold whitespace-nowrap text-[#08E8F8]">
                      {v.engagement_rate !== null ? `${v.engagement_rate}%` : "—"}
                    </td>
                    <td className="py-3 text-right whitespace-nowrap">
                      {v.url && (
                        <a
                          href={v.url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#121926] px-2 py-1 text-[11px] font-bold text-[#CBD5E1] hover:border-[#08E8F8]/40 hover:text-[#08E8F8]"
                        >
                          Buka
                          <ArrowUpRight className="h-3 w-3" />
                        </a>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        </>
      )}
    </div>
  );
}
