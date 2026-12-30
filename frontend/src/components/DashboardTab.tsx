import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Brain,
  CalendarClock,
  CheckCircle2,
  Clapperboard,
  Cookie,
  Cpu,
  FolderKanban,
  HardDrive,
  Send,
  Settings,
  Sparkles,
} from "lucide-react";
import { api } from "../api";
import type { ContentItem, DashboardSummary, HealthInfo, Job } from "../types";
import type { TabKey } from "../router";

interface Props {
  jobs: Job[];
  contents: ContentItem[];
  health: HealthInfo | null;
  onNavigate: (tab: TabKey) => void;
  onOpenJob: (id: string) => void;
  onOpenContent: (id: string) => void;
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

function formatRelative(iso: string): string {
  if (!iso) return "belum pernah";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const diff = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  if (diff < 60) return "baru saja";
  if (diff < 3600) return `${Math.floor(diff / 60)} mnt lalu`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} jam lalu`;
  return `${Math.floor(diff / 86400)} hari lalu`;
}

function scoreStyle(score: number): string {
  if (score >= 80) return "border-emerald-400/40 bg-emerald-500/15 text-emerald-300";
  if (score >= 60) return "border-[#FF8A00]/40 bg-[#FF8A00]/15 text-[#FFA940]";
  return "border-rose-400/40 bg-rose-500/15 text-rose-300";
}

const JOB_STATUS_BADGE: Record<string, string> = {
  queued: "bg-slate-500/20 text-slate-300",
  running: "bg-sky-500/20 text-sky-300",
  awaiting_plan: "bg-fuchsia-500/20 text-fuchsia-300",
  review: "bg-amber-500/20 text-amber-300",
  uploading: "bg-indigo-500/20 text-indigo-300",
  done: "bg-emerald-500/20 text-emerald-300",
  failed: "bg-red-500/20 text-red-300",
  stopped: "bg-orange-500/20 text-orange-300",
};

export function DashboardTab({
  jobs,
  contents,
  health,
  onNavigate,
  onOpenJob,
  onOpenContent,
}: Props) {
  const [summary, setSummary] = useState<DashboardSummary | null>(null);

  useEffect(() => {
    let active = true;
    const load = () => {
      api
        .getDashboard()
        .then((res) => {
          if (active) setSummary(res);
        })
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, 15000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  const stats = useMemo(() => {
    const runningJobs = jobs.filter((j) => j.status === "running" || j.status === "uploading");
    const queuedJobs = jobs.filter((j) => j.status === "queued");
    const awaitingJobs = jobs.filter((j) => j.status === "awaiting_plan");
    const reviewJobs = jobs.filter((j) => j.status === "review");
    const failedJobs = jobs.filter((j) => j.status === "failed");

    const savedContents = contents.filter((c) => c.status === "saved");
    const savedVideo = savedContents.filter((c) => !c.media_type || c.media_type === "video").length;
    const savedPhoto = savedContents.length - savedVideo;
    const savedPodcast = savedContents.filter((c) => c.niche === "podcast").length;
    const savedGaming = savedContents.filter((c) => c.niche === "gaming").length;

    const scheduled = contents
      .filter((c) => c.status === "scheduled" || c.status === "publishing")
      .sort((a, b) => (a.scheduled_at || "").localeCompare(b.scheduled_at || ""));
    const failedContents = contents.filter((c) => c.status === "failed");
    const overdueCount = scheduled.filter((c) => {
      const t = Date.parse(c.scheduled_at || "");
      return !Number.isNaN(t) && t < Date.now();
    }).length;

    return {
      runningJobs,
      queuedJobs,
      awaitingJobs,
      reviewJobs,
      failedJobs,
      savedContents,
      savedVideo,
      savedPhoto,
      savedPodcast,
      savedGaming,
      scheduled,
      failedContents,
      overdueCount,
    };
  }, [jobs, contents]);

  const podcastSlots = summary?.slots_today?.podcast ?? 0;
  const gamingSlots = summary?.slots_today?.gaming ?? 0;
  const pub7d = summary?.published_7d ?? { total: 0, api: 0, manual: 0, video: 0, photo: 0 };

  const hasAlerts =
    stats.awaitingJobs.length > 0 ||
    stats.reviewJobs.length > 0 ||
    stats.failedJobs.length > 0 ||
    stats.failedContents.length > 0 ||
    stats.overdueCount > 0;

  return (
    <div className="space-y-6">
      {/* Header + Quick Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-black tracking-tight text-[#F8FAFC]">
            Ringkasan Studio
          </h1>
          <p className="mt-0.5 text-xs text-[#94A3B8]">
            Pantau antrean klip, slot jadwal harian (12:00 &amp; 19:00 WIB), dan kesehatan VPS.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate("generate")}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#08E8F8] px-3.5 py-2 text-xs font-extrabold text-[#0B111E] hover:bg-[#3EEFFF]"
          >
            <Sparkles className="h-3.5 w-3.5" /> Generate Baru
          </button>
          <button
            type="button"
            onClick={() => onNavigate("schedule")}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#182235] px-3.5 py-2 text-xs font-bold text-[#F8FAFC] hover:border-[#08E8F8]/50"
          >
            <CalendarClock className="h-3.5 w-3.5 text-[#08E8F8]" /> Kelola Jadwal
          </button>
        </div>
      </div>

      {/* Action-First Strip: Daily Slots + Alerts */}
      <div className="grid gap-3 md:grid-cols-12">
        <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-white/10 bg-[#182235] px-4 py-3 md:col-span-5">
          <div className="text-[11px] font-bold tracking-wider text-[#94A3B8] uppercase">
            Slot Hari Ini
          </div>
          {(
            [
              { niche: "podcast", label: "Podcast", count: podcastSlots, color: "#FF8A00" },
              { niche: "gaming", label: "Gaming", count: gamingSlots, color: "#08E8F8" },
            ] as const
          ).map((s) => (
            <button
              key={s.niche}
              type="button"
              onClick={() => onNavigate("schedule")}
              className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-extrabold transition ${
                s.count >= 2
                  ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300"
                  : "border-amber-400/35 bg-amber-500/10 text-amber-200 hover:border-amber-300"
              }`}
            >
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: s.color }} />
              {s.label}: {s.count}/2
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-white/10 bg-[#182235] px-4 py-3 md:col-span-7">
          {!hasAlerts ? (
            <span className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-300">
              <CheckCircle2 className="h-4 w-4" /> Semua aman — tidak ada antrean menunggu atau error.
            </span>
          ) : (
            <>
              {stats.awaitingJobs.length > 0 && (
                <button
                  type="button"
                  onClick={() => onOpenJob(stats.awaitingJobs[0].id)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-fuchsia-400/40 bg-fuchsia-500/15 px-3 py-1 text-xs font-bold text-fuchsia-200 hover:bg-fuchsia-500/25"
                >
                  <Brain className="h-3.5 w-3.5" />
                  {stats.awaitingJobs.length} tunggu AGY (/nukil)
                </button>
              )}
              {stats.reviewJobs.length > 0 && (
                <button
                  type="button"
                  onClick={() => onOpenJob(stats.reviewJobs[0].id)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/40 bg-amber-500/15 px-3 py-1 text-xs font-bold text-amber-200 hover:bg-amber-500/25"
                >
                  <Clapperboard className="h-3.5 w-3.5" />
                  {stats.reviewJobs.length} siap review
                </button>
              )}
              {(stats.failedJobs.length > 0 || stats.failedContents.length > 0) && (
                <button
                  type="button"
                  onClick={() =>
                    stats.failedJobs.length > 0
                      ? onOpenJob(stats.failedJobs[0].id)
                      : onOpenContent(stats.failedContents[0].id)
                  }
                  className="inline-flex items-center gap-1.5 rounded-full border border-red-400/40 bg-red-500/15 px-3 py-1 text-xs font-bold text-red-200 hover:bg-red-500/25"
                >
                  <AlertTriangle className="h-3.5 w-3.5" />
                  {stats.failedJobs.length + stats.failedContents.length} gagal
                </button>
              )}
              {stats.overdueCount > 0 && (
                <button
                  type="button"
                  onClick={() => onNavigate("schedule")}
                  className="inline-flex items-center gap-1.5 rounded-full border border-orange-400/40 bg-orange-500/15 px-3 py-1 text-xs font-bold text-orange-200 hover:bg-orange-500/25"
                >
                  <AlertTriangle className="h-3.5 w-3.5" />
                  {stats.overdueCount} lewat jadwal
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* 4 Summary Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => onNavigate("jobs")}
          className="rounded-2xl border border-white/10 bg-[#182235] p-4 text-left transition hover:border-[#08E8F8]/40"
        >
          <div className="flex items-center gap-2 text-[11px] font-bold text-[#94A3B8]">
            <Clapperboard className="h-3.5 w-3.5 text-sky-400" />
            PIPELINE AKTIF
          </div>
          <p className="mt-2 text-2xl font-black text-[#F8FAFC]">
            {stats.runningJobs.length + stats.queuedJobs.length}
          </p>
          <p className="mt-0.5 truncate text-[11px] text-[#94A3B8]">
            {stats.runningJobs.length > 0
              ? `${stats.runningJobs[0].step} · ${stats.runningJobs[0].progress}%`
              : `${stats.queuedJobs.length} antrean · ${stats.awaitingJobs.length} AGY`}
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate("content")}
          className="rounded-2xl border border-white/10 bg-[#182235] p-4 text-left transition hover:border-[#08E8F8]/40"
        >
          <div className="flex items-center gap-2 text-[11px] font-bold text-[#94A3B8]">
            <FolderKanban className="h-3.5 w-3.5 text-emerald-400" />
            STOK SIAP TAYANG
          </div>
          <p className="mt-2 text-2xl font-black text-[#F8FAFC]">
            {stats.savedContents.length}
          </p>
          <p className="mt-0.5 text-[11px] text-[#94A3B8]">
            {stats.savedVideo} video · {stats.savedPhoto} foto ({stats.savedPodcast}P / {stats.savedGaming}G)
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate("schedule")}
          className="rounded-2xl border border-white/10 bg-[#182235] p-4 text-left transition hover:border-[#08E8F8]/40"
        >
          <div className="flex items-center gap-2 text-[11px] font-bold text-[#94A3B8]">
            <CalendarClock className="h-3.5 w-3.5 text-[#08E8F8]" />
            ANTREAN UPLOAD
          </div>
          <p className="mt-2 text-2xl font-black text-[#F8FAFC]">
            {stats.scheduled.length}
          </p>
          <p className="mt-0.5 truncate text-[11px] text-[#94A3B8]">
            {stats.scheduled[0]
              ? `Terdekat: ${formatWibShort(stats.scheduled[0].scheduled_at)}`
              : "Siap AGY / Manual (API Off)"}
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate("published")}
          className="rounded-2xl border border-white/10 bg-[#182235] p-4 text-left transition hover:border-[#08E8F8]/40"
        >
          <div className="flex items-center gap-2 text-[11px] font-bold text-[#94A3B8]">
            <Send className="h-3.5 w-3.5 text-[#FF8A00]" />
            TERBIT 7 HARI
          </div>
          <p className="mt-2 text-2xl font-black text-[#F8FAFC]">{pub7d.total}</p>
          <p className="mt-0.5 text-[11px] text-[#94A3B8]">
            API: {pub7d.api} · Manual: {pub7d.manual} ({pub7d.video}V/{pub7d.photo}F)
          </p>
        </button>
      </div>

      {/* 2-Column Operational Lists */}
      <div className="grid gap-5 lg:grid-cols-2">
        {/* Upcoming Schedule */}
        <div className="rounded-3xl border border-white/10 bg-[#182235] p-5">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-sm font-extrabold text-[#F8FAFC]">Antrean Upload Terdekat (AGY / Manual)</h2>
            <button
              type="button"
              onClick={() => onNavigate("schedule")}
              className="inline-flex items-center gap-1 text-xs font-bold text-[#08E8F8] hover:underline"
            >
              Semua <ArrowRight className="h-3 w-3" />
            </button>
          </div>
          {stats.scheduled.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-white/10 py-8 text-center text-xs text-[#94A3B8]">
              Belum ada konten terjadwal.
            </p>
          ) : (
            <div className="space-y-2.5">
              {stats.scheduled.slice(0, 5).map((item) => {
                const isPhoto = item.media_type === "photo" || item.media_type === "carousel";
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onOpenContent(item.id)}
                    className="flex w-full items-center gap-3 rounded-2xl border border-white/10 bg-[#121926] p-2.5 text-left transition hover:border-[#08E8F8]/40"
                  >
                    {item.thumb ? (
                      <img
                        src={`/api/contents/${item.id}/files/${item.thumb}?v=${item.clip?.rev || 1}`}
                        alt={item.title_hook}
                        className="h-14 w-10 shrink-0 rounded-lg object-cover"
                      />
                    ) : (
                      <div className="flex h-14 w-10 shrink-0 items-center justify-center rounded-lg bg-[#182235] text-[9px] font-bold text-[#64748B]">
                        {isPhoto ? "4:5" : "9:16"}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className="text-[10px] font-extrabold uppercase"
                          style={{ color: item.niche === "podcast" ? "#FFA940" : "#3EEFFF" }}
                        >
                          {item.niche}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                            isPhoto
                              ? "bg-fuchsia-500/20 text-fuchsia-200"
                              : "bg-slate-500/20 text-slate-300"
                          }`}
                        >
                          {item.media_type || "video"}
                        </span>
                      </div>
                      <p className="mt-0.5 truncate text-xs font-bold text-[#F8FAFC]">
                        {item.title_hook || item.headline || item.clip_id}
                      </p>
                      <p className="text-[11px] text-[#94A3B8]">
                        {formatWibShort(item.scheduled_at)} · {(item.platforms || []).map((p) => p.toUpperCase()).join(", ")}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Recent Jobs */}
        <div className="rounded-3xl border border-white/10 bg-[#182235] p-5">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-sm font-extrabold text-[#F8FAFC]">Job Terbaru</h2>
            <button
              type="button"
              onClick={() => onNavigate("jobs")}
              className="inline-flex items-center gap-1 text-xs font-bold text-[#08E8F8] hover:underline"
            >
              Semua <ArrowRight className="h-3 w-3" />
            </button>
          </div>
          {jobs.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-white/10 py-8 text-center text-xs text-[#94A3B8]">
              Belum ada job diproses.
            </p>
          ) : (
            <div className="space-y-2.5">
              {jobs.slice(0, 5).map((j) => (
                <button
                  key={j.id}
                  type="button"
                  onClick={() => onOpenJob(j.id)}
                  className="block w-full rounded-2xl border border-white/10 bg-[#121926] p-3 text-left transition hover:border-[#08E8F8]/40"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className="text-[10px] font-extrabold uppercase"
                        style={{ color: j.niche === "podcast" ? "#FFA940" : "#3EEFFF" }}
                      >
                        {j.niche}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                          JOB_STATUS_BADGE[j.status] || "bg-slate-500/20 text-slate-300"
                        }`}
                      >
                        {j.status}
                      </span>
                    </div>
                    <span className="text-[11px] font-semibold text-[#94A3B8]">
                      {(j.clips || []).length}V{(j.photos || []).length > 0 ? ` · ${(j.photos || []).length}F` : ""}
                    </span>
                  </div>
                  <p className="mt-1 truncate text-xs font-bold text-[#F8FAFC]">
                    {j.video_title || j.source_url}
                  </p>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#182235]">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${j.progress}%`,
                        backgroundColor: j.niche === "podcast" ? "#FF8A00" : "#08E8F8",
                      }}
                    />
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Strip: Cached Analytics Scores + VPS Health */}
      <div className="grid gap-5 lg:grid-cols-12">
        <div className="rounded-3xl border border-white/10 bg-[#182235] p-5 lg:col-span-6">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-extrabold text-[#F8FAFC]">
              <BarChart3 className="h-4 w-4 text-[#FF8A00]" />
              Skor Analisa Terakhir
            </h2>
            <button
              type="button"
              onClick={() => onNavigate("analytics")}
              className="inline-flex items-center gap-1 text-xs font-bold text-[#08E8F8] hover:underline"
            >
              Buka Analytics <ArrowRight className="h-3 w-3" />
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {(["podcast", "gaming"] as const).map((n) => {
              const rec = summary?.insights?.[n];
              return (
                <div
                  key={n}
                  className="rounded-2xl border border-white/10 bg-[#121926] p-3.5"
                >
                  <div className="flex items-center justify-between">
                    <span
                      className="text-xs font-extrabold uppercase"
                      style={{ color: n === "podcast" ? "#FFA940" : "#3EEFFF" }}
                    >
                      Nukil {n}
                    </span>
                    {rec ? (
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-extrabold ${scoreStyle(rec.insight.score)}`}
                      >
                        {rec.insight.score}/100
                      </span>
                    ) : (
                      <span className="text-[10px] text-[#64748B]">Belum ada</span>
                    )}
                  </div>
                  <p className="mt-1.5 line-clamp-2 text-[11px] text-[#94A3B8]">
                    {rec?.insight.summary || "Buka tab Analytics lalu jalankan analisa."}
                  </p>
                </div>
              );
            })}
          </div>
        </div>

        <div className="rounded-3xl border border-white/10 bg-[#182235] p-5 lg:col-span-6">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-extrabold text-[#F8FAFC]">
              <HardDrive className="h-4 w-4 text-[#08E8F8]" />
              Kesehatan VPS &amp; Scan
            </h2>
            <button
              type="button"
              onClick={() => onNavigate("settings")}
              className="inline-flex items-center gap-1 text-xs font-bold text-[#94A3B8] hover:text-[#F8FAFC]"
            >
              <Settings className="h-3.5 w-3.5" /> Settings
            </button>
          </div>
          <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
            <div className="rounded-xl border border-white/10 bg-[#121926] p-3">
              <p className="flex items-center gap-1 text-[10px] font-semibold text-[#94A3B8]">
                <HardDrive className="h-3 w-3" /> Disk Free
              </p>
              <p className={`mt-1 font-extrabold ${(health?.disk_free_gb ?? 99) < 8 ? "text-amber-300" : "text-[#F8FAFC]"}`}>
                {health ? `${health.disk_free_gb} GB` : "-"}
              </p>
            </div>
            <div className="rounded-xl border border-white/10 bg-[#121926] p-3">
              <p className="flex items-center gap-1 text-[10px] font-semibold text-[#94A3B8]">
                <Cpu className="h-3 w-3" /> RAM
              </p>
              <p className="mt-1 font-extrabold text-[#F8FAFC]">
                {health && health.ram_total_mb ? `${Math.round((health.ram_used_mb / health.ram_total_mb) * 100)}%` : "-"}
              </p>
            </div>
            <div className="rounded-xl border border-white/10 bg-[#121926] p-3">
              <p className="flex items-center gap-1 text-[10px] font-semibold text-[#94A3B8]">
                <Cookie className="h-3 w-3" /> Cookies
              </p>
              <p className={`mt-1 font-extrabold ${health?.cookies_present ? "text-emerald-300" : "text-amber-300"}`}>
                {health ? (health.cookies_present ? "OK" : "Kosong") : "-"}
              </p>
            </div>
            <div className="rounded-xl border border-white/10 bg-[#121926] p-3">
              <p className="flex items-center gap-1 text-[10px] font-semibold text-[#94A3B8]">
                <Send className="h-3 w-3" /> Telegram
              </p>
              <p className={`mt-1 font-extrabold ${health?.telegram_configured ? "text-emerald-300" : "text-[#94A3B8]"}`}>
                {health ? (health.telegram_configured ? "Aktif" : "Off") : "-"}
              </p>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#94A3B8]">
            <span>
              Scan Podcast: <strong className="text-[#CBD5E1]">{formatRelative(summary?.scan_meta?.podcast?.scanned_at || "")}</strong>
              {" · "}
              Scan Gaming: <strong className="text-[#CBD5E1]">{formatRelative(summary?.scan_meta?.gaming?.scanned_at || "")}</strong>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
