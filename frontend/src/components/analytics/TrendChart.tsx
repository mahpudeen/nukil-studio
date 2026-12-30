import { useMemo, useState } from "react";
import { TrendingUp } from "lucide-react";
import type { AnalyticsPlatformKey, AnalyticsSnapshotRow } from "../../types";

type MetricKey = "total_views" | "followers";
type RangeDays = 7 | 14 | 30;
type SeriesKey = "total" | AnalyticsPlatformKey;

const SERIES_META: Record<SeriesKey, { label: string; color: string; pill: string }> = {
  total: {
    label: "Total",
    color: "#F8FAFC",
    pill: "border-white/30 bg-white/10 text-[#F8FAFC]",
  },
  youtube: {
    label: "YouTube",
    color: "#FB7185",
    pill: "border-rose-500/40 bg-rose-500/15 text-rose-300",
  },
  facebook: {
    label: "Facebook",
    color: "#60A5FA",
    pill: "border-blue-500/40 bg-blue-500/15 text-blue-300",
  },
  instagram: {
    label: "Instagram",
    color: "#F472B6",
    pill: "border-pink-500/40 bg-pink-500/15 text-pink-300",
  },
  tiktok: {
    label: "TikTok",
    color: "#08E8F8",
    pill: "border-[#08E8F8]/40 bg-[#08E8F8]/15 text-[#08E8F8]",
  },
};

function fmtShort(val: number): string {
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1)}K`;
  return String(Math.round(val));
}

function fmtDateLabel(isoDate: string): string {
  const parts = isoDate.split("-");
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}`;
}

interface TrendChartProps {
  snapshots: AnalyticsSnapshotRow[];
}

export function TrendChart({ snapshots }: TrendChartProps) {
  const [metric, setMetric] = useState<MetricKey>("total_views");
  const [rangeDays, setRangeDays] = useState<RangeDays>(14);
  const [activeSeries, setActiveSeries] = useState<Record<SeriesKey, boolean>>({
    total: true,
    youtube: true,
    facebook: true,
    instagram: true,
    tiktok: true,
  });
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const chartData = useMemo(() => {
    const byDate = new Map<string, Record<SeriesKey, number>>();
    for (const row of snapshots) {
      const d = row.snapshot_date;
      if (!byDate.has(d)) {
        byDate.set(d, { total: 0, youtube: 0, facebook: 0, instagram: 0, tiktok: 0 });
      }
      const bucket = byDate.get(d)!;
      const val = Number(row[metric] ?? 0);
      const p = row.platform as AnalyticsPlatformKey;
      if (p === "youtube" || p === "facebook" || p === "instagram" || p === "tiktok") {
        bucket[p] = val;
      }
    }
    const sortedDates = Array.from(byDate.keys()).sort().slice(-rangeDays);
    const points = sortedDates.map((date) => {
      const b = byDate.get(date)!;
      const total = b.youtube + b.facebook + b.instagram + b.tiktok;
      return { date, ...b, total };
    });

    const enabledKeys = (Object.keys(SERIES_META) as SeriesKey[]).filter((k) => activeSeries[k]);
    let maxVal = 0;
    for (const pt of points) {
      for (const k of enabledKeys) {
        if (pt[k] > maxVal) maxVal = pt[k];
      }
    }
    return { points, enabledKeys, maxVal: maxVal > 0 ? maxVal : 1 };
  }, [snapshots, metric, rangeDays, activeSeries]);

  function toggleSeries(key: SeriesKey) {
    setActiveSeries((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      const anyOn = Object.values(next).some(Boolean);
      return anyOn ? next : prev;
    });
  }

  const width = 760;
  const height = 220;
  const padL = 52;
  const padR = 16;
  const padT = 16;
  const padB = 30;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const { points, enabledKeys, maxVal } = chartData;
  const xFor = (i: number) =>
    points.length <= 1 ? padL + plotW / 2 : padL + (i / (points.length - 1)) * plotW;
  const yFor = (v: number) => padT + plotH - (v / maxVal) * plotH;

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => ({
    val: maxVal * t,
    y: padT + plotH - t * plotH,
  }));

  const hovered = hoverIdx !== null && points[hoverIdx] ? points[hoverIdx] : null;

  return (
    <div className="rounded-2xl border border-white/10 bg-[#182235] p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-[#08E8F8]/35 bg-[#08E8F8]/15 text-[#08E8F8]">
            <TrendingUp className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-extrabold text-[#F8FAFC]">Tren Pertumbuhan Harian</h2>
            <p className="text-[11px] text-[#94A3B8]">
              Snapshot otomatis per hari ({points.length} hari tercatat)
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-white/10 bg-[#121926] p-0.5 text-[11px] font-bold">
            {(
              [
                { key: "total_views", label: "Views" },
                { key: "followers", label: "Followers" },
              ] as const
            ).map((m) => (
              <button
                key={m.key}
                type="button"
                onClick={() => setMetric(m.key)}
                className={`rounded-lg px-2.5 py-1 transition ${
                  metric === m.key
                    ? "bg-[#FF8A00] text-[#0B111E]"
                    : "text-[#94A3B8] hover:text-[#F8FAFC]"
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
          <div className="inline-flex rounded-xl border border-white/10 bg-[#121926] p-0.5 text-[11px] font-bold">
            {([7, 14, 30] as RangeDays[]).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setRangeDays(d)}
                className={`rounded-lg px-2.5 py-1 transition ${
                  rangeDays === d
                    ? "bg-[#08E8F8] text-[#0B111E]"
                    : "text-[#94A3B8] hover:text-[#F8FAFC]"
                }`}
              >
                {d}H
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Series toggles */}
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        {(Object.keys(SERIES_META) as SeriesKey[]).map((key) => {
          const meta = SERIES_META[key];
          const on = activeSeries[key];
          return (
            <button
              key={key}
              type="button"
              onClick={() => toggleSeries(key)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[10px] font-bold transition ${
                on ? meta.pill : "border-white/10 bg-[#121926]/60 text-[#64748B]"
              }`}
            >
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: on ? meta.color : "#475569" }}
              />
              {meta.label}
            </button>
          );
        })}
      </div>

      {points.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-white/15 bg-[#121926]/60 px-4 py-10 text-center text-xs text-[#94A3B8]">
          Belum ada data snapshot harian. Klik <strong>Refresh Data</strong> untuk mulai mencatat
          tren pertumbuhan.
        </div>
      ) : (
        <div className="relative mt-4">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="h-44 w-full overflow-visible sm:h-56"
            onMouseLeave={() => setHoverIdx(null)}
          >
            {/* Horizontal grid */}
            {yTicks.map((t, idx) => (
              <g key={idx}>
                <line
                  x1={padL}
                  y1={t.y}
                  x2={width - padR}
                  y2={t.y}
                  stroke="rgba(255,255,255,0.07)"
                  strokeDasharray={idx === 0 ? undefined : "3 3"}
                />
                <text
                  x={padL - 8}
                  y={t.y + 3}
                  textAnchor="end"
                  fill="#94A3B8"
                  fontSize="10"
                >
                  {fmtShort(t.val)}
                </text>
              </g>
            ))}

            {/* X labels */}
            {points.map((pt, i) => {
              const show =
                points.length <= 10 ||
                i === 0 ||
                i === points.length - 1 ||
                i % Math.ceil(points.length / 8) === 0;
              if (!show) return null;
              return (
                <text
                  key={pt.date}
                  x={xFor(i)}
                  y={height - 8}
                  textAnchor="middle"
                  fill="#94A3B8"
                  fontSize="10"
                >
                  {fmtDateLabel(pt.date)}
                </text>
              );
            })}

            {/* Lines */}
            {enabledKeys.map((key) => {
              const color = SERIES_META[key].color;
              const pathD = points
                .map((pt, i) => `${i === 0 ? "M" : "L"} ${xFor(i).toFixed(1)} ${yFor(pt[key]).toFixed(1)}`)
                .join(" ");
              return (
                <g key={key}>
                  {points.length > 1 && (
                    <path
                      d={pathD}
                      fill="none"
                      stroke={color}
                      strokeWidth={key === "total" ? 2.5 : 1.9}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      opacity={key === "total" ? 0.95 : 0.85}
                    />
                  )}
                  {points.map((pt, i) => (
                    <circle
                      key={`${key}:${pt.date}`}
                      cx={xFor(i)}
                      cy={yFor(pt[key])}
                      r={hoverIdx === i ? 4.5 : points.length === 1 ? 4.5 : 2.5}
                      fill={color}
                    />
                  ))}
                </g>
              );
            })}

            {/* Hover hit columns */}
            {points.map((pt, i) => {
              const cx = xFor(i);
              const colW = points.length <= 1 ? plotW : plotW / (points.length - 1);
              return (
                <g key={`hit:${pt.date}`}>
                  {hoverIdx === i && (
                    <line
                      x1={cx}
                      y1={padT}
                      x2={cx}
                      y2={padT + plotH}
                      stroke="rgba(255,255,255,0.2)"
                      strokeDasharray="3 3"
                    />
                  )}
                  <rect
                    x={Math.max(padL, cx - colW / 2)}
                    y={padT}
                    width={colW}
                    height={plotH}
                    fill="transparent"
                    onMouseEnter={() => setHoverIdx(i)}
                    onClick={() => setHoverIdx(i)}
                  />
                </g>
              );
            })}
          </svg>

          {hovered && (
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-white/10 bg-[#121926] px-3 py-2 text-[11px]">
              <span className="font-extrabold text-[#F8FAFC]">{hovered.date}</span>
              {enabledKeys.map((k) => (
                <span key={k} className="inline-flex items-center gap-1 text-[#CBD5E1]">
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: SERIES_META[k].color }}
                  />
                  <span>{SERIES_META[k].label}:</span>
                  <strong className="text-[#F8FAFC]">{hovered[k].toLocaleString("id-ID")}</strong>
                </span>
              ))}
            </div>
          )}

          {points.length < 2 && (
            <p className="mt-2 text-[11px] text-[#94A3B8]">
              Baru 1 hari snapshot tersimpan. Grafik garis akan otomatis terbentuk mulai hari ke-2.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
