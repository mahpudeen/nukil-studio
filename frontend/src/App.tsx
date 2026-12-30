import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from "react";
import {
  BarChart3,
  CalendarCheck2,
  CalendarClock,
  CheckCircle2,
  Clapperboard,
  Eye,
  EyeOff,
  FolderKanban,
  LayoutDashboard,
  Lock,
  LogOut,
  Settings,
  Sparkles,
  Users,
} from "lucide-react";
import { api } from "./api";
import type { ContentItem, HealthInfo, Job } from "./types";
import { buildPath, parseLocation, TAB_TITLES, type TabKey } from "./router";

const DashboardTab = lazy(() =>
  import("./components/DashboardTab").then((m) => ({ default: m.DashboardTab }))
);
const GenerateTab = lazy(() =>
  import("./components/GenerateTab").then((m) => ({ default: m.GenerateTab }))
);
const JobsTab = lazy(() =>
  import("./components/JobsTab").then((m) => ({ default: m.JobsTab }))
);
const ContentTab = lazy(() =>
  import("./components/ContentTab").then((m) => ({ default: m.ContentTab }))
);
const ScheduleTab = lazy(() =>
  import("./components/ScheduleTab").then((m) => ({ default: m.ScheduleTab }))
);
const PublishedTab = lazy(() =>
  import("./components/PublishedTab").then((m) => ({ default: m.PublishedTab }))
);
const AnalyticsTab = lazy(() =>
  import("./components/AnalyticsTab").then((m) => ({ default: m.AnalyticsTab }))
);
const CreatorsTab = lazy(() =>
  import("./components/CreatorsTab").then((m) => ({ default: m.CreatorsTab }))
);
const AutopilotTab = lazy(() =>
  import("./components/AutopilotTab").then((m) => ({ default: m.AutopilotTab }))
);
const SettingsTab = lazy(() =>
  import("./components/SettingsTab").then((m) => ({ default: m.SettingsTab }))
);

export default function App() {
  const initialRoute = useMemo(
    () => parseLocation(window.location.pathname, window.location.search),
    []
  );
  const [tab, setTab] = useState<TabKey>(initialRoute.tab);
  const [authState, setAuthState] = useState<"checking" | "locked" | "ready">("checking");
  const [authEnabled, setAuthEnabled] = useState(false);
  const [authRole, setAuthRole] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState("");
  const [jobs, setJobs] = useState<Job[]>([]);
  const [contents, setContents] = useState<ContentItem[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(initialRoute.jobId);
  const [selectedContentId, setSelectedContentId] = useState<string | null>(
    initialRoute.tab === "content" ? initialRoute.contentId : null
  );
  const [selectedPublishedId, setSelectedPublishedId] = useState<string | null>(
    initialRoute.tab === "published" ? initialRoute.contentId : null
  );
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [oauthNotice, setOauthNotice] = useState("");
  const [oauthError, setOauthError] = useState("");

  const navigate = useCallback(
    (
      nextTab: TabKey,
      opts?: { jobId?: string | null; contentId?: string | null; replace?: boolean }
    ) => {
      setTab(nextTab);
      if (nextTab === "jobs" && opts?.jobId !== undefined) {
        setSelectedJobId(opts.jobId);
      }
      if (nextTab === "content" && opts?.contentId !== undefined) {
        setSelectedContentId(opts.contentId);
      }
      if (nextTab === "published" && opts?.contentId !== undefined) {
        setSelectedPublishedId(opts.contentId);
      }
      const targetId =
        nextTab === "jobs"
          ? opts?.jobId
          : nextTab === "content" || nextTab === "published"
            ? opts?.contentId
            : null;
      const targetPath = buildPath(nextTab, targetId);
      if (window.location.pathname + window.location.search !== targetPath) {
        if (opts?.replace) {
          window.history.replaceState({}, "", targetPath);
        } else {
          window.history.pushState({}, "", targetPath);
        }
      }
    },
    []
  );

  useEffect(() => {
    const onPopState = () => {
      const next = parseLocation(window.location.pathname, window.location.search);
      setTab(next.tab);
      setSelectedJobId(next.jobId);
      setSelectedContentId(next.tab === "content" ? next.contentId : null);
      setSelectedPublishedId(next.tab === "published" ? next.contentId : null);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    document.title = `${TAB_TITLES[tab]} · Nukil Studio`;
    window.scrollTo({ top: 0 });
  }, [tab]);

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
    const ttOk = qs.get("tiktok");
    const ttErr = qs.get("tiktok_error");
    const ttNiche = qs.get("niche");

    if (ttOk === "connected") {
      setOauthNotice(
        `Akun TikTok Nukil ${ttNiche === "gaming" ? "Gaming" : "Podcast"} berhasil terhubung!`
      );
      navigate("settings", { replace: true });
    } else if (ttErr) {
      setOauthError(ttErr);
      navigate("settings", { replace: true });
    } else {
      const parsed = parseLocation(window.location.pathname, window.location.search);
      if (parsed.isLegacyQuery) {
        navigate(parsed.tab, {
          jobId: parsed.jobId,
          contentId: parsed.contentId,
          replace: true,
        });
      }
    }
    const timer = setInterval(refresh, 10000);
    return () => clearInterval(timer);
  }, [authState, refresh, navigate]);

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

  function handleJobCreated(job: Job, opts?: { stayOnTab?: boolean }) {
    setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
    setSelectedJobId(job.id);
    if (!opts?.stayOnTab) {
      navigate("jobs", { jobId: job.id });
    }
  }

  function handleOpenContent(contentId: string) {
    const match = contents.find((c) => c.id === contentId);
    if (match?.status === "published") {
      navigate("published", { contentId });
    } else {
      navigate("content", { contentId });
    }
  }

  const savedContentMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of contents) {
      m.set(`${c.job_id}:${c.clip_id}`, c.id);
    }
    return m;
  }, [contents]);

  const activeContents = useMemo(
    () => contents.filter((c) => c.status !== "published"),
    [contents]
  );

  const publishedContents = useMemo(
    () => contents.filter((c) => c.status === "published"),
    [contents]
  );

  const scheduledCount = useMemo(
    () => contents.filter((c) => c.status === "scheduled" || c.status === "publishing").length,
    [contents]
  );

  const navItems: { key: TabKey; label: string; icon: typeof Sparkles }[] = [
    { key: "dashboard", label: "Dashboard", icon: LayoutDashboard },
    { key: "generate", label: "Generate", icon: Sparkles },
    { key: "jobs", label: `Jobs (${jobs.length})`, icon: Clapperboard },
    { key: "content", label: `Content (${activeContents.length})`, icon: FolderKanban },
    { key: "schedule", label: `Schedule (${scheduledCount})`, icon: CalendarCheck2 },
    { key: "published", label: `Published (${publishedContents.length})`, icon: CheckCircle2 },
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
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-2 px-3 sm:h-16 sm:gap-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-2 sm:gap-2.5">
            <img
              src="/favicon.svg"
              alt="Nukil Studio"
              className="h-8 w-8 shrink-0 rounded-xl border border-white/10 sm:h-9 sm:w-9"
            />
            <div className="min-w-0">
              <p className="truncate text-sm font-extrabold tracking-wide">
                NUKIL <span className="text-[#08E8F8]">STUDIO</span>
              </p>
              <p className="hidden text-[11px] text-[#94A3B8] sm:block">content.nukil.my.id</p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 text-xs sm:gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-bold sm:px-3 ${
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
                className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/5 px-2.5 py-1 font-bold text-[#CBD5E1] transition hover:border-white/30 hover:bg-white/10 hover:text-[#F8FAFC] sm:px-3"
              >
                <LogOut className="h-3 w-3" />
                <span className="hidden sm:inline">Keluar</span>
              </button>
            )}
          </div>
        </div>

        <nav className="no-scrollbar mx-auto flex max-w-6xl snap-x gap-1.5 overflow-x-auto px-3 pt-1 pb-2.5 sm:px-6 sm:pt-1.5 sm:pb-3">
          {navItems.map(({ key, label, icon: Icon }) => {
            const active = tab === key;
            return (
              <a
                key={key}
                href={buildPath(key)}
                onClick={(e) => {
                  if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
                    e.preventDefault();
                    navigate(key);
                  }
                }}
                className={`inline-flex shrink-0 snap-start items-center gap-2 rounded-xl border px-3 py-2 text-xs font-bold transition sm:px-3.5 ${
                  active
                    ? "border-[#08E8F8]/45 bg-[#182235] text-[#08E8F8]"
                    : "border-transparent text-[#94A3B8] hover:bg-white/5 hover:text-[#F8FAFC]"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </a>
            );
          })}
        </nav>
      </header>

      <main className="mx-auto max-w-6xl px-3 py-4 sm:px-6 sm:py-8">
        <Suspense
          fallback={
            <div className="flex items-center justify-center py-20 text-sm font-semibold text-[#94A3B8]">
              <span className="mr-2.5 h-2.5 w-2.5 animate-pulse rounded-full bg-[#08E8F8]" />
              Memuat {TAB_TITLES[tab]}...
            </div>
          }
        >
          {tab === "dashboard" && (
            <DashboardTab
              jobs={jobs}
              contents={contents}
              health={health}
              onNavigate={navigate}
              onOpenJob={(id) => navigate("jobs", { jobId: id })}
              onOpenContent={handleOpenContent}
            />
          )}
          {tab === "generate" && (
            <GenerateTab
              onJobCreated={handleJobCreated}
              onOpenJobs={() => navigate("jobs")}
            />
          )}
          {tab === "jobs" && (
            <JobsTab
              jobs={jobs}
              selectedId={selectedJobId}
              onSelect={(id) => navigate("jobs", { jobId: id })}
              onRefresh={refresh}
              savedContentMap={savedContentMap}
              onSavedContent={(cid) => {
                if (cid) handleOpenContent(cid);
              }}
            />
          )}
          {tab === "content" && (
            <ContentTab
              contents={activeContents}
              selectedId={selectedContentId}
              onSelect={(id) => navigate("content", { contentId: id })}
              onRefresh={refresh}
              onGoSchedule={() => navigate("schedule")}
              onGoPublished={(id) => navigate("published", { contentId: id ?? null })}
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
          {tab === "published" && (
            <PublishedTab
              contents={publishedContents}
              selectedId={selectedPublishedId}
              onSelect={(id) => navigate("published", { contentId: id })}
              onRefresh={refresh}
              isReviewer={authRole === "reviewer"}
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
        </Suspense>
      </main>
    </div>
  );
}
