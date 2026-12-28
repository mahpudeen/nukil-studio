import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CalendarCheck2,
  CalendarClock,
  Clapperboard,
  FolderKanban,
  Settings,
  Sparkles,
  Users,
} from "lucide-react";
import { api } from "./api";
import type { ContentItem, HealthInfo, Job } from "./types";
import { GenerateTab } from "./components/GenerateTab";
import { JobsTab } from "./components/JobsTab";
import { ContentTab } from "./components/ContentTab";
import { ScheduleTab } from "./components/ScheduleTab";
import { CreatorsTab } from "./components/CreatorsTab";
import { AutopilotTab } from "./components/AutopilotTab";
import { SettingsTab } from "./components/SettingsTab";

type TabKey = "generate" | "jobs" | "content" | "schedule" | "creators" | "autopilot" | "settings";

const VALID_TABS: TabKey[] = [
  "generate",
  "jobs",
  "content",
  "schedule",
  "creators",
  "autopilot",
  "settings",
];

function getInitialTab(): TabKey {
  const qs = new URLSearchParams(window.location.search);
  if (qs.get("tiktok") === "connected" || qs.get("tiktok_error")) {
    return "settings";
  }
  const tabParam = qs.get("tab") as TabKey | null;
  if (tabParam && VALID_TABS.includes(tabParam)) {
    return tabParam;
  }
  if (qs.get("content")) return "content";
  if (qs.get("job")) return "jobs";
  return "generate";
}

export default function App() {
  const [tab, setTab] = useState<TabKey>(getInitialTab);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [contents, setContents] = useState<ContentItem[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [selectedContentId, setSelectedContentId] = useState<string | null>(null);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [oauthNotice, setOauthNotice] = useState("");
  const [oauthError, setOauthError] = useState("");

  const refresh = useCallback(() => {
    api.listJobs().then((r) => setJobs(r.items)).catch(() => {});
    api.listContents().then((r) => setContents(r.items)).catch(() => {});
    api.health().then(setHealth).catch(() => {});
  }, []);

  useEffect(() => {
    refresh();
    const qs = new URLSearchParams(window.location.search);
    const jid = qs.get("job");
    const cid = qs.get("content");
    const tabParam = qs.get("tab") as TabKey | null;
    const ttOk = qs.get("tiktok");
    const ttErr = qs.get("tiktok_error");
    const ttNiche = qs.get("niche");

    if (ttOk === "connected") {
      setOauthNotice(
        `Akun TikTok Nukil ${ttNiche === "gaming" ? "Gaming" : "Podcast"} berhasil terhubung!`
      );
      setTab("settings");
      window.history.replaceState({}, "", "/");
    } else if (ttErr) {
      setOauthError(ttErr);
      setTab("settings");
      window.history.replaceState({}, "", "/");
    } else if (tabParam && ["generate", "jobs", "content", "schedule", "creators", "autopilot", "settings"].includes(tabParam)) {
      setTab(tabParam);
    } else if (cid) {
      setSelectedContentId(cid);
      setTab("content");
    } else if (jid) {
      setSelectedJobId(jid);
      setTab("jobs");
    }
    const timer = setInterval(refresh, 10000);
    return () => clearInterval(timer);
  }, [refresh]);

  function handleJobCreated(job: Job) {
    setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
    setSelectedJobId(job.id);
    setTab("jobs");
  }

  function handleOpenContent(contentId: string) {
    setSelectedContentId(contentId);
    setTab("content");
  }

  const savedContentMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of contents) {
      m.set(`${c.job_id}:${c.clip_id}`, c.id);
    }
    return m;
  }, [contents]);

  const scheduledCount = useMemo(
    () => contents.filter((c) => c.status === "scheduled" || c.status === "publishing").length,
    [contents]
  );

  const navItems: { key: TabKey; label: string; icon: typeof Sparkles }[] = [
    { key: "generate", label: "Generate", icon: Sparkles },
    { key: "jobs", label: `Jobs (${jobs.length})`, icon: Clapperboard },
    { key: "content", label: `Content (${contents.length})`, icon: FolderKanban },
    { key: "schedule", label: `Schedule (${scheduledCount})`, icon: CalendarCheck2 },
    { key: "creators", label: "Kreator", icon: Users },
    { key: "autopilot", label: "Autopilot", icon: CalendarClock },
    { key: "settings", label: "Settings", icon: Settings },
  ];

  return (
    <div className="min-h-screen bg-[#121926] text-[#F8FAFC]">
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#121926]/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#08E8F8]/40 bg-[#182235] text-sm font-black text-[#FF8A00]">
              N
            </div>
            <div>
              <p className="text-sm font-extrabold tracking-wide">
                NUKIL <span className="text-[#08E8F8]">STUDIO</span>
              </p>
              <p className="text-[11px] text-[#94A3B8]">content.nukil.my.id</p>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 font-bold ${
                health?.active_job_id
                  ? "border-sky-400/40 bg-sky-500/15 text-sky-300"
                  : "border-emerald-400/35 bg-emerald-500/10 text-emerald-300"
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${health?.active_job_id ? "animate-pulse bg-sky-400" : "bg-emerald-400"}`}
              />
              {health?.active_job_id ? "Rendering" : "Idle"}
            </span>
          </div>
        </div>

        <nav className="mx-auto flex max-w-6xl gap-1.5 overflow-x-auto px-4 pt-1.5 pb-3 sm:px-6">
          {navItems.map(({ key, label, icon: Icon }) => {
            const active = tab === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={`inline-flex shrink-0 items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold transition ${
                  active
                    ? "border-[#08E8F8]/45 bg-[#182235] text-[#08E8F8]"
                    : "border-transparent text-[#94A3B8] hover:bg-white/5 hover:text-[#F8FAFC]"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            );
          })}
        </nav>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
        {tab === "generate" && <GenerateTab onJobCreated={handleJobCreated} />}
        {tab === "jobs" && (
          <JobsTab
            jobs={jobs}
            selectedId={selectedJobId}
            onSelect={setSelectedJobId}
            onRefresh={refresh}
            savedContentMap={savedContentMap}
            onSavedContent={(cid) => {
              if (cid) handleOpenContent(cid);
            }}
          />
        )}
        {tab === "content" && (
          <ContentTab
            contents={contents}
            selectedId={selectedContentId}
            onSelect={setSelectedContentId}
            onRefresh={refresh}
            onGoSchedule={() => setTab("schedule")}
          />
        )}
        {tab === "schedule" && (
          <ScheduleTab
            contents={contents}
            onRefresh={refresh}
            onOpenContent={handleOpenContent}
          />
        )}
        {tab === "creators" && <CreatorsTab />}
        {tab === "autopilot" && <AutopilotTab onJobCreated={handleJobCreated} />}
        {tab === "settings" && (
          <SettingsTab
            health={health}
            onRefresh={refresh}
            oauthNotice={oauthNotice}
            oauthError={oauthError}
          />
        )}
      </main>
    </div>
  );
}
