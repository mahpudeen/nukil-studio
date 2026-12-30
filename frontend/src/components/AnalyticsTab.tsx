import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowUpRight,
  BarChart3,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Eye,
  Heart,
  Lightbulb,
  RefreshCw,
  Sparkles,
  TrendingUp,
  Users,
  Video,
} from "lucide-react";
import { api } from "../api";
import type {
  AnalyticsInsightRecord,
  AnalyticsPlatformKey,
  AnalyticsResponse,
  Niche,
} from "../types";
import { TrendChart } from "./analytics/TrendChart";
import { InsightsBreakdown } from "./analytics/InsightsBreakdown";
import { ContentPerformanceSection } from "./analytics/ContentPerformanceSection";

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

function buildNeonSummary(data: AnalyticsResponse): string {
  const brand = data.niche === "podcast" ? "Nukil Podcast" : "Nukil Gaming";
  const lines: string[] = [
    `# Ringkasan Analytics ${brand}`,
    `Sync: ${fmtWib(data.fetched_at)}`,
    `KPI: ${fmtNum(data.summary.total_followers)} followers | ${fmtNum(data.summary.total_views)} views | ${fmtNum(data.summary.total_likes)} likes | ${fmtNum(data.summary.total_comments)} komen | ${fmtNum(data.summary.total_shares ?? 0)} share | ${fmtNum(data.summary.total_saved ?? 0)} save`,
    "",
    "## Per Platform",
  ];
  for (const key of ["youtube", "facebook", "instagram", "tiktok"] as AnalyticsPlatformKey[]) {
    const p = data.platforms[key];
    lines.push(
      `- ${PLATFORM_META[key].label} (${p.handle || p.account_name || "-"}): fol=${fmtNum(p.followers)}, views=${fmtNum(p.total_views)}, avg=${fmtNum(p.avg_views)}, vids=${fmtNum(p.video_count)}`
    );
  }
  if (data.time_performance?.best_slot || data.time_performance?.best_day) {
    lines.push(
      "",
      `## Waktu & Durasi Terbaik`,
      `- Slot jam terbaik (WIB): ${data.time_performance.best_slot || "-"}`,
      `- Hari terbaik (WIB): ${data.time_performance.best_day || "-"}`,
      `- Durasi sweet spot: ${data.duration_format_stats?.best_duration || "-"}`
    );
  }
  const topCreators = (data.creator_leaderboard ?? []).slice(0, 5);
  if (topCreators.length > 0) {
    lines.push("", "## Top Kreator Sumber");
    for (const c of topCreators) {
      lines.push(`- ${c.creator}: avg ${fmtNum(c.avg_views)} views (${c.video_count} upload, eng ${c.avg_engagement_rate}%)`);
    }
  }
  const topClips = (data.clip_matrix ?? []).slice(0, 5);
  if (topClips.length > 0) {
    lines.push("", "## Top Klip (Lintas Platform)");
    for (const cl of topClips) {
      lines.push(`- ${cl.title} (${cl.creator || "-"}): ${fmtNum(cl.total_views)} total views (${cl.platform_count}/4 platform)`);
    }
  }
  return lines.join("\n");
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
  const [copiedSummary, setCopiedSummary] = useState(false);
  const [selectedHistoryIdx, setSelectedHistoryIdx] = useState(0);

  const load = useCallback(async (target: Niche, force = false) => {
    setError("");
    if (force) setRefreshing(true);
    else setLoading(true);
    try {
      const res = await api.getAnalytics(target, force);
      setData(res);
      setSelectedHistoryIdx(0);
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
      const rec: AnalyticsInsightRecord = {
        id: saved.id,
        niche: saved.niche,
        insight: saved.insight,
        model: saved.model,
        tokens_used: saved.tokens_used,
        created_at: saved.created_at,
      };
      setData((prev) =>
        prev
          ? {
              ...prev,
              last_insight: rec,
              insight_history: saved.insight_history ?? [rec, ...(prev.insight_history ?? [])],
            }
          : prev
      );
      setSelectedHistoryIdx(0);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : "Gagal menjalankan analisa AI.");
    } finally {
      setAiLoading(false);
    }
  }

  async function handleCopySummary() {
    if (!data) return;
    try {
      await navigator.clipboard.writeText(buildNeonSummary(data));
      setCopiedSummary(true);
      setTimeout(() => setCopiedSummary(false), 2000);
    } catch {
      setError("Gagal menyalin ringkasan ke clipboard.");
    }
  }

  const history = useMemo<AnalyticsInsightRecord[]>(() => {
    if (data?.insight_history && data.insight_history.length > 0) return data.insight_history;
    if (data?.last_insight) return [data.last_insight];
    return [];
  }, [data]);

  const activeInsightRec = history[selectedHistoryIdx] ?? history[0] ?? null;
  const prevInsightRec = history[selectedHistoryIdx + 1] ?? null;
  const insight = activeInsightRec?.insight ?? null;
  const scoreDelta =
    insight && prevInsightRec?.insight
      ? insight.score - prevInsightRec.insight.score
      : null;

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-[#182235] p-3.5 sm:flex-row sm:items-center sm:justify-between sm:p-4">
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
            onClick={handleCopySummary}
            disabled={!data}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#121926] px-3.5 py-2 text-xs font-bold text-[#CBD5E1] transition hover:border-[#08E8F8]/40 hover:text-[#08E8F8] disabled:opacity-50"
            title="Salin ringkasan metrik untuk dianalisa di AGY/Neon"
          >
            {copiedSummary ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            {copiedSummary ? "Tersalin!" : "Copy Ringkasan"}
          </button>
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
          Menarik metrik terbaru dari YouTube, Facebook, Instagram, &amp; TikTok...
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
              <p className="mt-2 text-xl font-black text-[#F8FAFC] sm:text-2xl">
                {fmtNum(data.summary.total_followers)}
              </p>
              <p className="mt-0.5 text-[11px] text-[#94A3B8]">YT + FB + IG + TikTok</p>
            </div>
            <div className="rounded-2xl border border-white/10 bg-[#182235] p-4">
              <div className="flex items-center gap-2 text-[11px] font-bold text-[#94A3B8]">
                <Eye className="h-3.5 w-3.5 text-[#FF8A00]" />
                TOTAL VIEWS
              </div>
              <p className="mt-2 text-xl font-black text-[#F8FAFC] sm:text-2xl">
                {fmtNum(data.summary.total_views)}
              </p>
              <p className="mt-0.5 text-[11px] text-[#94A3B8]">YT + FB + IG + TikTok</p>
            </div>
            <div className="rounded-2xl border border-white/10 bg-[#182235] p-4">
              <div className="flex items-center gap-2 text-[11px] font-bold text-[#94A3B8]">
                <Heart className="h-3.5 w-3.5 text-pink-400" />
                INTERAKSI (RECENT)
              </div>
              <p className="mt-2 text-xl font-black text-[#F8FAFC] sm:text-2xl">
                {fmtNum(data.summary.total_likes)}
              </p>
              <p className="mt-0.5 text-[11px] text-[#94A3B8]">
                {fmtNum(data.summary.total_comments)} komen · {fmtNum(data.summary.total_shares ?? 0)}{" "}
                share · {fmtNum(data.summary.total_saved ?? 0)} save
              </p>
            </div>
            <div className="rounded-2xl border border-white/10 bg-[#182235] p-4">
              <div className="flex items-center gap-2 text-[11px] font-bold text-[#94A3B8]">
                <Video className="h-3.5 w-3.5 text-emerald-400" />
                KONTEN DIANALISA
              </div>
              <p className="mt-2 text-xl font-black text-[#F8FAFC] sm:text-2xl">
                {fmtNum(data.summary.total_videos_fetched)}
              </p>
              <p className="mt-0.5 text-[11px] text-[#94A3B8]">
                {(data.clip_matrix ?? []).length} klip unik lintas platform
              </p>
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
                        <span
                          className={`rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${meta.badgeClass}`}
                        >
                          {meta.label}
                        </span>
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

          {/* Trend Chart */}
          <TrendChart snapshots={data.snapshots ?? []} />

          {/* AI Insight Panel with History */}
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
                    {activeInsightRec
                      ? `${activeInsightRec.model} · ${activeInsightRec.tokens_used} token · ${fmtWib(activeInsightRec.created_at)}`
                      : "Baca pola performa lintas platform dan beri rekomendasi konten berikutnya"}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {history.length > 1 && (
                  <select
                    value={selectedHistoryIdx}
                    onChange={(e) => setSelectedHistoryIdx(Number(e.target.value))}
                    className="rounded-xl border border-white/15 bg-[#121926] px-2.5 py-1.5 text-[11px] font-bold text-[#CBD5E1] focus:border-[#08E8F8] focus:outline-none"
                  >
                    {history.map((h, idx) => (
                      <option key={`${h.id ?? idx}:${h.created_at}`} value={idx}>
                        {idx === 0 ? "Terbaru · " : ""}
                        {fmtWib(h.created_at)} (Skor {h.insight?.score ?? "-"})
                      </option>
                    ))}
                  </select>
                )}
                {insight && (
                  <div
                    className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1 text-xs font-extrabold ${scoreColor(insight.score)}`}
                  >
                    <span>Skor {insight.score}/100</span>
                    {scoreDelta !== null && scoreDelta !== 0 && (
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] ${
                          scoreDelta > 0
                            ? "bg-emerald-500/25 text-emerald-200"
                            : "bg-rose-500/25 text-rose-200"
                        }`}
                      >
                        {scoreDelta > 0 ? `+${scoreDelta}` : scoreDelta}
                      </span>
                    )}
                    <span className="opacity-80">· {insight.grade_label}</span>
                  </div>
                )}
              </div>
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
                  <strong className="text-[#FF8A00]">Analisa AI</strong> atau{" "}
                  <strong className="text-[#08E8F8]">Copy Ringkasan</strong> untuk analisa di AGY/Neon.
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

          {/* Repurpose Winners (4 platforms) */}
          {data.repurpose_opportunities && data.repurpose_opportunities.length > 0 && (
            <div className="rounded-2xl border border-[#FF8A00]/30 bg-[#182235] p-5">
              <h2 className="text-sm font-extrabold text-[#FFB347]">
                Peluang Repurpose Pemenang (4 Platform)
              </h2>
              <p className="mt-0.5 text-[11px] text-[#94A3B8]">
                Video berperforma tinggi dari YT/FB/IG/TikTok yang belum terdeteksi di platform lain.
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
                        <span
                          className={`rounded border px-1.5 py-0.5 ${PLATFORM_META[op.source_platform].badgeClass}`}
                        >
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

          {/* Best Time + Duration/Format + Creator ROI Leaderboard */}
          <InsightsBreakdown
            timePerformance={data.time_performance}
            durationFormatStats={data.duration_format_stats}
            creatorLeaderboard={data.creator_leaderboard}
          />

          {/* Content Performance (Matrix Per Klip + All Videos) */}
          <ContentPerformanceSection
            videos={data.videos}
            clipMatrix={data.clip_matrix ?? []}
            onOpenContent={onOpenContent}
          />
        </>
      ) : null}
    </div>
  );
}
