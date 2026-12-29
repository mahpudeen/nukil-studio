import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BarChart3,
  CalendarCheck2,
  CalendarClock,
  Clapperboard,
  Eye,
  EyeOff,
  FolderKanban,
  Lock,
  LogOut,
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
import { AnalyticsTab } from "./components/AnalyticsTab";
import { CreatorsTab } from "./components/CreatorsTab";
import { AutopilotTab } from "./components/AutopilotTab";
import { SettingsTab } from "./components/SettingsTab";

type TabKey = "generate" | "jobs" | "content" | "schedule" | "analytics" | "creators" | "autopilot" | "settings";

const VALID_TABS: TabKey[] = [
  "generate",
  "jobs",
  "content",
  "schedule",
  "analytics",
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
  const [authState, setAuthState] = useState<"checking" | "locked" | "ready">("checking");
  const [authEnabled, setAuthEnabled] = useState(false);
  const [authRole, setAuthRole] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState("");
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
    api
      .authStatus()
      .then((res) => {
        setAuthEnabled(res.auth_enabled);
        setAuthRole(res.role || "");
        setAuthState(!res.auth_enabled || res.authenticated ? "ready" : "locked");
      })
      .catch(() => {
        setAuthRole("");
        setAuthState("locked");
      });

    const onUnauthorized = () => {
      setAuthEnabled(true);
      setAuthRole("");
      setAuthState("locked");
    };
    window.addEventListener("nukil:unauthorized", onUnauthorized);
    return () => window.removeEventListener("nukil:unauthorized", onUnauthorized);
  }, []);

  useEffect(() => {
    if (authState !== "ready") return;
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
    } else if (tabParam && VALID_TABS.includes(tabParam)) {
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
  }, [authState, refresh]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    if (!password.trim()) return;
    setLoginLoading(true);
    setLoginError("");
    try {
      const res = await api.login(password);
      setPassword("");
      setAuthEnabled(true);
      setAuthRole(res.role || "");
      setAuthState("ready");
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : "Password salah.");
    } finally {
      setLoginLoading(false);
    }
  }

  async function handleLogout() {
    try {
      await api.logout();
    } catch {
      /* ignore */
    }
    setJobs([]);
    setContents([]);
    setHealth(null);
    setPassword("");
    setLoginError("");
    setAuthRole("");
    setAuthState("locked");
  }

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
    { key: "analytics", label: "Analytics", icon: BarChart3 },
    { key: "creators", label: "Kreator", icon: Users },
    { key: "autopilot", label: "Autopilot", icon: CalendarClock },
    { key: "settings", label: "Settings", icon: Settings },
  ];

  if (authState === "checking") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#121926] text-[#94A3B8]">
        <div className="flex items-center gap-2.5 text-sm font-semibold">
          <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-[#08E8F8]" />
          Memuat Nukil Studio...
        </div>
      </div>
    );
  }

  if (authState === "locked") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#121926] px-4 text-[#F8FAFC]">
        <div className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#182235] p-6 shadow-2xl shadow-black/40">
          <div className="mb-6 flex items-center gap-3">
            <img
              src="/favicon.svg"
              alt="Nukil Studio"
              className="h-11 w-11 rounded-xl border border-white/10"
            />
            <div>
              <h1 className="text-base font-extrabold tracking-wide">
                NUKIL <span className="text-[#08E8F8]">STUDIO</span>
              </h1>
              <p className="text-xs text-[#94A3B8]">content.nukil.my.id</p>
            </div>
          </div>

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label htmlFor="studio-password" className="mb-1.5 flex items-center gap-1.5 text-xs font-bold text-[#CBD5E1]">
                <Lock className="h-3.5 w-3.5 text-[#FF8A00]" />
                Password Studio
              </label>
              <div className="relative">
                <input
                  id="studio-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  autoFocus
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Masukkan password..."
                  className="w-full rounded-xl border border-white/15 bg-[#121926] py-2.5 pr-10 pl-3.5 text-sm text-[#F8FAFC] placeholder:text-[#64748B] focus:border-[#08E8F8] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Sembunyikan password" : "Lihat password"}
                  className="absolute inset-y-0 right-2.5 flex items-center text-[#94A3B8] hover:text-[#F8FAFC]"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {loginError && (
              <p className="rounded-lg border border-rose-400/35 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-300">
                {loginError}
              </p>
            )}

            <button
              type="submit"
              disabled={loginLoading || !password.trim()}
              className="w-full rounded-xl bg-[#FF8A00] py-2.5 text-sm font-extrabold text-[#121926] transition hover:bg-[#FF9F1C] disabled:opacity-50"
            >
              {loginLoading ? "Memverifikasi..." : "Masuk Studio"}
            </button>

            <p className="text-center text-[11px] text-[#94A3B8]">
              Sesi tersimpan otomatis 180 hari di perangkat ini.
            </p>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#121926] text-[#F8FAFC]">
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#121926]/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex items-center gap-2.5">
            <img
              src="/favicon.svg"
              alt="Nukil Studio"
              className="h-9 w-9 rounded-xl border border-white/10"
            />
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
            {authEnabled && (
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-3 py-1 font-bold text-[#CBD5E1] transition hover:border-white/30 hover:bg-white/10 hover:text-[#F8FAFC]"
              >
                <LogOut className="h-3 w-3" />
                Keluar
              </button>
            )}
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
            isReviewer={authRole === "reviewer"}
          />
        )}
        {tab === "schedule" && (
          <ScheduleTab
            contents={contents}
            onRefresh={refresh}
            onOpenContent={handleOpenContent}
          />
        )}
        {tab === "analytics" && <AnalyticsTab onOpenContent={handleOpenContent} />}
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
