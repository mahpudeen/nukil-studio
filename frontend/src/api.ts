import type {
  AnalyticsInsightRecord,
  AnalyticsResponse,
  ClipMeta,
  ContentItem,
  CreatorItem,
  DashboardSummary,
  HealthInfo,
  Job,
  Niche,
  PhotoPostMeta,
  PlatformTarget,
  ScanItem,
  ScanResponse,
  ScheduleConfig,
  SocialStatusResponse,
  TikTokCreatorInfo,
  TikTokPublishPayload,
  TikTokPublishStatusData,
} from "./types";

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (res.status === 401 && !url.startsWith("/api/auth/")) {
    window.dispatchEvent(new Event("nukil:unauthorized"));
  }
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      msg = data.detail || msg;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const api = {
  authStatus: () =>
    req<{ auth_enabled: boolean; authenticated: boolean; role?: string }>("/api/auth/status"),

  login: (password: string) =>
    req<{ ok: boolean; authenticated: boolean; role?: string }>("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    }),

  logout: () => req<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),

  health: () => req<HealthInfo>("/api/health"),

  scan: (niche: Niche, days = 2) =>
    req<ScanResponse>(`/api/scan?niche=${niche}&days=${days}&limit=20`),

  getLatestScan: (niche: Niche) =>
    req<ScanResponse>(`/api/scan/latest?niche=${niche}`),

  listJobs: () => req<{ items: Job[] }>("/api/jobs"),

  getJob: (id: string) => req<Job>(`/api/jobs/${id}`),

  createJob: (body: {
    niche: Niche;
    source_url: string;
    video_title?: string;
    creator_slug?: string;
    auto_upload: boolean;
    max_clips: number;
    cold_open: boolean;
    planner?: "auto" | "agy";
    analyze_photo?: boolean;
  }) =>
    req<Job>("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  deleteJob: (id: string) => req<{ deleted: boolean }>(`/api/jobs/${id}`, { method: "DELETE" }),

  retryJob: (id: string) => req<Job>(`/api/jobs/${id}/retry`, { method: "POST" }),

  stopJob: (id: string) => req<Job>(`/api/jobs/${id}/stop`, { method: "POST" }),

  updateMeta: (id: string, clips: ClipMeta[]) =>
    req<{ ok: boolean; job: Job }>(`/api/jobs/${id}/meta`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clips }),
    }),

  improveClip: (id: string, clipId: string, instruction: string) =>
    req<{ started: boolean; job_id: string; clip_id: string }>(`/api/jobs/${id}/clips/${clipId}/improve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ instruction }),
    }),

  rerenderClip: (id: string, clipId: string, clip: ClipMeta) =>
    req<{ started: boolean; job_id: string; clip_id: string }>(`/api/jobs/${id}/clips/${clipId}/rerender`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clip }),
    }),

  cleanupJob: (id: string) => req<{ ok: boolean; freed_mb: number }>(`/api/jobs/${id}/cleanup`, { method: "POST" }),

  generateJobPhoto: (
    jobId: string,
    body: { mode: "auto" | "single" | "carousel"; style: string; instruction?: string }
  ) =>
    req<{ started: boolean; job_id: string }>(`/api/jobs/${jobId}/photos/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  rerenderJobPhoto: (jobId: string, photoId: string, photo: PhotoPostMeta) =>
    req<{ ok: boolean; photo: PhotoPostMeta; job: Job }>(
      `/api/jobs/${jobId}/photos/${photoId}/rerender`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ photo }),
      }
    ),

  addJobClip: (jobId: string, body: { planner: "auto" | "agy"; instruction?: string }) =>
    req<{ started?: boolean; mode: "auto" | "agy"; job?: Job }>(
      `/api/jobs/${jobId}/clips/add`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    ),

  listSchedules: () => req<{ items: ScheduleConfig[] }>("/api/schedules"),

  updateSchedule: (niche: Niche, body: Omit<ScheduleConfig, "id" | "niche" | "last_run_at">) =>
    req<ScheduleConfig>(`/api/schedules/${niche}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  runScheduleNow: (niche: Niche, count?: number) =>
    req<{ enqueued: boolean; count?: number; reason?: string; job?: Job; jobs?: Job[] }>(
      `/api/schedules/${niche}/run-now`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(count ? { count } : {}),
      }
    ),

  uploadCookies: (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return req<{ ok: boolean; size_bytes: number }>("/api/settings/cookies", {
      method: "POST",
      body: fd,
    });
  },

  extractBrowserCookies: (browser: string) =>
    req<{ ok: boolean; browser: string; size_bytes: number }>("/api/settings/cookies/from-browser", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ browser }),
    }),

  deleteCookies: () => req<{ ok: boolean }>("/api/settings/cookies", { method: "DELETE" }),

  testLlm: () =>
    req<{
      ok: boolean;
      model?: string;
      latency_ms?: number;
      tokens?: number;
      error?: string;
      providers?: {
        provider: string;
        model: string;
        ok: boolean;
        latency_ms?: number;
        error?: string;
      }[];
    }>("/api/settings/test-llm", { method: "POST" }),

  testTelegram: () => req<{ ok: boolean; error?: string }>("/api/settings/test-telegram", { method: "POST" }),

  listCreators: (niche: Niche) =>
    req<{ niche: Niche; path: string; items: CreatorItem[] }>(`/api/creators?niche=${niche}`),

  resolveCreatorChannel: (handle: string) =>
    req<{ channel_id: string; name: string; handle: string; slug: string }>("/api/creators/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ handle }),
    }),

  createCreator: (niche: Niche, body: CreatorItem) =>
    req<CreatorItem>(`/api/creators/${niche}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  updateCreator: (niche: Niche, slug: string, body: CreatorItem) =>
    req<CreatorItem>(`/api/creators/${niche}/${slug}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  toggleCreatorActive: (niche: Niche, slug: string, active: boolean) =>
    req<CreatorItem>(`/api/creators/${niche}/${slug}/active`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active }),
    }),

  deleteCreator: (niche: Niche, slug: string) =>
    req<{ deleted: boolean }>(`/api/creators/${niche}/${slug}`, { method: "DELETE" }),

  listContents: (params?: { status?: string; niche?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.niche) qs.set("niche", params.niche);
    const tail = qs.toString() ? `?${qs.toString()}` : "";
    return req<{ items: ContentItem[] }>(`/api/contents${tail}`);
  },

  saveFromJob: (jobId: string, clipId?: string, photoId?: string) =>
    req<{ saved: ContentItem[]; count: number }>(`/api/contents/from-job/${jobId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        photoId ? { photo_id: photoId } : clipId ? { clip_id: clipId } : {}
      ),
    }),

  getContent: (contentId: string) => req<ContentItem>(`/api/contents/${contentId}`),

  updateContent: (
    contentId: string,
    body: Partial<{
      title_hook: string;
      alt_title_hook: string;
      pinned_comment: string;
      headline: string;
      caption: string;
      hashtags: string[];
      platforms: PlatformTarget[];
    }>
  ) =>
    req<ContentItem>(`/api/contents/${contentId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  generateContentHooks: (contentId: string) =>
    req<{ ok: boolean; content: ContentItem; model: string; tokens: number }>(
      `/api/contents/${contentId}/generate-hooks`,
      { method: "POST" }
    ),

  scheduleContent: (
    contentId: string,
    scheduledAt: string,
    platforms: PlatformTarget[],
    force = false,
    scheduleNote?: string
  ) =>
    req<ContentItem>(`/api/contents/${contentId}/schedule`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scheduled_at: scheduledAt,
        platforms,
        force,
        ...(scheduleNote !== undefined ? { schedule_note: scheduleNote } : {}),
      }),
    }),

  unscheduleContent: (contentId: string) =>
    req<ContentItem>(`/api/contents/${contentId}/unschedule`, { method: "POST" }),

  swapScheduleContent: (oldId: string, replacement_id: string, schedule_note?: string) =>
    req<{ ok: boolean; old: ContentItem; replacement: ContentItem }>(
      `/api/contents/${oldId}/swap-schedule`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          replacement_id,
          ...(schedule_note !== undefined ? { schedule_note } : {}),
        }),
      }
    ),

  cleanupStaleContents: (body: {
    older_than_days: number;
    niche?: "" | Niche;
    dry_run?: boolean;
  }) =>
    req<{
      ok: boolean;
      dry_run: boolean;
      older_than_days: number;
      matched_count?: number;
      deleted_count?: number;
      freed_mb?: number;
      items?: { id: string; niche: Niche; status: string; title_hook: string; created_at: string }[];
    }>("/api/contents/cleanup-stale", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),

  markContentManualPublished: (
    contentId: string,
    body: {
      platforms: PlatformTarget[];
      urls?: Record<string, string>;
      note?: string;
      cleanup_raw?: boolean;
      partial?: boolean;
    }
  ) =>
    req<{ ok: boolean; partial?: boolean; content: ContentItem; freed_mb: number; job_pruned?: boolean }>(
      `/api/contents/${contentId}/mark-published`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }
    ),

  improveContent: (contentId: string, instruction: string) =>
    req<{ started: boolean; content_id: string; job_id: string; clip_id: string }>(
      `/api/contents/${contentId}/improve`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instruction }),
      }
    ),

  rerenderContent: (contentId: string, clip: ClipMeta) =>
    req<{ started: boolean; content_id: string; job_id: string; clip_id: string }>(
      `/api/contents/${contentId}/rerender`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clip }),
      }
    ),

  rerenderContentPhoto: (contentId: string, photo: PhotoPostMeta) =>
    req<{ ok: boolean; photo: PhotoPostMeta; content: ContentItem }>(
      `/api/contents/${contentId}/rerender-photo`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ photo }),
      }
    ),

  deleteContent: (contentId: string) =>
    req<{ deleted: boolean }>(`/api/contents/${contentId}`, { method: "DELETE" }),

  socialStatus: () => req<SocialStatusResponse>("/api/settings/social-status"),

  disconnectTikTok: (niche: Niche) =>
    req<{ deleted: boolean }>(`/api/tiktok/accounts/${niche}`, { method: "DELETE" }),

  tiktokCreatorInfo: (niche: Niche) =>
    req<{ ok: boolean; niche: Niche; creator_info: TikTokCreatorInfo }>(
      `/api/tiktok/creator-info?niche=${niche}`
    ),

  tiktokPublish: (payload: TikTokPublishPayload) =>
    req<{ ok: boolean; publish_id: string; video_size: number; total_chunk_count: number }>(
      "/api/tiktok/publish",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }
    ),

  tiktokPublishStatus: (niche: Niche, publishId: string, contentId?: string) => {
    const qs = new URLSearchParams({ niche, publish_id: publishId });
    if (contentId) qs.set("content_id", contentId);
    return req<{ ok: boolean; data: TikTokPublishStatusData }>(
      `/api/tiktok/publish/status?${qs.toString()}`
    );
  },

  getAnalytics: (niche: Niche, force = false) =>
    req<AnalyticsResponse>(`/api/analytics?niche=${niche}&force=${force ? "true" : "false"}`),

  getDashboard: () => req<DashboardSummary>("/api/dashboard"),

  runAnalyticsInsight: (niche: Niche) =>
    req<AnalyticsInsightRecord & { ok: boolean; insight_history?: AnalyticsInsightRecord[] }>(
      `/api/analytics/ai-insight?niche=${niche}`,
      {
        method: "POST",
      }
    ),
};
