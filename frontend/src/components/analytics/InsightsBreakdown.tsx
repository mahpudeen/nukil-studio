import { useMemo, useState } from "react";
import { Award, Clock, Layers, Timer } from "lucide-react";
import type {
  AnalyticsCreatorLeaderboardItem,
  AnalyticsDurationFormatStats,
  AnalyticsPlatformKey,
  AnalyticsTimePerformance,
} from "../../types";

type TimePlatformFilter = "all" | AnalyticsPlatformKey;
type CreatorSortKey = "avg_views" | "total_views" | "video_count";

const PLATFORM_BADGE: Record<AnalyticsPlatformKey, { label: string; cls: string }> = {
  youtube: { label: "YT", cls: "border-rose-500/40 bg-rose-500/15 text-rose-300" },
  facebook: { label: "FB", cls: "border-blue-500/40 bg-blue-500/15 text-blue-300" },
  instagram: { label: "IG", cls: "border-pink-500/40 bg-pink-500/15 text-pink-300" },
  tiktok: { label: "TT", cls: "border-[#08E8F8]/40 bg-[#08E8F8]/15 text-[#08E8F8]" },
};

function fmtNum(val: number | null | undefined): string {
  if (val === null || val === undefined) return "—";
  return val.toLocaleString("id-ID");
}

interface InsightsBreakdownProps {
  timePerformance?: AnalyticsTimePerformance;
  durationFormatStats?: AnalyticsDurationFormatStats;
  creatorLeaderboard?: AnalyticsCreatorLeaderboardItem[];
}

export function InsightsBreakdown({
  timePerformance,
  durationFormatStats,
  creatorLeaderboard = [],
}: InsightsBreakdownProps) {
  const [timePlat, setTimePlat] = useState<TimePlatformFilter>("all");
  const [creatorSort, setCreatorSort] = useState<CreatorSortKey>("avg_views");

  const timeRows = useMemo(() => {
    if (!timePerformance) return { slots: [], days: [], bestSlotKey: "", bestDayLabel: "" };
    const slots = timePerformance.slots.map((s) => {
      const st = timePlat === "all" ? s : s.by_platform[timePlat];
      return {
        key: s.key,
        label: s.label,
        count: st?.count ?? 0,
        avg_views: st?.avg_views ?? 0,
        views_count: st?.views_count ?? 0,
      };
    });
    const days = timePerformance.days.map((d) => {
      const st = timePlat === "all" ? d : d.by_platform[timePlat];
      return {
        label: d.label,
        count: st?.count ?? 0,
        avg_views: st?.avg_views ?? 0,
        views_count: st?.views_count ?? 0,
      };
    });
    const pickBest = <T extends { avg_views: number; views_count: number }>(
      arr: T[],
      getKey: (x: T) => string
    ) => {
      const cands =
        arr.filter((r) => r.views_count >= 2 && r.avg_views > 0).length > 0
          ? arr.filter((r) => r.views_count >= 2 && r.avg_views > 0)
          : arr.filter((r) => r.views_count >= 1 && r.avg_views > 0);
      if (!cands.length) return "";
      const best = [...cands].sort((a, b) => b.avg_views - a.avg_views)[0];
      return getKey(best);
    };
    return {
      slots,
      days,
      bestSlotKey: pickBest(slots, (x) => x.key),
      bestDayLabel: pickBest(days, (x) => x.label),
    };
  }, [timePerformance, timePlat]);

  const sortedCreators = useMemo(() => {
    return [...creatorLeaderboard].sort((a, b) => {
      if (creatorSort === "total_views") return b.total_views - a.total_views;
      if (creatorSort === "video_count")
        return b.video_count - a.video_count || b.total_views - a.total_views;
      return b.avg_views - a.avg_views || b.total_views - a.total_views;
    });
  }, [creatorLeaderboard, creatorSort]);

  const maxSlotAvg = Math.max(1, ...timeRows.slots.map((s) => s.avg_views));
  const maxDayAvg = Math.max(1, ...timeRows.days.map((d) => d.avg_views));
  const maxDurAvg = Math.max(
    1,
    ...(durationFormatStats?.by_duration.map((d) => d.avg_views) ?? [1])
  );

  return (
    <div className="space-y-5">
      {/* Row 1: Best Time + Duration & Format */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* Jam & Hari Upload Terbaik (WIB) */}
        <div className="rounded-2xl border border-white/10 bg-[#182235] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-[#08E8F8]/35 bg-[#08E8F8]/15 text-[#08E8F8]">
                <Clock className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-extrabold text-[#F8FAFC]">
                  Jam &amp; Hari Upload Paling Gacor (WIB)
                </h2>
                <p className="text-[11px] text-[#94A3B8]">
                  Rata-rata views berdasarkan waktu upload nyata
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-1">
              {(
                [
                  { key: "all", label: "Semua" },
                  { key: "youtube", label: "YT" },
                  { key: "facebook", label: "FB" },
                  { key: "instagram", label: "IG" },
                  { key: "tiktok", label: "TT" },
                ] as { key: TimePlatformFilter; label: string }[]
              ).map((it) => (
                <button
                  key={it.key}
                  type="button"
                  onClick={() => setTimePlat(it.key)}
                  className={`rounded-md border px-2 py-0.5 text-[10px] font-bold transition ${
                    timePlat === it.key
                      ? "border-[#08E8F8]/50 bg-[#08E8F8]/15 text-[#08E8F8]"
                      : "border-white/10 bg-[#121926] text-[#94A3B8] hover:text-[#F8FAFC]"
                  }`}
                >
                  {it.label}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-4 space-y-2">
            {timeRows.slots.map((s) => {
              const pct = s.avg_views > 0 ? Math.max(4, (s.avg_views / maxSlotAvg) * 100) : 0;
              const isBest = s.key === timeRows.bestSlotKey;
              return (
                <div key={s.key} className="space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className={isBest ? "font-extrabold text-[#FF8A00]" : "text-[#CBD5E1]"}>
                      {s.label}
                      {isBest && (
                        <span className="ml-1.5 rounded bg-[#FF8A00]/20 px-1.5 py-0.5 text-[9px] font-extrabold text-[#FF8A00]">
                          TERBAIK
                        </span>
                      )}
                    </span>
                    <span className="text-[#94A3B8]">
                      <strong className="text-[#F8FAFC]">{fmtNum(s.avg_views)}</strong> avg ·{" "}
                      {s.count} konten
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-[#121926]">
                    <div
                      className={`h-full rounded-full transition-all ${
                        isBest ? "bg-[#FF8A00]" : "bg-[#08E8F8]/70"
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <div className="mt-4 border-t border-white/10 pt-4">
            <p className="mb-2 text-[10px] font-bold tracking-wider text-[#94A3B8] uppercase">
              Performa per Hari (WIB)
            </p>
            <div className="grid grid-cols-7 gap-1 sm:gap-1.5">
              {timeRows.days.map((d) => {
                const hPct = d.avg_views > 0 ? Math.max(10, (d.avg_views / maxDayAvg) * 100) : 0;
                const isBest = d.label === timeRows.bestDayLabel;
                return (
                  <div
                    key={d.label}
                    className={`flex flex-col items-center rounded-lg border p-1 sm:p-1.5 ${
                      isBest
                        ? "border-[#FF8A00]/45 bg-[#FF8A00]/10"
                        : "border-white/5 bg-[#121926]/80"
                    }`}
                  >
                    <div className="flex h-12 w-full items-end justify-center">
                      <div
                        className={`w-full max-w-[20px] rounded-t ${
                          isBest ? "bg-[#FF8A00]" : "bg-[#08E8F8]/60"
                        }`}
                        style={{ height: `${hPct}%` }}
                        title={`${d.label}: ${fmtNum(d.avg_views)} avg (${d.count} konten)`}
                      />
                    </div>
                    <span
                      className={`mt-1 text-[10px] font-bold ${
                        isBest ? "text-[#FF8A00]" : "text-[#CBD5E1]"
                      }`}
                    >
                      {d.label}
                    </span>
                    <span className="text-[9px] text-[#94A3B8]">{d.count}</span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Durasi Sweet-Spot & Format */}
        <div className="rounded-2xl border border-white/10 bg-[#182235] p-5">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-[#FF8A00]/35 bg-[#FF8A00]/15 text-[#FF8A00]">
              <Timer className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-extrabold text-[#F8FAFC]">
                Durasi Sweet-Spot &amp; Format
              </h2>
              <p className="text-[11px] text-[#94A3B8]">
                Bucket durasi terbaik &amp; perbandingan Video vs Foto/Carousel
              </p>
            </div>
          </div>

          <div className="mt-4 space-y-2.5">
            {(durationFormatStats?.by_duration ?? []).map((b) => {
              const pct = b.avg_views > 0 ? Math.max(4, (b.avg_views / maxDurAvg) * 100) : 0;
              const isBest = b.key === durationFormatStats?.best_duration;
              return (
                <div key={b.key} className="space-y-1">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className={isBest ? "font-extrabold text-[#FF8A00]" : "text-[#CBD5E1]"}>
                      {b.label}
                      {isBest && (
                        <span className="ml-1.5 rounded bg-[#FF8A00]/20 px-1.5 py-0.5 text-[9px] font-extrabold text-[#FF8A00]">
                          SWEET SPOT
                        </span>
                      )}
                    </span>
                    <span className="text-[#94A3B8]">
                      <strong className="text-[#F8FAFC]">{fmtNum(b.avg_views)}</strong> avg · med{" "}
                      {fmtNum(b.median_views)} · {b.avg_engagement_rate}% eng ({b.count})
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-[#121926]">
                    <div
                      className={`h-full rounded-full transition-all ${
                        isBest ? "bg-[#FF8A00]" : "bg-emerald-400/75"
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
            <p className="text-[10px] text-[#64748B]">
              * Durasi tersedia dari YouTube, Facebook, &amp; TikTok (API Instagram tidak
              menyertakan durasi).
            </p>
          </div>

          <div className="mt-4 border-t border-white/10 pt-4">
            <div className="mb-2.5 flex items-center gap-1.5 text-[10px] font-bold tracking-wider text-[#94A3B8] uppercase">
              <Layers className="h-3.5 w-3.5" />
              Perbandingan Format
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              {(durationFormatStats?.by_format ?? []).map((f) => (
                <div
                  key={f.format}
                  className="rounded-xl border border-white/10 bg-[#121926]/80 p-3"
                >
                  <p className="text-[11px] font-extrabold text-[#F8FAFC]">{f.label}</p>
                  <p className="mt-0.5 text-[10px] text-[#94A3B8]">{f.count} konten</p>
                  <p className="mt-2 text-sm font-black text-[#08E8F8]">
                    {f.count > 0 ? fmtNum(f.avg_views) : "—"}
                  </p>
                  <p className="text-[10px] text-[#94A3B8]">avg views</p>
                  <p className="mt-1.5 text-[10px] text-[#CBD5E1]">
                    {f.count > 0
                      ? `${f.avg_likes} like · ${f.avg_engagement_rate}% eng`
                      : "Belum ada data"}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Row 2: Creator ROI Leaderboard */}
      <div className="rounded-2xl border border-white/10 bg-[#182235] p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-emerald-400/35 bg-emerald-500/15 text-emerald-300">
              <Award className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-extrabold text-[#F8FAFC]">
                Leaderboard Kreator Sumber (Creator ROI)
              </h2>
              <p className="text-[11px] text-[#94A3B8]">
                Diekstrak otomatis dari data Content &amp; baris kredit <code>Sc:</code> di caption
              </p>
            </div>
          </div>
          <div className="inline-flex rounded-xl border border-white/10 bg-[#121926] p-0.5 text-[11px] font-bold">
            {(
              [
                { key: "avg_views", label: "Avg Views" },
                { key: "total_views", label: "Total Views" },
                { key: "video_count", label: "Konten" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setCreatorSort(opt.key)}
                className={`rounded-lg px-2.5 py-1 transition ${
                  creatorSort === opt.key
                    ? "bg-emerald-400 text-[#0B111E]"
                    : "text-[#94A3B8] hover:text-[#F8FAFC]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {sortedCreators.length === 0 ? (
          <p className="mt-4 rounded-xl border border-dashed border-white/15 bg-[#121926]/60 px-4 py-8 text-center text-xs text-[#94A3B8]">
            Belum ada kreator sumber yang terdeteksi dari kredit <code>Sc:</code> atau metadata
            Content.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-xs">
              <thead>
                <tr className="border-b border-white/10 text-[10px] font-bold tracking-wider text-[#94A3B8] uppercase">
                  <th className="pb-2 pr-2">#</th>
                  <th className="pb-2 pr-3">Kreator</th>
                  <th className="pb-2 pr-3 text-right">Klip</th>
                  <th className="pb-2 pr-3 text-right">Upload</th>
                  <th className="pb-2 pr-3 text-right">Avg Views</th>
                  <th className="pb-2 pr-3 text-right">Total Views</th>
                  <th className="pb-2 pr-3 text-right">Avg Eng</th>
                  <th className="pb-2">Platform Terbaik</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {sortedCreators.map((c, idx) => (
                  <tr key={c.creator} className="hover:bg-white/[0.02]">
                    <td className="py-2.5 pr-2 font-extrabold text-[#94A3B8]">{idx + 1}</td>
                    <td className="py-2.5 pr-3 font-bold text-[#F8FAFC]">{c.creator}</td>
                    <td className="py-2.5 pr-3 text-right text-[#CBD5E1]">{c.clip_count}</td>
                    <td className="py-2.5 pr-3 text-right text-[#CBD5E1]">{c.video_count}</td>
                    <td className="py-2.5 pr-3 text-right font-extrabold text-[#08E8F8]">
                      {fmtNum(c.avg_views)}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-bold text-[#F8FAFC]">
                      {fmtNum(c.total_views)}
                    </td>
                    <td className="py-2.5 pr-3 text-right text-emerald-300">
                      {c.avg_engagement_rate}%
                    </td>
                    <td className="py-2.5">
                      <div className="flex flex-wrap items-center gap-1">
                        {(["youtube", "facebook", "instagram", "tiktok"] as const).map((plat) => {
                          const st = c.by_platform[plat];
                          if (!st) return null;
                          const isBest = plat === c.best_platform;
                          return (
                            <span
                              key={plat}
                              className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-bold ${
                                isBest
                                  ? PLATFORM_BADGE[plat].cls
                                  : "border-white/10 bg-[#121926] text-[#94A3B8]"
                              }`}
                              title={`${plat}: ${st.count} upload, ${fmtNum(st.avg_views)} avg views`}
                            >
                              {PLATFORM_BADGE[plat].label} {fmtNum(st.avg_views)}
                            </span>
                          );
                        })}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
