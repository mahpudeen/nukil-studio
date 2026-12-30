export type Niche = "podcast" | "gaming";

export type JobStatus = "queued" | "running" | "awaiting_plan" | "review" | "uploading" | "done" | "failed" | "stopped";

export type PlatformTarget = "youtube" | "facebook" | "instagram" | "tiktok";

export type ContentStatus = "saved" | "scheduled" | "publishing" | "published" | "failed";

export type MediaType = "video" | "photo" | "carousel";

export type PhotoStyle =
  | "hot_take"
  | "news"
  | "quote"
  | "versus"
  | "reaction"
  | "story"
  | "listicle"
  | "qa";

export interface PhotoSlide {
  ts: number;
  ts2?: number | null;
  badge?: string;
  headline: string;
  highlight?: string;
  body?: string;
  speaker?: string;
}

export interface PhotoPostMeta {
  id: string;
  media_type?: "photo" | "carousel";
  mode?: "single" | "carousel";
  style: PhotoStyle | string;
  file: string;
  thumb?: string;
  files?: string[];
  slides: PhotoSlide[];
  headline?: string;
  title_hook: string;
  pinned_comment?: string;
  caption: string;
  hashtags: string[];
  speaker?: string;
  platforms?: string[];
  source_url?: string;
  creator_slug?: string;
  creator_name?: string;
  reason?: string;
  rev?: number;
  platform_credits?: Record<string, string>;
}

export interface PhotoAnalysis {
  suitable?: boolean;
  mode?: "single" | "carousel" | "none" | string;
  style?: string;
  reason?: string;
}

export interface PublishPlatformResult {
  ok: boolean;
  method?: "api" | "manual";
  url?: string;
  id?: string;
  status?: string;
  note?: string;
  error?: string;
  published_at?: string;
}

export interface ContentItem {
  id: string;
  job_id: string;
  clip_id: string;
  niche: Niche;
  status: ContentStatus;
  media_type?: MediaType;
  title_hook: string;
  headline: string;
  caption: string;
  hashtags: string[];
  file: string;
  thumb: string;
  duration: number;
  layout: string;
  workdir: string;
  source_url: string;
  creator_slug: string;
  creator_name: string;
  platforms: PlatformTarget[];
  blocked_platforms?: PlatformTarget[];
  scheduled_at: string;
  schedule_note?: string;
  published_at: string;
  publish_results: Record<string, PublishPlatformResult>;
  clip: ClipMeta;
  error: string;
  created_at: string;
  updated_at: string;
  logs?: JobLog[];
  job_status?: string;
  platform_credits?: Record<string, string>;
}

export interface RenderOpts {
  jump_cut: boolean;
  punch_zoom: boolean;
  audio_polish: boolean;
  progress_bar: boolean;
}

export interface ClipMeta {
  id: string;
  file: string;
  thumb?: string;
  creator_slug?: string;
  creator_name?: string;
  platforms?: string[];
  title_hook: string;
  alt_title_hook?: string;
  pinned_comment?: string;
  caption: string;
  hashtags: string[];
  headline?: string;
  schedule: string;
  duration: number;
  layout?: string;
  source_url?: string;
  reason?: string;
  start?: number;
  end?: number;
  s0?: number;
  hook_start?: number | null;
  hook_end?: number | null;
  render_opts?: RenderOpts;
  rev?: number;
  platform_credits?: Record<string, string>;
  media_type?: MediaType;
  style?: PhotoStyle | string;
  mode?: "single" | "carousel";
  files?: string[];
  slides?: PhotoSlide[];
  speaker?: string;
}

export interface JobLog {
  id: number;
  job_id: string;
  ts: string;
  level: "info" | "warn" | "error";
  message: string;
}

export interface Job {
  id: string;
  niche: Niche;
  source_url: string;
  video_title: string;
  creator_slug: string;
  status: JobStatus;
  step: string;
  progress: number;
  auto_upload: boolean;
  options: Record<string, unknown>;
  workdir: string;
  clips: ClipMeta[];
  photos?: PhotoPostMeta[];
  photo_analysis?: PhotoAnalysis;
  tokens_used: number;
  error: string;
  created_at: string;
  updated_at: string;
  logs?: JobLog[];
  has_raw?: boolean;
  has_caption_txt?: boolean;
}

export interface ScanItem {
  id?: string;
  video_id: string;
  creator?: string;
  creator_slug?: string;
  title: string;
  url: string;
  duration?: number | string;
  duration_str?: string;
  views?: number;
  views_str?: string;
  upload_date?: string;
  already_processed?: boolean;
  in_queue?: boolean;
}

export interface ScanResponse {
  niche: Niche;
  days: number;
  items: ScanItem[];
  scanned_at?: string;
}

export interface ScheduleConfig {
  id: number;
  niche: Niche;
  enabled: boolean;
  days: string;
  hour: number;
  minute: number;
  auto_upload: boolean;
  max_clips: number;
  planner?: "auto" | "agy";
  videos_per_run?: number;
  friday_videos_per_run?: number;
  auto_cleanup_raw?: boolean;
  last_run_at: string;
}

export interface CreatorSocials {
  youtube: string | null;
  instagram: string | null;
  tiktok: string | null;
  facebook: string | null;
}

export interface CreatorItem {
  name: string;
  slug: string;
  handle: string;
  channel_id: string;
  socials: CreatorSocials;
  tags: string[];
  default_layout: string;
  tabs: string[];
  blocked_platforms?: PlatformTarget[];
  active: boolean;
}

export interface HealthInfo {
  ok: boolean;
  active_job_id: string | null;
  llm_configured: boolean;
  llm_model: string;
  llm_fallback_model: string;
  llm_backup_configured?: boolean;
  llm_backup_base_url?: string;
  llm_backup_model?: string;
  telegram_configured?: boolean;
  cookies_present: boolean;
  cookies_size_bytes: number;
  disk_free_gb: number;
  disk_total_gb: number;
  ram_used_mb: number;
  ram_total_mb: number;
}

export interface TikTokAccountStatus {
  connected: boolean;
  niche?: string;
  open_id?: string;
  display_name?: string;
  username?: string;
  avatar_url?: string;
  scope?: string;
  expires_at?: number;
  token_valid?: boolean;
  has_refresh_token?: boolean;
  updated_at?: string;
}

export interface NicheSocialStatus {
  youtube: {
    connected: boolean;
    configured: boolean;
    scope: string;
  };
  facebook: {
    connected: boolean;
    page_id: string;
    page_name: string;
    updated_at: string;
  };
  instagram: {
    connected: boolean;
    ig_user_id: string;
    username: string;
    name: string;
    avatar_url: string;
    has_publish_perm: boolean;
  };
  tiktok: TikTokAccountStatus;
}

export interface SocialStatusResponse {
  tiktok_configured: boolean;
  tiktok_redirect_uri: string;
  niches: Record<Niche, NicheSocialStatus>;
}

export interface TikTokCreatorInfo {
  creator_avatar_url?: string;
  creator_username?: string;
  creator_nickname?: string;
  privacy_level_options: string[];
  comment_disabled?: boolean;
  duet_disabled?: boolean;
  stitch_disabled?: boolean;
  max_video_post_duration_sec?: number;
}

export interface TikTokPublishPayload {
  niche: Niche;
  job_id?: string;
  clip_id?: string;
  content_id?: string;
  title: string;
  privacy_level: string;
  allow_comment: boolean;
  allow_duet: boolean;
  allow_stitch: boolean;
  brand_organic_toggle: boolean;
  brand_content_toggle: boolean;
  video_cover_timestamp_ms?: number;
}

export interface TikTokPublishStatusData {
  status?: string;
  fail_reason?: string;
  publicaly_available_post_id?: number[];
  uploaded_bytes?: number;
}

export type AnalyticsPlatformKey = "youtube" | "facebook" | "instagram" | "tiktok";

export type AnalyticsMediaFormat = "video" | "photo" | "carousel";

export interface AnalyticsVideoItem {
  id: string;
  platform: AnalyticsPlatformKey;
  title: string;
  published_at: string;
  duration_sec: number | null;
  thumbnail_url: string;
  url: string;
  views: number | null;
  reach?: number | null;
  shares?: number | null;
  saved?: number | null;
  likes: number;
  comments: number;
  engagement_rate: number | null;
  media_format?: AnalyticsMediaFormat;
  creator?: string;
  content_id?: string;
  caption: string;
}

export interface AnalyticsClipMatrixPlatformCell {
  id: string;
  views: number | null;
  likes: number;
  comments: number;
  shares?: number | null;
  saved?: number | null;
  reach?: number | null;
  engagement_rate: number | null;
  url: string;
  published_at: string;
}

export interface AnalyticsClipMatrixItem {
  clip_key: string;
  title: string;
  thumbnail_url: string;
  creator: string;
  content_id: string;
  published_at: string;
  duration_sec: number | null;
  media_format: AnalyticsMediaFormat;
  total_views: number;
  total_likes: number;
  total_comments: number;
  total_shares: number;
  total_saved: number;
  platform_count: number;
  best_platform: AnalyticsPlatformKey | "";
  platforms: Partial<Record<AnalyticsPlatformKey, AnalyticsClipMatrixPlatformCell>>;
}

export interface AnalyticsCreatorLeaderboardItem {
  creator: string;
  video_count: number;
  clip_count: number;
  total_views: number;
  avg_views: number;
  total_likes: number;
  total_comments: number;
  total_shares: number;
  total_saved: number;
  avg_engagement_rate: number;
  best_platform: AnalyticsPlatformKey | "";
  by_platform: Partial<
    Record<AnalyticsPlatformKey, { count: number; total_views: number; avg_views: number }>
  >;
}

export interface AnalyticsTimeBucketStat {
  count: number;
  views_count: number;
  total_views: number;
  avg_views: number;
}

export interface AnalyticsTimeSlotItem extends AnalyticsTimeBucketStat {
  key: string;
  label: string;
  by_platform: Record<AnalyticsPlatformKey, AnalyticsTimeBucketStat>;
}

export interface AnalyticsDayItem extends AnalyticsTimeBucketStat {
  day_index: number;
  label: string;
  by_platform: Record<AnalyticsPlatformKey, AnalyticsTimeBucketStat>;
}

export interface AnalyticsTimePerformance {
  slots: AnalyticsTimeSlotItem[];
  days: AnalyticsDayItem[];
  best_slot: string;
  best_day: string;
}

export interface AnalyticsDurationBucket {
  key: string;
  label: string;
  count: number;
  avg_views: number;
  median_views: number;
  avg_engagement_rate: number;
  by_platform: Record<AnalyticsPlatformKey, { count: number; avg_views: number }>;
}

export interface AnalyticsFormatStat {
  format: AnalyticsMediaFormat;
  label: string;
  count: number;
  avg_views: number;
  avg_likes: number;
  avg_shares: number;
  avg_saved: number;
  avg_engagement_rate: number;
}

export interface AnalyticsDurationFormatStats {
  by_duration: AnalyticsDurationBucket[];
  by_format: AnalyticsFormatStat[];
  best_duration: string;
}

export interface DashboardSummary {
  today_wib: string;
  slots_today: Record<Niche, number>;
  published_7d: {
    total: number;
    api: number;
    manual: number;
    video: number;
    photo: number;
  };
  insights: Record<Niche, AnalyticsInsightRecord | null>;
  scan_meta: Record<Niche, { scanned_at: string; count: number; days: number }>;
}

export interface AnalyticsPlatformSummary {
  platform: AnalyticsPlatformKey;
  connected: boolean;
  account_name: string;
  handle: string;
  avatar_url: string;
  profile_url: string;
  followers: number | null;
  followers_delta: number | null;
  total_views: number | null;
  views_delta: number | null;
  video_count: number | null;
  recent_views: number;
  recent_likes: number;
  recent_comments: number;
  avg_views: number | null;
  videos: AnalyticsVideoItem[];
  note: string;
  error: string;
}

export interface AnalyticsSnapshotRow {
  snapshot_date: string;
  niche: Niche;
  platform: string;
  followers: number;
  total_views: number;
  total_likes: number;
  video_count: number;
  updated_at: string;
}

export interface AnalyticsAiInsight {
  score: number;
  grade_label: string;
  summary: string;
  top_patterns: string[];
  weak_points: string[];
  best_posting_times: string[];
  next_ideas: { title: string; angle: string }[];
  platform_tips: {
    youtube?: string;
    facebook?: string;
    instagram?: string;
    tiktok?: string;
  };
}

export interface AnalyticsInsightRecord {
  id?: number;
  niche: Niche;
  insight: AnalyticsAiInsight;
  model: string;
  tokens_used: number;
  created_at: string;
}

export interface AnalyticsRepurposeItem {
  source_platform: AnalyticsPlatformKey;
  missing_platforms: AnalyticsPlatformKey[];
  title: string;
  views: number;
  likes: number;
  duration_sec: number | null;
  url: string;
  thumbnail_url: string;
  content_id: string;
}

export interface AnalyticsResponse {
  niche: Niche;
  fetched_at: string;
  summary: {
    total_followers: number;
    total_views: number;
    total_likes: number;
    total_comments: number;
    total_shares?: number;
    total_saved?: number;
    total_videos_fetched: number;
  };
  platforms: Record<AnalyticsPlatformKey, AnalyticsPlatformSummary>;
  videos: AnalyticsVideoItem[];
  snapshots: AnalyticsSnapshotRow[];
  clip_matrix?: AnalyticsClipMatrixItem[];
  creator_leaderboard?: AnalyticsCreatorLeaderboardItem[];
  time_performance?: AnalyticsTimePerformance;
  duration_format_stats?: AnalyticsDurationFormatStats;
  repurpose_opportunities?: AnalyticsRepurposeItem[];
  last_insight: AnalyticsInsightRecord | null;
  insight_history?: AnalyticsInsightRecord[];
}
