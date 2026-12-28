export type Niche = "podcast" | "gaming";

export type JobStatus = "queued" | "running" | "review" | "uploading" | "done" | "failed" | "stopped";

export type PlatformTarget = "youtube" | "facebook" | "instagram" | "tiktok";

export type ContentStatus = "saved" | "scheduled" | "publishing" | "published" | "failed";

export interface PublishPlatformResult {
  ok: boolean;
  url?: string;
  id?: string;
  status?: string;
  error?: string;
  published_at?: string;
}

export interface ContentItem {
  id: string;
  job_id: string;
  clip_id: string;
  niche: Niche;
  status: ContentStatus;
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
  scheduled_at: string;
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
  active: boolean;
}

export interface HealthInfo {
  ok: boolean;
  active_job_id: string | null;
  llm_configured: boolean;
  llm_model: string;
  llm_fallback_model: string;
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
