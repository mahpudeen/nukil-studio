import { useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, Loader2, LogIn, Send, X } from "lucide-react";
import { api } from "../api";
import type { Niche, TikTokCreatorInfo } from "../types";

const PRIVACY_LABELS: Record<string, string> = {
  PUBLIC_TO_EVERYONE: "Public (Everyone)",
  MUTUAL_FOLLOW_FRIENDS: "Friends (Mutual followers)",
  FOLLOWER_OF_CREATOR: "Followers",
  SELF_ONLY: "Only me (Private)",
};

interface Props {
  open: boolean;
  onClose: () => void;
  niche: Niche;
  videoUrl: string;
  posterUrl?: string;
  duration: number;
  defaultTitle: string;
  jobId?: string;
  clipId?: string;
  contentId?: string;
  onPublished?: (publishId: string, status: string) => void;
}

export function TikTokPublishModal({
  open,
  onClose,
  niche,
  videoUrl,
  posterUrl,
  duration,
  defaultTitle,
  jobId,
  clipId,
  contentId,
  onPublished,
}: Props) {
  const [loadingInfo, setLoadingInfo] = useState(false);
  const [creator, setCreator] = useState<TikTokCreatorInfo | null>(null);
  const [loadError, setLoadError] = useState("");

  // Strictly compliant with TikTok Content Sharing UX Guidelines:
  // - privacyLevel starts EMPTY (never pre-selected)
  // - interaction toggles ALL default OFF (unchecked)
  // - commercial disclosure defaults OFF
  const [title, setTitle] = useState(defaultTitle);
  const [privacyLevel, setPrivacyLevel] = useState("");
  const [allowComment, setAllowComment] = useState(false);
  const [allowDuet, setAllowDuet] = useState(false);
  const [allowStitch, setAllowStitch] = useState(false);
  const [discloseEnabled, setDiscloseEnabled] = useState(false);
  const [yourBrand, setYourBrand] = useState(false);
  const [brandedContent, setBrandedContent] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [publishId, setPublishId] = useState("");
  const [publishStatus, setPublishStatus] = useState("");
  const [publishError, setPublishError] = useState("");
  const [privacyResetHint, setPrivacyResetHint] = useState("");

  useEffect(() => {
    if (!open) return;
    setTitle(defaultTitle.slice(0, 2200));
    setPrivacyLevel("");
    setAllowComment(false);
    setAllowDuet(false);
    setAllowStitch(false);
    setDiscloseEnabled(false);
    setYourBrand(false);
    setBrandedContent(false);
    setPublishId("");
    setPublishStatus("");
    setPublishError("");
    setPrivacyResetHint("");
    setLoadError("");
    setCreator(null);
    setLoadingInfo(true);

    api
      .tiktokCreatorInfo(niche)
      .then((res) => setCreator(res.creator_info))
      .catch((err) => setLoadError(err instanceof Error ? err.message : "Gagal memuat info akun TikTok."))
      .finally(() => setLoadingInfo(false));
  }, [open, niche, defaultTitle]);

  // If user enables Branded Content while SELF_ONLY is selected, force re-selection
  useEffect(() => {
    if (brandedContent && privacyLevel === "SELF_ONLY") {
      setPrivacyLevel("");
      setPrivacyResetHint(
        "Privacy Level di-reset karena Branded Content tidak boleh Private. Pilih ulang Privacy Level sebelum Publish."
      );
    }
  }, [brandedContent, privacyLevel]);

  // Poll TikTok publish status after upload succeeds
  useEffect(() => {
    if (!open || !publishId) return;
    if (publishStatus === "PUBLISH_COMPLETE" || publishStatus === "FAILED") return;

    let cancelled = false;
    const timer = setInterval(() => {
      api
        .tiktokPublishStatus(niche, publishId, contentId)
        .then((res) => {
          if (cancelled) return;
          const st = res.data.status || "PROCESSING_UPLOAD";
          setPublishStatus(st);
          if (st === "FAILED") {
            setPublishError(res.data.fail_reason || "TikTok gagal memproses video.");
          } else if (st === "PUBLISH_COMPLETE") {
            onPublished?.(publishId, st);
          }
        })
        .catch(() => {
          /* keep polling quietly */
        });
    }, 2500);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [open, publishId, publishStatus, niche, contentId, onPublished]);

  if (!open) return null;

  const maxDur = creator?.max_video_post_duration_sec || 0;
  const exceedsMaxDuration = maxDur > 0 && duration > maxDur;
  const missingDisclosureSelection = discloseEnabled && !yourBrand && !brandedContent;
  const canPublish =
    !!creator &&
    !!privacyLevel &&
    !exceedsMaxDuration &&
    !missingDisclosureSelection &&
    !submitting &&
    !publishId;
  const disabledReason = !creator
    ? ""
    : exceedsMaxDuration
      ? "Durasi video melebihi batas akun TikTok"
      : !privacyLevel
        ? "Pilih Privacy Level terlebih dahulu"
        : missingDisclosureSelection
          ? "Pilih Your brand atau Branded content"
          : "";

  async function handlePublish() {
    if (!canPublish) return;
    setSubmitting(true);
    setPublishError("");
    try {
      const res = await api.tiktokPublish({
        niche,
        job_id: jobId,
        clip_id: clipId,
        content_id: contentId,
        title: title.trim(),
        privacy_level: privacyLevel,
        allow_comment: allowComment,
        allow_duet: allowDuet,
        allow_stitch: allowStitch,
        brand_organic_toggle: discloseEnabled && yourBrand,
        brand_content_toggle: discloseEnabled && brandedContent,
        video_cover_timestamp_ms: 500,
      });
      setPublishId(res.publish_id);
      setPublishStatus("PROCESSING_UPLOAD");
      onPublished?.(res.publish_id, "PROCESSING_UPLOAD");
    } catch (err) {
      setPublishError(err instanceof Error ? err.message : "Gagal mengunggah ke TikTok.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Publish to TikTok"
    >
      <div className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-3xl border border-white/15 bg-[#121926] p-5 shadow-2xl sm:p-6">
        <div className="flex items-center justify-between border-b border-white/10 pb-3.5">
          <div>
            <h2 className="text-lg font-extrabold text-[#F8FAFC]">Publish to TikTok</h2>
            <p className="text-xs text-[#94A3B8]">
              Direct Post &middot; Nukil {niche === "podcast" ? "Podcast" : "Gaming"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup modal"
            className="rounded-xl border border-white/15 bg-[#182235] p-2 text-[#CBD5E1] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 grid gap-5 md:grid-cols-12">
          {/* Left: Video Preview */}
          <div className="md:col-span-4">
            <video
              controls
              preload="metadata"
              poster={posterUrl}
              src={videoUrl}
              className="aspect-[9/16] w-full rounded-2xl border border-white/10 bg-black object-cover"
            />
            <p className="mt-2 text-center text-xs text-[#94A3B8]">
              Durasi: {duration}s
              {maxDur > 0 ? ` · Maks akun: ${maxDur}s` : ""}
            </p>
          </div>

          {/* Right: TikTok Guidelines Form */}
          <div className="space-y-4 md:col-span-8">
            {loadingInfo && (
              <div className="flex items-center gap-2 rounded-2xl border border-white/10 bg-[#182235] p-4 text-sm text-[#CBD5E1]">
                <Loader2 className="h-4 w-4 animate-spin text-[#08E8F8]" />
                Memuat info akun TikTok dari API...
              </div>
            )}

            {!loadingInfo && loadError && (
              <div className="space-y-3 rounded-2xl border border-amber-400/40 bg-amber-500/10 p-4">
                <p className="flex items-start gap-2 text-xs text-amber-200">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{loadError}</span>
                </p>
                <a
                  href={`/api/tiktok/auth?niche=${niche}&return_to=${encodeURIComponent(window.location.pathname + window.location.search)}`}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#08E8F8] px-4 py-2 text-xs font-extrabold text-[#0B111E] hover:bg-[#47F0FF]"
                >
                  <LogIn className="h-4 w-4" /> Login with TikTok
                </a>
              </div>
            )}

            {creator && (
              <>
                {/* Creator Info Display (Required by TikTok UX Guidelines) */}
                <div className="flex items-center gap-3 rounded-2xl border border-white/10 bg-[#182235] p-3">
                  {creator.creator_avatar_url ? (
                    <img
                      src={creator.creator_avatar_url}
                      alt={creator.creator_nickname || creator.creator_username || "TikTok"}
                      className="h-11 w-11 rounded-full border border-white/15 object-cover"
                    />
                  ) : (
                    <div className="flex h-11 w-11 items-center justify-center rounded-full bg-[#121926] text-xs font-bold text-[#08E8F8]">
                      TT
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-extrabold text-[#F8FAFC]">
                      {creator.creator_nickname || "Akun TikTok"}
                    </p>
                    <p className="truncate text-xs text-[#94A3B8]">
                      @{creator.creator_username || "-"}
                    </p>
                  </div>
                  <span className="rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-bold text-emerald-300">
                    Connected
                  </span>
                </div>

                {exceedsMaxDuration && (
                  <p className="rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
                    Durasi video ({duration}s) melebihi batas maksimal akun TikTok ({maxDur}s).
                  </p>
                )}

                {/* Title / Caption */}
                <div>
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-[#CBD5E1]">Caption / Title</label>
                    <span className="text-[11px] text-[#94A3B8]">{title.length} / 2200</span>
                  </div>
                  <textarea
                    rows={3}
                    maxLength={2200}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    disabled={!!publishId}
                    className="mt-1 w-full rounded-xl border border-white/15 bg-[#182235] px-3 py-2 text-sm text-[#F8FAFC] disabled:opacity-60"
                  />
                </div>

                {/* Privacy Level — NEVER pre-selected */}
                <div>
                  <label className="text-xs font-bold text-[#CBD5E1]">
                    Who can watch this video (Privacy Level) <span className="text-red-400">*</span>
                  </label>
                  <select
                    value={privacyLevel}
                    onChange={(e) => {
                      setPrivacyLevel(e.target.value);
                      if (e.target.value) setPrivacyResetHint("");
                    }}
                    disabled={!!publishId}
                    className="mt-1 w-full rounded-xl border border-white/15 bg-[#182235] px-3 py-2.5 text-sm text-[#F8FAFC] disabled:opacity-60"
                  >
                    <option value="">-- Pilih Privacy Level --</option>
                    {(creator.privacy_level_options || []).map((opt) => {
                      const blockedByBranded = brandedContent && opt === "SELF_ONLY";
                      return (
                        <option key={opt} value={opt} disabled={blockedByBranded}>
                          {PRIVACY_LABELS[opt] || opt}
                          {blockedByBranded ? " (Tidak tersedia untuk Branded Content)" : ""}
                        </option>
                      );
                    })}
                  </select>
                  {privacyResetHint && (
                    <p className="mt-1.5 rounded-lg border border-amber-400/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                      {privacyResetHint}
                    </p>
                  )}
                </div>

                {/* Interaction Settings — ALL default unchecked */}
                <div>
                  <p className="text-xs font-bold text-[#CBD5E1]">Allow users to:</p>
                  <div className="mt-2 flex flex-wrap gap-4 text-xs font-semibold text-[#CBD5E1]">
                    <label
                      className={`flex items-center gap-2 ${
                        creator.comment_disabled ? "cursor-not-allowed opacity-45" : "cursor-pointer"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={allowComment}
                        disabled={!!creator.comment_disabled || !!publishId}
                        onChange={(e) => setAllowComment(e.target.checked)}
                        className="h-4 w-4 accent-[#08E8F8]"
                      />
                      Comment
                    </label>
                    <label
                      className={`flex items-center gap-2 ${
                        creator.duet_disabled ? "cursor-not-allowed opacity-45" : "cursor-pointer"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={allowDuet}
                        disabled={!!creator.duet_disabled || !!publishId}
                        onChange={(e) => setAllowDuet(e.target.checked)}
                        className="h-4 w-4 accent-[#08E8F8]"
                      />
                      Duet
                    </label>
                    <label
                      className={`flex items-center gap-2 ${
                        creator.stitch_disabled ? "cursor-not-allowed opacity-45" : "cursor-pointer"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={allowStitch}
                        disabled={!!creator.stitch_disabled || !!publishId}
                        onChange={(e) => setAllowStitch(e.target.checked)}
                        className="h-4 w-4 accent-[#08E8F8]"
                      />
                      Stitch
                    </label>
                  </div>
                </div>

                {/* Commercial Content Disclosure */}
                <div className="rounded-2xl border border-white/10 bg-[#182235] p-3.5">
                  <label className="flex cursor-pointer items-center justify-between gap-3">
                    <div>
                      <p className="text-xs font-bold text-[#F8FAFC]">Disclose video content</p>
                      <p className="text-[11px] text-[#94A3B8]">
                        Turn on if this video promotes a brand, product, or service.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={discloseEnabled}
                      disabled={!!publishId}
                      onChange={(e) => {
                        setDiscloseEnabled(e.target.checked);
                        if (!e.target.checked) {
                          setYourBrand(false);
                          setBrandedContent(false);
                        }
                      }}
                      className="h-4 w-4 accent-[#FF8A00]"
                    />
                  </label>

                  {discloseEnabled && (
                    <div className="mt-3 space-y-2 border-t border-white/10 pt-3 text-xs text-[#CBD5E1]">
                      <label className="flex cursor-pointer items-start gap-2">
                        <input
                          type="checkbox"
                          checked={yourBrand}
                          disabled={!!publishId}
                          onChange={(e) => setYourBrand(e.target.checked)}
                          className="mt-0.5 h-4 w-4 accent-[#FF8A00]"
                        />
                        <span>
                          <strong>Your brand</strong> — You are promoting yourself or your own business. This video will be labeled as Promotional content.
                        </span>
                      </label>
                      <label className="flex cursor-pointer items-start gap-2">
                        <input
                          type="checkbox"
                          checked={brandedContent}
                          disabled={!!publishId}
                          onChange={(e) => setBrandedContent(e.target.checked)}
                          className="mt-0.5 h-4 w-4 accent-[#FF8A00]"
                        />
                        <span>
                          <strong>Branded content</strong> — You are promoting another brand or third party. This video will be labeled as Paid partnership. Visibility cannot be private.
                        </span>
                      </label>
                      {missingDisclosureSelection && (
                        <p className="text-[11px] text-amber-300">
                          You need to indicate if your content promotes yourself, a third party, or both.
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {/* Legal Consent Declaration */}
                <p className="text-[11px] leading-relaxed text-[#94A3B8]">
                  By posting, you agree to TikTok&apos;s{" "}
                  {discloseEnabled && brandedContent && (
                    <>
                      <a
                        href="https://www.tiktok.com/legal/page/global/bc-policy/en"
                        target="_blank"
                        rel="noreferrer"
                        className="text-[#3EEFFF] underline"
                      >
                        Branded Content Policy
                      </a>{" "}
                      and{" "}
                    </>
                  )}
                  <a
                    href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en"
                    target="_blank"
                    rel="noreferrer"
                    className="text-[#3EEFFF] underline"
                  >
                    Music Usage Confirmation
                  </a>
                  .
                </p>

                {publishError && (
                  <p className="rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
                    {publishError}
                  </p>
                )}

                {publishId && (
                  <div className="rounded-2xl border border-emerald-400/35 bg-emerald-500/10 p-3.5 text-xs text-emerald-200">
                    <p className="flex items-center gap-2 font-bold">
                      {publishStatus === "PUBLISH_COMPLETE" ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                      ) : (
                        <Loader2 className="h-4 w-4 animate-spin text-[#08E8F8]" />
                      )}
                      Status: {publishStatus || "PROCESSING_UPLOAD"}
                    </p>
                    <p className="mt-1 text-[11px] text-[#CBD5E1]">
                      Publish ID: <code>{publishId}</code>. Video mungkin membutuhkan beberapa menit sebelum tampil di profil TikTok Anda.
                    </p>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                  {!publishId && !canPublish && !submitting && disabledReason && (
                    <span className="mr-auto text-[11px] font-semibold text-amber-300">
                      {disabledReason}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-xl border border-white/15 bg-[#182235] px-4 py-2.5 text-xs font-bold text-[#CBD5E1] hover:text-white"
                  >
                    {publishId ? "Tutup" : "Batal"}
                  </button>
                  {!publishId && (
                    <button
                      type="button"
                      onClick={handlePublish}
                      disabled={!canPublish}
                      className="inline-flex items-center gap-2 rounded-xl bg-[#08E8F8] px-5 py-2.5 text-xs font-extrabold text-[#0B111E] hover:bg-[#47F0FF] disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                      Publish to TikTok
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
