import { useEffect, useState } from "react";
import {
  BookmarkPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
} from "lucide-react";
import type { PhotoPostMeta, PhotoSlide, PhotoStyle } from "../types";

export const PHOTO_STYLES: { value: PhotoStyle; label: string; group: string }[] = [
  { value: "hot_take", label: "Hot Take", group: "Single" },
  { value: "news", label: "News / Fakta", group: "Single" },
  { value: "quote", label: "Quote", group: "Single" },
  { value: "versus", label: "Debat VS", group: "Single" },
  { value: "reaction", label: "POV / Reaction", group: "Single" },
  { value: "story", label: "Story (Carousel)", group: "Carousel" },
  { value: "listicle", label: "Listicle (Carousel)", group: "Carousel" },
  { value: "qa", label: "Q&A (Carousel)", group: "Carousel" },
];

function buildPhotoCopyText(
  caption: string,
  hashtags: string[],
  creditLine: string,
  platform: "facebook" | "instagram" | "tiktok"
): string {
  const body = (caption || "").trim();
  const hasSc = body.toLowerCase().includes("sc:");
  const drop = new Set(["#fyp", "#shorts", "#reels", "#foryou", "#viral"]);
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const raw of hashtags || []) {
    let t = raw.trim();
    if (!t) continue;
    if (!t.startsWith("#")) t = `#${t}`;
    const low = t.toLowerCase();
    if (drop.has(low) || seen.has(low)) continue;
    seen.add(low);
    tags.push(t);
  }
  const ptag = platform === "tiktok" ? "#fyp" : "";
  const capped = tags.slice(0, ptag ? 4 : 5);
  if (ptag && !capped.some((x) => x.toLowerCase() === ptag)) {
    capped.push(ptag);
  }
  return [body, !hasSc && creditLine ? creditLine : "", capped.join(" ")].filter(Boolean).join("\n\n");
}

interface Props {
  photo: PhotoPostMeta;
  fileBaseUrl: string;
  zipUrl: string;
  onRerender: (updated: PhotoPostMeta) => Promise<void>;
  savedContentId?: string;
  onSaveToContent?: () => Promise<void>;
  onOpenContent?: (contentId: string) => void;
  compact?: boolean;
}

export function PhotoEditorCard({
  photo,
  fileBaseUrl,
  zipUrl,
  onRerender,
  savedContentId,
  onSaveToContent,
  onOpenContent,
  compact = false,
}: Props) {
  const [draft, setDraft] = useState<PhotoPostMeta>(photo);
  const [slideIdx, setSlideIdx] = useState(0);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState("");
  const [msg, setMsg] = useState("");

  useEffect(() => {
    setDraft(photo);
    setSlideIdx((prev) => Math.min(prev, Math.max(0, (photo.slides || []).length - 1)));
  }, [photo]);

  const files = photo.files && photo.files.length > 0 ? photo.files : [photo.file];
  const slides = draft.slides && draft.slides.length > 0 ? draft.slides : [];
  const total = Math.max(files.length, slides.length);
  const safeIdx = Math.min(slideIdx, Math.max(0, total - 1));
  const curFile = files[safeIdx] || files[0];
  const curSlide: PhotoSlide = slides[safeIdx] || { ts: 0, headline: "" };
  const rev = photo.rev || 1;
  const isCarousel = total > 1;

  function patchSlide(patch: Partial<PhotoSlide>) {
    setDraft((prev) => ({
      ...prev,
      slides: (prev.slides || []).map((s, i) => (i === safeIdx ? { ...s, ...patch } : s)),
    }));
  }

  function nudgeTs(field: "ts" | "ts2", delta: number) {
    const cur = Number(curSlide[field] ?? curSlide.ts ?? 0);
    const next = Math.max(0, Math.round((cur + delta) * 100) / 100);
    patchSlide({ [field]: next });
  }

  async function handleRerender() {
    setBusy(true);
    setMsg("");
    try {
      await onRerender(draft);
      setMsg("Slide berhasil di-render ulang.");
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Gagal re-render foto");
    } finally {
      setBusy(false);
    }
  }

  async function handleCopy(plat: "facebook" | "instagram" | "tiktok") {
    const credit = photo.platform_credits?.[plat] || photo.platform_credits?.instagram || "";
    const txt = buildPhotoCopyText(draft.caption, draft.hashtags || [], credit, plat);
    await navigator.clipboard.writeText(txt);
    setCopied(plat);
    setTimeout(() => setCopied(""), 1800);
  }

  return (
    <div className="rounded-3xl border border-white/10 bg-[#182235] p-4 sm:p-5">
      <div className="grid gap-5 md:grid-cols-12">
        {/* Left: 4:5 Carousel Preview */}
        <div className={compact ? "md:col-span-5" : "md:col-span-4"}>
          <div className="relative overflow-hidden rounded-2xl border border-white/10 bg-[#0B111E]">
            <img
              key={`${curFile}-${rev}`}
              src={`${fileBaseUrl}/${curFile}?v=${rev}`}
              alt={curSlide.headline || photo.title_hook}
              className="aspect-[4/5] w-full object-cover"
            />
            {isCarousel && (
              <>
                <button
                  type="button"
                  onClick={() => setSlideIdx((i) => (i - 1 + total) % total)}
                  className="absolute top-1/2 left-2 -translate-y-1/2 rounded-full bg-black/60 p-1.5 text-white hover:bg-black/80"
                  aria-label="Slide sebelumnya"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setSlideIdx((i) => (i + 1) % total)}
                  className="absolute top-1/2 right-2 -translate-y-1/2 rounded-full bg-black/60 p-1.5 text-white hover:bg-black/80"
                  aria-label="Slide berikutnya"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
                <span className="absolute right-2.5 bottom-2.5 rounded-full bg-black/70 px-2.5 py-0.5 text-[11px] font-bold text-white">
                  {safeIdx + 1} / {total}
                </span>
              </>
            )}
          </div>

          {isCarousel && (
            <div className="mt-2.5 flex gap-1.5 overflow-x-auto pb-1">
              {files.map((fn, i) => (
                <button
                  key={`${fn}-${i}`}
                  type="button"
                  onClick={() => setSlideIdx(i)}
                  className={`h-14 w-11 shrink-0 overflow-hidden rounded-lg border-2 transition ${
                    i === safeIdx ? "border-[#08E8F8]" : "border-transparent opacity-60 hover:opacity-100"
                  }`}
                >
                  <img
                    src={`${fileBaseUrl}/${fn}?v=${rev}`}
                    alt={`Slide ${i + 1}`}
                    className="h-full w-full object-cover"
                  />
                </button>
              ))}
            </div>
          )}

          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            <a
              href={`${fileBaseUrl}/${curFile}?v=${rev}&download=1`}
              download={curFile}
              className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-[#121926] px-2.5 py-1 text-xs font-semibold text-[#CBD5E1] hover:border-white/30"
            >
              <Download className="h-3.5 w-3.5" /> JPG
            </a>
            {isCarousel && (
              <a
                href={zipUrl}
                className="inline-flex items-center gap-1 rounded-lg border border-fuchsia-400/40 bg-fuchsia-500/15 px-2.5 py-1 text-xs font-bold text-fuchsia-200 hover:bg-fuchsia-500/25"
              >
                <Download className="h-3.5 w-3.5" /> ZIP ({total})
              </a>
            )}
          </div>
        </div>

        {/* Right: Metadata & Slide Editor */}
        <div className={compact ? "space-y-3 md:col-span-7" : "space-y-3 md:col-span-8"}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-extrabold uppercase ${
                  isCarousel
                    ? "bg-fuchsia-500/20 text-fuchsia-200 ring-1 ring-fuchsia-400/40"
                    : "bg-violet-500/20 text-violet-200 ring-1 ring-violet-400/40"
                }`}
              >
                {isCarousel ? `CAROUSEL (${total})` : "PHOTO"} · {draft.style}
              </span>
              <span className="text-xs font-semibold text-[#94A3B8]">
                {photo.id} {rev > 1 ? `· v${rev}` : ""}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {onSaveToContent && !savedContentId && (
                <button
                  type="button"
                  onClick={onSaveToContent}
                  className="inline-flex items-center gap-1 rounded-xl bg-emerald-500/20 px-3 py-1.5 text-xs font-extrabold text-emerald-300 ring-1 ring-emerald-400/40 hover:bg-emerald-500/30"
                >
                  <BookmarkPlus className="h-3.5 w-3.5" /> Simpan ke Content
                </button>
              )}
              {savedContentId && onOpenContent && (
                <button
                  type="button"
                  onClick={() => onOpenContent(savedContentId)}
                  className="inline-flex items-center gap-1 rounded-xl border border-emerald-400/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-bold text-emerald-300 hover:bg-emerald-500/20"
                >
                  <ExternalLink className="h-3.5 w-3.5" /> Buka Content
                </button>
              )}
              <button
                type="button"
                onClick={() => handleCopy("facebook")}
                className="inline-flex items-center gap-1 rounded-xl border border-white/15 bg-[#121926] px-2.5 py-1.5 text-[11px] font-bold text-[#F8FAFC] hover:border-blue-400"
              >
                {copied === "facebook" ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                {copied === "facebook" ? "Tersalin" : "Copy FB"}
              </button>
              <button
                type="button"
                onClick={() => handleCopy("instagram")}
                className="inline-flex items-center gap-1 rounded-xl border border-white/15 bg-[#121926] px-2.5 py-1.5 text-[11px] font-bold text-[#F8FAFC] hover:border-pink-400"
              >
                {copied === "instagram" ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                {copied === "instagram" ? "Tersalin" : "Copy IG"}
              </button>
              <button
                type="button"
                onClick={() => handleCopy("tiktok")}
                className="inline-flex items-center gap-1 rounded-xl border border-white/15 bg-[#121926] px-2.5 py-1.5 text-[11px] font-bold text-[#F8FAFC] hover:border-[#08E8F8]"
              >
                {copied === "tiktok" ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                {copied === "tiktok" ? "Tersalin" : "Copy TikTok"}
              </button>
            </div>
          </div>

          {photo.reason && (
            <p className="rounded-xl border border-white/10 bg-[#121926]/80 px-3 py-2 text-[11px] text-[#CBD5E1]">
              <span className="font-bold text-fuchsia-300">Alasan Editorial:</span> {photo.reason}
            </p>
          )}

          {/* Active Slide Frame Controls */}
          <div className="space-y-2.5 rounded-2xl border border-white/10 bg-[#121926]/70 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-bold text-[#3EEFFF]">
                Edit Slide {safeIdx + 1}/{total}
              </p>
              <select
                value={draft.style}
                onChange={(e) => setDraft((p) => ({ ...p, style: e.target.value }))}
                className="rounded-lg border border-white/15 bg-[#182235] px-2.5 py-1 text-xs text-[#F8FAFC]"
              >
                {PHOTO_STYLES.map((st) => (
                  <option key={st.value} value={st.value}>
                    {st.label} ({st.group})
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-[11px] font-semibold text-[#94A3B8]">Detik Frame:</span>
              {[-1, -0.5, 0.5, 1].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => nudgeTs("ts", d)}
                  className="rounded-lg border border-white/15 bg-[#182235] px-2 py-1 text-[11px] font-bold text-[#CBD5E1] hover:border-[#08E8F8]"
                >
                  {d > 0 ? `+${d}s` : `${d}s`}
                </button>
              ))}
              <input
                type="number"
                step="0.1"
                value={curSlide.ts ?? 0}
                onChange={(e) => patchSlide({ ts: Number(e.target.value) })}
                className="w-20 rounded-lg border border-white/15 bg-[#182235] px-2 py-1 text-xs text-[#F8FAFC]"
              />
            </div>

            {draft.style === "versus" && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-[11px] font-semibold text-[#94A3B8]">Detik Panel 2:</span>
                {[-1, -0.5, 0.5, 1].map((d) => (
                  <button
                    key={`t2-${d}`}
                    type="button"
                    onClick={() => nudgeTs("ts2", d)}
                    className="rounded-lg border border-white/15 bg-[#182235] px-2 py-1 text-[11px] font-bold text-[#CBD5E1] hover:border-[#FF8A00]"
                  >
                    {d > 0 ? `+${d}s` : `${d}s`}
                  </button>
                ))}
                <input
                  type="number"
                  step="0.1"
                  value={curSlide.ts2 ?? curSlide.ts ?? 0}
                  onChange={(e) => patchSlide({ ts2: Number(e.target.value) })}
                  className="w-20 rounded-lg border border-white/15 bg-[#182235] px-2 py-1 text-xs text-[#F8FAFC]"
                />
              </div>
            )}

            <div className="grid gap-2 sm:grid-cols-3">
              <div>
                <label className="text-[10px] font-semibold text-[#94A3B8]">Badge</label>
                <input
                  value={curSlide.badge || ""}
                  onChange={(e) => patchSlide({ badge: e.target.value })}
                  className="mt-0.5 w-full rounded-lg border border-white/15 bg-[#182235] px-2.5 py-1.5 text-xs text-[#F8FAFC]"
                />
              </div>
              <div>
                <label className="text-[10px] font-semibold text-[#94A3B8]">Highlight Kata</label>
                <input
                  value={curSlide.highlight || ""}
                  onChange={(e) => patchSlide({ highlight: e.target.value })}
                  className="mt-0.5 w-full rounded-lg border border-white/15 bg-[#182235] px-2.5 py-1.5 text-xs text-[#F8FAFC]"
                />
              </div>
              <div>
                <label className="text-[10px] font-semibold text-[#94A3B8]">Nama Pembicara</label>
                <input
                  value={curSlide.speaker || draft.speaker || ""}
                  onChange={(e) => patchSlide({ speaker: e.target.value })}
                  className="mt-0.5 w-full rounded-lg border border-white/15 bg-[#182235] px-2.5 py-1.5 text-xs text-[#F8FAFC]"
                />
              </div>
            </div>

            <div>
              <label className="text-[10px] font-semibold text-[#94A3B8]">Headline Slide</label>
              <input
                value={curSlide.headline || ""}
                onChange={(e) => patchSlide({ headline: e.target.value })}
                className="mt-0.5 w-full rounded-lg border border-white/15 bg-[#182235] px-2.5 py-1.5 text-xs text-[#F8FAFC]"
              />
            </div>

            <div>
              <label className="text-[10px] font-semibold text-[#94A3B8]">Body Singkat</label>
              <textarea
                rows={2}
                value={curSlide.body || ""}
                onChange={(e) => patchSlide({ body: e.target.value })}
                className="mt-0.5 w-full rounded-lg border border-white/15 bg-[#182235] px-2.5 py-1.5 text-xs text-[#F8FAFC]"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                onClick={handleRerender}
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#08E8F8] px-3.5 py-1.5 text-xs font-extrabold text-[#0B111E] hover:bg-[#3EEFFF] disabled:opacity-60"
              >
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                Re-render Foto
              </button>
              {msg && <span className="text-[11px] font-semibold text-[#3EEFFF]">{msg}</span>}
            </div>
          </div>

          {!compact && (
            <div className="grid gap-2 sm:grid-cols-2">
              <div>
                <label className="text-[10px] font-semibold text-[#94A3B8]">Caption Feed</label>
                <textarea
                  rows={2}
                  value={draft.caption || ""}
                  onChange={(e) => setDraft((p) => ({ ...p, caption: e.target.value }))}
                  className="mt-0.5 w-full rounded-lg border border-white/15 bg-[#121926] px-2.5 py-1.5 text-xs text-[#F8FAFC]"
                />
              </div>
              <div>
                <label className="text-[10px] font-semibold text-[#94A3B8]">
                  Hashtags (pisah spasi · maks 5 total IG)
                </label>
                <input
                  value={(draft.hashtags || []).join(" ")}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      hashtags: e.target.value.split(/\s+/).filter(Boolean),
                    }))
                  }
                  className="mt-0.5 w-full rounded-lg border border-white/15 bg-[#121926] px-2.5 py-1.5 text-xs text-[#F8FAFC]"
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
