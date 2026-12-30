import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  Clock,
  Eye,
  Heart,
  Lightbulb,
  MessageCircle,
  RefreshCw,
  Sparkles,
  TrendingUp,
  Users,
  Video,
} from "lucide-react";
import { api } from "../api";
import type {
  AnalyticsPlatformKey,
  AnalyticsResponse,
  AnalyticsVideoItem,
  Niche,
} from "../types";

type PlatformFilter = "all" | AnalyticsPlatformKey;
type SortKey = "views" | "newest" | "likes" | "engagement";

const PLATFORM_META: Record<
  AnalyticsPlatformKey,
  { label: string; badgeClass: string; accent: string }
> = {
  youtube: {
    label: "YouTube",
    badgeClass: "border-rose-500/40 bg-rose-500/15 text-rose-300",
    accent: "text-rose-400",
  },
  facebook: {
    label: "Facebook",
    badgeClass: "border-blue-500/40 bg-blue-500/15 text-blue-300",
    accent: "text-blue-400",
  },
  instagram: {
    label: "Instagram",
    badgeClass: "border-pink-500/40 bg-pink-500/15 text-pink-300",
    accent: "text-pink-400",
  },
  tiktok: {
    label: "TikTok",
    badgeClass: "border-[#08E8F8]/40 bg-[#08E8F8]/15 text-[#08E8F8]",
    accent: "text-[#08E8F8]",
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

function deltaBadge(delta: number | null | undefined) {
  if (delta === null || delta === undefined || delta === 0) return null;
  const pos = delta > 0;
  return (
    <span
      className={`ml-1.5 inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
        pos ? "bg-emerald-500/15 text-emerald-300" : "bg-rose-500/15 text-rose-300"
      }`}
    >
      {pos ? "+" : ""}
      {delta.toLocaleString("id-ID")}
    </span>
  );
}

function scoreColor(score: number): string {
  if (score >= 80) return "text-emerald-300 border-emerald-400/40 bg-emerald-500/15";
  if (score >= 60) return "text-[#FF8A00] border-[#FF8A00]/40 bg-[#FF8A00]/15";
  return "text-rose-300 border-rose-400/40 bg-rose-500/15";
}

interface AnalyticsTabProps {
  onOpenContent?: (id: string) => void;
}

export function AnalyticsTab({ onOpenContent }: AnalyticsTabProps) {
  const [niche, setNiche] = useState<Niche>("podcast");
  const [data, setData] = useState<AnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [error, setError] = useState("");
  const [aiError, setAiError] = useState("");
  const [platformFilter, setPlatformFilter] = useState<PlatformFilter>("all");
  const [methodFilter, setMethodFilter] = useState<"all" | "api" | "manual" | "untagged">("all");
  const [taggingId, setTaggingId] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<SortKey>("views");

  const load = useCallback(async (target: Niche, force = false) => {
    setError("");
    if (force) setRefreshing(true);
    else setLoading(true);
    try {
      const res = await api.getAnalytics(target, force);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal memuat data analytics.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load(niche, false);
  }, [niche, load]);

  async function handleRunAi() {
    setAiLoading(true);
    setAiError("");
    try {
      const saved = await api.runAnalyticsInsight(niche);
      setData((prev) =>
        prev
          ? {
              ...prev,
              last_insight: {
                niche: saved.niche,
                insight: saved.insight,
                model: saved.model,
                tokens_used: saved.tokens_used,
                created_at: saved.created_at,
              },
            }
          : prev
      );
    } catch (err) {
      setAiError(err instanceof Error ? err.message : "Gagal menjalankan analisa AI.");
    } finally {
      setAiLoading(false);
    }
  }

  async function handleToggleMethod(v: AnalyticsVideoItem, next: "api" | "manual") {
    const key = `${v.platform}:${v.id}`;
    const value: "api" | "manual" | "" = v.publish_method === next ? "" : next;
    setTaggingId(key);
    try {
      const res = await api.setAnalyticsVideoMethod({
        niche,
        platform: v.platform,
        video_id: v.id,
        method: value,
      });
      setData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          videos: prev.videos.map((item) =>
            item.platform === v.platform && item.id === v.id
              ? {
                  ...item,
                  publish_method: value || null,
                  publish_method_source: value ? "override" : null,
                }
              : item
          ),
          method_comparison: res.method_comparison || prev.method_comparison,
        };
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal menyimpan metode upload.");
    } finally {
      setTaggingId(null);
    }
  }

  const filteredVideos = useMemo<AnalyticsVideoItem[]>(() => {
    const src = data?.videos ?? [];
    const byPlat =
      platformFilter === "all" ? src : src.filter((v) => v.platform === platformFilter);
    const list =
      methodFilter === "all"
        ? byPlat
        : methodFilter === "untagged"
        ? byPlat.filter((v) => !v.publish_method)
        : byPlat.filter((v) => v.publish_method === methodFilter);
    return [...list].sort((a, b) => {
      if (sortBy === "views") return (b.views ?? -1) - (a.views ?? -1) || b.likes - a.likes;
      if (sortBy === "likes") return b.likes - a.likes || (b.views ?? -1) - (a.views ?? -1);
      if (sortBy === "engagement")
        return (b.engagement_rate ?? -1) - (a.engagement_rate ?? -1) || b.likes - a.likes;
      return (b.published_at || "").localeCompare(a.published_at || "");
    });
  }, [data, platformFilter, methodFilter, sortBy]);

  const insightRec = data?.last_insight ?? null;
  const insight = insightRec?.insight ?? null;

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-[#182235] p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setNiche("podcast")}
            className={`rounded-xl border px-4 py-2 text-xs font-extrabold transition ${
              niche === "podcast"
                ? "border-[#FF8A00]/60 bg-[#FF8A00]/15 text-[#FF8A00]"
                : "border-white/10 bg-[#121926] text-[#94A3B8] hover:text-[#F8FAFC]"
            }`}
          >
            ● Nukil Podcast
          </button>
          <button
            type="button"
            onClick={() => setNiche("gaming")}
            className={`rounded-xl border px-4 py-2 text-xs font-extrabold transition ${
              niche === "gaming"
                ? "border-[#08E8F8]/60 bg-[#08E8F8]/15 text-[#08E8F8]"
                : "border-white/10 bg-[#121926] text-[#94A3B8] hover:text-[#F8FAFC]"
            }`}
          >
            ● Nukil Gaming
          </button>
          {data?.fetched_at && (
            <span className="ml-1 text-[11px] text-[#94A3B8]">
              Sync: {fmtWib(data.fetched_at)}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => load(niche, true)}
            disabled={loading || refreshing}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#121926] px-3.5 py-2 text-xs font-bold text-[#CBD5E1] transition hover:border-white/30 hover:text-[#F8FAFC] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh Data
          </button>
          <button
            type="button"
            onClick={handleRunAi}
            disabled={aiLoading || loading || !data}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#FF8A00] px-4 py-2 text-xs font-extrabold text-[#121926] transition hover:bg-[#FF9F1C] disabled:opacity-50"
          >
            <Sparkles className={`h-3.5 w-3.5 ${aiLoading ? "animate-pulse" : ""}`} />
            {aiLoading ? "Menganalisa..." : "Analisa AI"}
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading && !data ? (
        <div className="rounded-2xl border border-white/10 bg-[#182235] px-6 py-16 text-center text-sm text-[#94A3B8]">
          Menarik metrik terbaru dari YouTube, Facebook, Instagram, & TikTok...
        </div>
      ) : data ? (
        <>
          {/* KPI Summary */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-2xl border border-white/10 bg-[#182235] p-4">
              <div className="flex items-center gap-2 text-[11px] font-bold text-[#94A3B8]">
                <Users className="h-3.5 w-3.5 text-[#08E8F8]" />
                TOTAL FOLLOWERS
              </div>
              <p className="mt-2 text-2xl font-black text-[#F8FAFC]">
                {fmtNum(data.summary.total_followers)}
              </p>
              <p className="mt-0.5 text-[11px] text-[#94A3B8]">YT + FB + IG + TikTok</p>
            </div>
            <div className="rounded-2xl border border-white/10 bg-[#182235] p-4">
              <div className="flex items-center gap-2 text-[11px] font-bold text-[#94A3B8]">
                <Eye className="h-3.5 w-3.5 text-[#FF8A00]" />
                TOTAL VIEWS
              </div>
              <p className="mt-2 text-2xl font-black text-[#F8FAFC]">
                {fmtNum(data.summary.total_views)}
              </p>
              <p className="mt-0.5 text-[11px] text-[#94A3B8]">YT + FB + IG + TikTok</p>
            </div>
            <div className="rounded-2xl border border-white/10 bg-[#182235] p-4">
              <div className="flex items-center gap-2 text-[11px] font-bold text-[#94A3B8]">
                <Heart className="h-3.5 w-3.5 text-pink-400" />
                LIKES (RECENT)
              </div>
              <p className="mt-2 text-2xl font-black text-[#F8FAFC]">
                {fmtNum(data.summary.total_likes)}
              </p>
              <p className="mt-0.5 text-[11px] text-[#94A3B8]">
                {fmtNum(data.summary.total_comments)} komentar
              </p>
            </div>
            <div className="rounded-2xl border border-white/10 bg-[#182235] p-4">
              <div className="flex items-center gap-2 text-[11px] font-bold text-[#94A3B8]">
                <Video className="h-3.5 w-3.5 text-emerald-400" />
                KONTEN DIANALISA
              </div>
              <p className="mt-2 text-2xl font-black text-[#F8FAFC]">
                {fmtNum(data.summary.total_videos_fetched)}
              </p>
              <p className="mt-0.5 text-[11px] text-[#94A3B8]">Upload terbaru lintas platform</p>
            </div>
          </div>

          {/* 4 Platform Cards */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {(["youtube", "facebook", "instagram", "tiktok"] as AnalyticsPlatformKey[]).map((key) => {
              const p = data.platforms[key];
              const meta = PLATFORM_META[key];
              return (
                <div
                  key={key}
                  className="flex flex-col rounded-2xl border border-white/10 bg-[#182235] p-4"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      {p.avatar_url ? (
                        <img
                          src={p.avatar_url}
                          alt={p.account_name || meta.label}
                          className="h-9 w-9 shrink-0 rounded-full border border-white/10 object-cover"
                        />
                      ) : (
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/10 bg-[#121926]">
                          <BarChart3 className={`h-4 w-4 ${meta.accent}`} />
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${meta.badgeClass}`}
                          >
                            {meta.label}
                          </span>
                        </div>
                        <p className="mt-0.5 truncate text-xs font-bold text-[#F8FAFC]">
                          {p.handle || p.account_name || "Belum terhubung"}
                        </p>
                      </div>
                    </div>
                    {p.profile_url && (
                      <a
                        href={p.profile_url}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-lg p-1 text-[#94A3B8] hover:bg-white/5 hover:text-[#F8FAFC]"
                        title={`Buka ${meta.label}`}
                      >
                        <ArrowUpRight className="h-4 w-4" />
                      </a>
                    )}
                  </div>

                  {p.error ? (
                    <p className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2 text-[11px] text-rose-200">
                      {p.error}
                    </p>
                  ) : (() => {
                    const hasViews = p.total_views !== null && p.total_views !== undefined;
                    return (
                    <div className="mt-4 grid grid-cols-2 gap-y-2.5 text-xs">
                      <div>
                        <p className="text-[10px] font-semibold text-[#94A3B8]">Followers</p>
                        <p className="font-extrabold text-[#F8FAFC]">
                          {fmtNum(p.followers)}
                          {deltaBadge(p.followers_delta)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] font-semibold text-[#94A3B8]">
                          {hasViews ? "Total Views" : "Likes (Recent)"}
                        </p>
                        <p className="font-extrabold text-[#F8FAFC]">
                          {hasViews ? fmtNum(p.total_views) : fmtNum(p.recent_likes)}
                          {hasViews && deltaBadge(p.views_delta)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] font-semibold text-[#94A3B8]">Video</p>
                        <p className="font-bold text-[#CBD5E1]">{fmtNum(p.video_count)}</p>
                      </div>
                      <div>
                        <p className="text-[10px] font-semibold text-[#94A3B8]">
                          {hasViews ? "Avg Views" : "Komentar"}
                        </p>
                        <p className="font-bold text-[#CBD5E1]">
                          {hasViews ? fmtNum(p.avg_views) : fmtNum(p.recent_comments)}
                        </p>
                      </div>
                    </div>
                    );
                  })()}

                  {p.note && (
                    <p className="mt-3 border-t border-white/5 pt-2.5 text-[10px] leading-relaxed text-[#94A3B8]">
                      {p.note}
                    </p>
                  )}
                </div>
              );
            })}
          </div>

          {/* AI Insight Panel */}
          <div className="rounded-2xl border border-white/10 bg-[#182235] p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-[#FF8A00]/40 bg-[#FF8A00]/15 text-[#FF8A00]">
                  <Sparkles className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-extrabold text-[#F8FAFC]">
                    AI Analisa Akun — Nukil {niche === "podcast" ? "Podcast" : "Gaming"}
                  </h2>
                  <p className="text-[11px] text-[#94A3B8]">
                    {insightRec
                      ? `${insightRec.model} · ${insightRec.tokens_used} token · ${fmtWib(insightRec.created_at)}`
                      : "Baca pola performa lintas platform dan beri rekomendasi konten berikutnya"}
                  </p>
                </div>
              </div>
              {insight && (
                <div
                  className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1 text-xs font-extrabold ${scoreColor(insight.score)}`}
                >
                  <span>Skor {insight.score}/100</span>
                  <span className="opacity-80">· {insight.grade_label}</span>
                </div>
              )}
            </div>

            {aiError && (
              <p className="mt-3 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                {aiError}
              </p>
            )}

            {!insight ? (
              <div className="mt-4 flex flex-col items-start justify-between gap-3 rounded-xl border border-dashed border-white/15 bg-[#121926]/60 p-4 sm:flex-row sm:items-center">
                <p className="text-xs text-[#CBD5E1]">
                  Belum ada hasil analisa AI untuk akun ini. Klik{" "}
                  <strong className="text-[#FF8A00]">Analisa AI</strong> untuk merangkum konten
                  terbaik, kelemahan, jam upload optimal, dan ide hook baru (hemat token).
                </p>
                <button
                  type="button"
                  onClick={handleRunAi}
                  disabled={aiLoading}
                  className="shrink-0 rounded-xl bg-[#FF8A00] px-4 py-2 text-xs font-extrabold text-[#121926] transition hover:bg-[#FF9F1C] disabled:opacity-50"
                >
                  {aiLoading ? "Menganalisa..." : "Jalankan Analisa AI"}
                </button>
              </div>
            ) : (
              <div className="mt-4 space-y-4">
                <p className="rounded-xl border border-white/10 bg-[#121926]/70 p-3.5 text-xs leading-relaxed text-[#E2E8F0]">
                  {insight.summary}
                </p>

                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-3.5">
                    <h3 className="mb-2 flex items-center gap-1.5 text-xs font-extrabold text-emerald-300">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      Pola yang Berhasil
                    </h3>
                    <ul className="space-y-1.5 text-xs text-[#CBD5E1]">
                      {(insight.top_patterns || []).map((item, idx) => (
                        <li key={idx} className="flex gap-2">
                          <span className="text-emerald-400">•</span>
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-3.5">
                    <h3 className="mb-2 flex items-center gap-1.5 text-xs font-extrabold text-amber-300">
                      <TrendingUp className="h-3.5 w-3.5" />
                      Perlu Diperbaiki
                    </h3>
                    <ul className="space-y-1.5 text-xs text-[#CBD5E1]">
                      {(insight.weak_points || []).map((item, idx) => (
                        <li key={idx} className="flex gap-2">
                          <span className="text-amber-400">•</span>
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                  <div className="rounded-xl border border-white/10 bg-[#121926]/60 p-3.5">
                    <h3 className="mb-2 flex items-center gap-1.5 text-xs font-extrabold text-[#08E8F8]">
                      <Clock className="h-3.5 w-3.5" />
                      Rekomendasi Jam Upload
                    </h3>
                    <ul className="space-y-1.5 text-xs text-[#CBD5E1]">
                      {(insight.best_posting_times || []).map((t, idx) => (
                        <li key={idx}>{t}</li>
                      ))}
                    </ul>
                  </div>

                  <div className="rounded-xl border border-white/10 bg-[#121926]/60 p-3.5 lg:col-span-2">
                    <h3 className="mb-2 flex items-center gap-1.5 text-xs font-extrabold text-[#FF8A00]">
                      <Lightbulb className="h-3.5 w-3.5" />
                      Ide Konten Berikutnya
                    </h3>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      {(insight.next_ideas || []).map((idea, idx) => (
                        <div
                          key={idx}
                          className="rounded-lg border border-white/10 bg-[#182235] p-2.5"
                        >
                          <p className="text-[11px] font-bold text-[#F8FAFC]">{idea.title}</p>
                          <p className="mt-1 text-[10px] leading-relaxed text-[#94A3B8]">
                            {idea.angle}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {insight.platform_tips && (
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                    {(["youtube", "facebook", "instagram", "tiktok"] as const).map((plat) => {
                      const tip = insight.platform_tips?.[plat];
                      if (!tip) return null;
                      const meta = PLATFORM_META[plat];
                      return (
                        <div
                          key={plat}
                          className="rounded-xl border border-white/10 bg-[#121926]/50 p-3"
                        >
                          <span
                            className={`rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${meta.badgeClass}`}
                          >
                            {meta.label}
                          </span>
                          <p className="mt-1.5 text-[11px] leading-relaxed text-[#CBD5E1]">{tip}</p>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Repurpose Winners */}
          {data.repurpose_opportunities && data.repurpose_opportunities.length > 0 && (
            <div className="rounded-2xl border border-[#FF8A00]/30 bg-[#182235] p-5">
              <h2 className="text-sm font-extrabold text-[#FFB347]">
                Peluang Repurpose Pemenang Lintas Platform
              </h2>
              <p className="mt-0.5 text-[11px] text-[#94A3B8]">
                Video berperforma tinggi yang belum terdeteksi di platform lain.
              </p>
              <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
                {data.repurpose_opportunities.map((op, i) => (
                  <div
                    key={`${op.source_platform}:${i}:${op.title}`}
                    className="flex gap-3 rounded-xl border border-white/10 bg-[#121926] p-3"
                  >
                    {op.thumbnail_url ? (
                      <img
                        src={op.thumbnail_url}
                        alt={op.title}
                        className="h-16 w-12 shrink-0 rounded-md border border-white/10 object-cover"
                        loading="lazy"
                      />
                    ) : (
                      <div className="flex h-16 w-12 shrink-0 items-center justify-center rounded-md border border-white/10 bg-[#182235] text-[#64748B]">
                        <Video className="h-4 w-4" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
                        <span className={`rounded border px-1.5 py-0.5 ${PLATFORM_META[op.source_platform].badgeClass}`}>
                          {PLATFORM_META[op.source_platform].label}: {fmtNum(op.views)} views
                        </span>
                        {op.missing_platforms.map((mp) => (
                          <span
                            key={mp}
                            className="rounded border border-amber-400/35 bg-amber-500/10 px-1.5 py-0.5 text-amber-200"
                          >
                            Belum di {PLATFORM_META[mp].label}
                          </span>
                        ))}
                      </div>
                      <p className="line-clamp-2 text-xs font-semibold text-[#F8FAFC]">{op.title}</p>
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        {op.content_id && onOpenContent && (
                          <button
                            type="button"
                            onClick={() => onOpenContent(op.content_id)}
                            className="rounded-lg bg-[#08E8F8] px-2.5 py-1 font-extrabold text-[#0B111E]"
                          >
                            Buka di Content
                          </button>
                        )}
                        {op.url && (
                          <a
                            href={op.url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg border border-white/15 px-2 py-1 font-semibold text-[#CBD5E1] hover:text-[#F8FAFC]"
                          >
                            Buka Video <ArrowUpRight className="h-3 w-3" />
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => navigator.clipboard.writeText(op.title)}
                          className="rounded-lg border border-white/15 px-2 py-1 font-semibold text-[#CBD5E1] hover:text-[#F8FAFC]"
                        >
                          Copy Judul
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* API vs Manual Comparison */}
          {data.method_comparison && (() => {
            const mc = data.method_comparison;
            const apiAvg = mc.api.avg_views;
            const manAvg = mc.manual.avg_views;
            let winnerLabel = "";
            let winnerClass = "";
            if (mc.api.views_count > 0 && mc.manual.views_count > 0 && apiAvg !== manAvg) {
              if (manAvg > apiAvg) {
                const pct = apiAvg > 0 ? Math.round(((manAvg - apiAvg) / apiAvg) * 100) : 100;
                winnerLabel = `Manual +${pct}% avg views`;
                winnerClass = "border-amber-400/40 bg-amber-500/15 text-amber-200";
              } else {
                const pct = manAvg > 0 ? Math.round(((apiAvg - manAvg) / manAvg) * 100) : 100;
                winnerLabel = `API +${pct}% avg views`;
                winnerClass = "border-[#08E8F8]/40 bg-[#08E8F8]/15 text-[#3EEFFF]";
              }
            }
            return (
            <div className="space-y-4 rounded-2xl border border-white/10 bg-[#182235] p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-extrabold text-[#F8FAFC]">
                    Perbandingan Upload: API vs Manual
                  </h2>
                  <p className="text-[11px] text-[#94A3B8]">
                    Bandingkan views, median, likes, komentar, dan engagement upload API vs manual. Tag video lama langsung lewat tombol <strong className="text-[#08E8F8]">API</strong> / <strong className="text-amber-300">Manual</strong> di tabel bawah.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {winnerLabel && (
                    <span className={`rounded-full border px-3 py-1 text-[11px] font-extrabold ${winnerClass}`}>
                      {winnerLabel}
                    </span>
                  )}
                  <span className="rounded-full border border-white/10 bg-[#121926] px-2.5 py-1 text-[11px] font-semibold text-[#94A3B8]">
                    Belum ditandai: {mc.untagged.count}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {(["api", "manual"] as const).map((m) => {
                  const b = mc[m];
                  const isApi = m === "api";
                  return (
                    <div
                      key={m}
                      className={`rounded-xl border p-4 ${
                        isApi
                          ? "border-[#08E8F8]/30 bg-[#08E8F8]/5"
                          : "border-amber-400/30 bg-amber-500/5"
                      }`}
                    >
                      <p className={`text-xs font-extrabold uppercase ${isApi ? "text-[#08E8F8]" : "text-amber-300"}`}>
                        {isApi ? "Upload via API" : "Upload Manual"} · {b.count} konten
                      </p>
                      <div className="mt-3 grid grid-cols-3 gap-2.5 text-xs sm:grid-cols-5">
                        <div>
                          <p className="text-[10px] text-[#94A3B8]">Avg Views</p>
                          <p className="font-extrabold text-[#F8FAFC]">{fmtNum(b.avg_views)}</p>
                        </div>
                        <div>
                          <p className="text-[10px] text-[#94A3B8]">Median</p>
                          <p className="font-extrabold text-[#F8FAFC]">{fmtNum(b.median_views)}</p>
                        </div>
                        <div>
                          <p className="text-[10px] text-[#94A3B8]">Avg Likes</p>
                          <p className="font-extrabold text-[#F8FAFC]">{b.avg_likes}</p>
                        </div>
                        <div>
                          <p className="text-[10px] text-[#94A3B8]">Avg Komen</p>
                          <p className="font-extrabold text-[#F8FAFC]">{b.avg_comments}</p>
                        </div>
                        <div>
                          <p className="text-[10px] text-[#94A3B8]">Avg Eng</p>
                          <p className="font-extrabold text-[#F8FAFC]">{b.avg_engagement_rate}%</p>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {mc.by_platform && (
                <div className="overflow-x-auto rounded-xl border border-white/10 bg-[#121926]/70">
                  <table className="w-full min-w-[540px] text-left text-xs">
                    <thead>
                      <tr className="border-b border-white/10 text-[10px] font-bold tracking-wider text-[#94A3B8] uppercase">
                        <th className="px-3 py-2">Platform</th>
                        <th className="px-3 py-2 text-[#08E8F8]">API (Konten · Avg Views · Likes)</th>
                        <th className="px-3 py-2 text-amber-300">Manual (Konten · Avg Views · Likes)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {(["youtube", "facebook", "instagram", "tiktok"] as const).map((plat) => {
                        const row = mc.by_platform[plat];
                        if (!row) return null;
                        return (
                          <tr key={plat}>
                            <td className="px-3 py-2 font-bold text-[#F8FAFC]">{PLATFORM_META[plat].label}</td>
                            <td className="px-3 py-2 text-[#CBD5E1]">
                              {row.api.count > 0
                                ? `${row.api.count} · ${plat === "instagram" ? "—" : fmtNum(row.api.avg_views)} views · ${row.api.avg_likes} likes`
                                : "—"}
                            </td>
                            <td className="px-3 py-2 text-[#CBD5E1]">
                              {row.manual.count > 0
                                ? `${row.manual.count} · ${plat === "instagram" ? "—" : fmtNum(row.manual.avg_views)} views · ${row.manual.avg_likes} likes`
                                : "—"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            );
          })()}

          {/* Videos Table */}
          <div className="rounded-2xl border border-white/10 bg-[#182235] p-5">
            <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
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
                    className={`rounded-lg border px-3 py-1.5 text-xs font-bold transition ${
                      platformFilter === item.key
                        ? "border-[#08E8F8]/50 bg-[#08E8F8]/15 text-[#08E8F8]"
                        : "border-white/10 bg-[#121926] text-[#94A3B8] hover:text-[#F8FAFC]"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  value={methodFilter}
                  onChange={(e) => setMethodFilter(e.target.value as "all" | "api" | "manual" | "untagged")}
                  className="rounded-lg border border-white/15 bg-[#121926] px-2.5 py-1.5 text-xs font-bold text-[#F8FAFC] focus:border-[#08E8F8] focus:outline-none"
                >
                  <option value="all">Semua Metode</option>
                  <option value="api">API ({data.method_comparison?.api.count ?? 0})</option>
                  <option value="manual">Manual ({data.method_comparison?.manual.count ?? 0})</option>
                  <option value="untagged">Belum Ditandai ({data.method_comparison?.untagged.count ?? 0})</option>
                </select>
                <span className="text-[#94A3B8]">Urutkan:</span>
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortKey)}
                  className="rounded-lg border border-white/15 bg-[#121926] px-2.5 py-1.5 text-xs font-bold text-[#F8FAFC] focus:border-[#08E8F8] focus:outline-none"
                >
                  <option value="views">Views Tertinggi</option>
                  <option value="newest">Terbaru</option>
                  <option value="likes">Likes Tertinggi</option>
                  <option value="engagement">Engagement %</option>
                </select>
              </div>
            </div>

            {filteredVideos.length === 0 ? (
              <p className="py-8 text-center text-xs text-[#94A3B8]">
                Belum ada konten pada filter ini.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[680px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-white/10 text-[10px] font-bold tracking-wider text-[#94A3B8] uppercase">
                      <th className="pb-2.5 pr-3">Konten</th>
                      <th className="pb-2.5 pr-3">Metode</th>
                      <th className="pb-2.5 pr-3">Upload</th>
                      <th className="pb-2.5 pr-3 text-right">Durasi</th>
                      <th className="pb-2.5 pr-3 text-right">Views</th>
                      <th className="pb-2.5 pr-3 text-right">Likes</th>
                      <th className="pb-2.5 pr-3 text-right">Komentar</th>
                      <th className="pb-2.5 pr-3 text-right">Eng %</th>
                      <th className="pb-2.5 text-right">Link</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {filteredVideos.map((v) => {
                      const meta = PLATFORM_META[v.platform];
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
                                  {v.publish_method && (
                                    <span
                                      className={`rounded border px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                                        v.publish_method === "api"
                                          ? "border-[#08E8F8]/40 bg-[#08E8F8]/10 text-[#08E8F8]"
                                          : "border-amber-400/40 bg-amber-500/10 text-amber-300"
                                      }`}
                                    >
                                      {v.publish_method}
                                    </span>
                                  )}
                                </div>
                                <p className="mt-1 line-clamp-2 font-semibold text-[#F8FAFC]">
                                  {v.title}
                                </p>
                              </div>
                            </div>
                          </td>
                          <td className="py-3 pr-3 whitespace-nowrap">
                            <div className="inline-flex rounded-lg border border-white/10 bg-[#121926] p-0.5">
                              <button
                                type="button"
                                disabled={taggingId === `${v.platform}:${v.id}`}
                                onClick={() => handleToggleMethod(v, "api")}
                                className={`rounded-md px-2 py-0.5 text-[10px] font-bold transition ${
                                  v.publish_method === "api"
                                    ? "bg-[#08E8F8] text-[#0B111E]"
                                    : "text-[#94A3B8] hover:text-[#F8FAFC]"
                                }`}
                                title="Tandai sebagai upload via API (klik lagi untuk hapus tag)"
                              >
                                API
                              </button>
                              <button
                                type="button"
                                disabled={taggingId === `${v.platform}:${v.id}`}
                                onClick={() => handleToggleMethod(v, "manual")}
                                className={`rounded-md px-2 py-0.5 text-[10px] font-bold transition ${
                                  v.publish_method === "manual"
                                    ? "bg-amber-400 text-[#0B111E]"
                                    : "text-[#94A3B8] hover:text-[#F8FAFC]"
                                }`}
                                title="Tandai sebagai upload manual (klik lagi untuk hapus tag)"
                              >
                                Manual
                              </button>
                            </div>
                          </td>
                          <td className="py-3 pr-3 whitespace-nowrap text-[#94A3B8]">
                            {fmtWib(v.published_at)}
                          </td>
                          <td className="py-3 pr-3 text-right whitespace-nowrap text-[#CBD5E1]">
                            {fmtDuration(v.duration_sec)}
                          </td>
                          <td className="py-3 pr-3 text-right font-extrabold whitespace-nowrap text-[#F8FAFC]">
                            {fmtNum(v.views)}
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
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
