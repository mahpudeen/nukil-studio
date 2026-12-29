export type TabKey =
  | "dashboard"
  | "generate"
  | "jobs"
  | "content"
  | "schedule"
  | "published"
  | "analytics"
  | "creators"
  | "autopilot"
  | "settings";

export const VALID_TABS: TabKey[] = [
  "dashboard",
  "generate",
  "jobs",
  "content",
  "schedule",
  "published",
  "analytics",
  "creators",
  "autopilot",
  "settings",
];

export const TAB_TITLES: Record<TabKey, string> = {
  dashboard: "Dashboard",
  generate: "Generate",
  jobs: "Jobs",
  content: "Content",
  schedule: "Schedule",
  published: "Published",
  analytics: "Analytics",
  creators: "Kreator",
  autopilot: "Autopilot",
  settings: "Settings",
};

export interface ParsedRoute {
  tab: TabKey;
  jobId: string | null;
  contentId: string | null;
  isLegacyQuery: boolean;
}

function safeDecode(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

export function parseLocation(pathname: string, search: string): ParsedRoute {
  const qs = new URLSearchParams(search);
  if (qs.get("tiktok") === "connected" || qs.get("tiktok_error")) {
    return { tab: "settings", jobId: null, contentId: null, isLegacyQuery: true };
  }

  const segments = pathname.split("/").filter(Boolean);
  const seg0 = segments[0] as TabKey | undefined;
  if (seg0 && VALID_TABS.includes(seg0)) {
    if (seg0 === "dashboard") {
      return { tab: "dashboard", jobId: null, contentId: null, isLegacyQuery: true };
    }
    const seg1 = segments[1] ? safeDecode(segments[1]) : null;
    return {
      tab: seg0,
      jobId: seg0 === "jobs" ? seg1 : null,
      contentId: seg0 === "content" || seg0 === "published" ? seg1 : null,
      isLegacyQuery: false,
    };
  }

  const tabParam = qs.get("tab") as TabKey | null;
  const contentParam = qs.get("content");
  const jobParam = qs.get("job");
  if (tabParam && VALID_TABS.includes(tabParam)) {
    return {
      tab: tabParam,
      jobId: tabParam === "jobs" ? jobParam : null,
      contentId: tabParam === "content" || tabParam === "published" ? contentParam : null,
      isLegacyQuery: true,
    };
  }
  if (contentParam) {
    return { tab: "content", jobId: null, contentId: contentParam, isLegacyQuery: true };
  }
  if (jobParam) {
    return { tab: "jobs", jobId: jobParam, contentId: null, isLegacyQuery: true };
  }

  return {
    tab: "dashboard",
    jobId: null,
    contentId: null,
    isLegacyQuery: false,
  };
}

export function buildPath(tab: TabKey, id?: string | null): string {
  if (tab === "dashboard") {
    return "/";
  }
  if (tab === "jobs" && id) {
    return `/jobs/${encodeURIComponent(id)}`;
  }
  if (tab === "content" && id) {
    return `/content/${encodeURIComponent(id)}`;
  }
  if (tab === "published" && id) {
    return `/published/${encodeURIComponent(id)}`;
  }
  return `/${tab}`;
}
