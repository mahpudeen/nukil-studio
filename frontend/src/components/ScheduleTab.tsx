import { useMemo, useState } from "react";
import {
  AlertTriangle,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  ImageDown,
  Loader2,
  Pencil,
  RefreshCw,
  XCircle,
} from "lucide-react";
import { api } from "../api";
import type { ContentItem, PlatformTarget } from "../types";

const ALL_PLATFORMS: PlatformTarget[] = ["youtube", "facebook", "instagram", "tiktok"];

function platformLabel(p: string): string {
  if (p === "youtube") return "YT Shorts";
  if (p === "facebook") return "FB Reels";
  if (p === "instagram") return "IG Reels";
  if (p === "tiktok") return "TikTok";
  return p.toUpperCase();
}

function toDatetimeLocal(iso: string): string {
  const m = (iso || "").match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
  if (m) return `${m[1]}T${m[2]}`;
  const d = new Date(Date.now() + 2 * 3600 * 1000 + 7 * 3600 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:00`;
}

function formatWib(iso: string): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return (
    new Intl.DateTimeFormat("id-ID", {
      timeZone: "Asia/Jakarta",
      weekday: "short",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(d) + " WIB"
  );
}

function isOverdue(iso: string): boolean {
  if (!iso) return false;
  const t = Date.parse(iso);
  return !Number.isNaN(t) && t < Date.now();
}

interface Props {
  contents: ContentItem[];
  onRefresh: () => void;
  onOpenContent: (id: string) => void;
}

export function ScheduleTab({ contents, onRefresh, onOpenContent }: Props) {
  const [view, setView] = useState<"queue" | "history">("queue");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTime, setEditTime] = useState("");
  const [editPlatforms, setEditPlatforms] = useState<PlatformTarget[]>(["youtube", "facebook"]);

  const [manualId, setManualId] = useState<string | null>(null);
  const [manualPlatforms, setManualPlatforms] = useState<PlatformTarget[]>([]);
  const [manualUrls, setManualUrls] = useState<Record<string, string>>({});
  const [manualNote, setManualNote] = useState("");
  const [manualCleanup, setManualCleanup] = useState(true);
  const [manualBusy, setManualBusy] = useState(false);

  const [notice, setNotice] = useState("");

  const queueItems = useMemo(
    () =>
      contents
        .filter((c) => c.status === "scheduled" || c.status === "publishing")
        .sort((a, b) => (a.scheduled_at || "").localeCompare(b.scheduled_at || "")),
    [contents]
  );

  const historyItems = useMemo(
    () =>
      contents
        .filter((c) => c.status === "published" || c.status === "failed")
        .sort((a, b) => (b.published_at || b.updated_at).localeCompare(a.published_at || a.updated_at)),
    [contents]
  );

  const items = view === "queue" ? queueItems : historyItems;

  function openReschedule(item: ContentItem) {
    setManualId(null);
    setEditingId(item.id);
    setEditTime(toDatetimeLocal(item.scheduled_at));
    setEditPlatforms(item.platforms?.length ? item.platforms : ["youtube", "facebook"]);
    setNotice("");
  }

  function openManual(item: ContentItem) {
    setEditingId(null);
    setManualId(item.id);
    const targets = item.platforms?.length ? item.platforms : (["youtube", "facebook"] as PlatformTarget[]);
    const pending = targets.filter((p) => !item.publish_results?.[p]?.ok);
    setManualPlatforms(pending.length > 0 ? pending : targets);
    const urls: Record<string, string> = {};
    for (const p of ALL_PLATFORMS) {
      if (item.publish_results?.[p]?.url) urls[p] = item.publish_results[p].url || "";
    }
    setManualUrls(urls);
    setManualNote("");
    setManualCleanup(true);
    setNotice("");
  }

  function togglePlatform(p: PlatformTarget) {
    setEditPlatforms((prev) => {
      if (prev.includes(p)) return prev.length > 1 ? prev.filter((x) => x !== p) : prev;
      return [...prev, p];
    });
  }

  function toggleManualPlatform(p: PlatformTarget) {
    setManualPlatforms((prev) =>
      prev.includes(p) ? prev.filter((x) => x !== p) : [...prev, p]
    );
  }

  async function handleSaveReschedule(id: string) {
    setNotice("");
    try {
      await api.scheduleContent(id, editTime, editPlatforms);
      setEditingId(null);
      setNotice("Jadwal berhasil diperbarui.");
      onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Gagal memperbarui jadwal");
    }
  }

  async function handleMarkManual(item: ContentItem, partial: boolean) {
    if (manualPlatforms.length === 0) {
      setNotice("Pilih minimal 1 platform untuk ditandai.");
      return;
    }
    setManualBusy(true);
    setNotice("");
    try {
      const res = await api.markContentManualPublished(item.id, {
        platforms: manualPlatforms,
        urls: manualUrls,
        note: manualNote,
        cleanup_raw: partial ? false : manualCleanup,
        partial,
      });
      if (res.partial) {
        setNotice(`Progress tersimpan (${manualPlatforms.map((p) => p.toUpperCase()).join(", ")}). Sisa platform masih di antrean.`);
      } else {
        const freedNote = res.freed_mb > 0 ? ` · hemat ${res.freed_mb} MB` : "";
        setNotice(`Selesai! Konten dipindahkan ke tab Published${freedNote}.`);
        setManualId(null);
      }
      onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Gagal menyimpan status manual");
    } finally {
      setManualBusy(false);
    }
  }

  async function handleUnschedule(id: string) {
    setNotice("");
    try {
      await api.unscheduleContent(id);
      setNotice("Jadwal dibatalkan. Content kembali ke status Saved.");
      onRefresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Gagal membatalkan jadwal");
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-extrabold text-[#F8FAFC]">
            <CalendarClock className="h-5 w-5 text-[#08E8F8]" />
            Antrean Upload (AGY / Manual) — WIB
          </h2>
          <p className="mt-1 text-sm text-[#94A3B8]">
            Upload via API dinonaktifkan. Konten di sini siap di-upload via AGY Browser (Native Schedule) atau manual.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setView("queue")}
            className={`rounded-xl px-3.5 py-2 text-xs font-bold transition ${
              view === "queue"
                ? "bg-[#08E8F8] text-[#0B111E]"
                : "border border-white/15 bg-[#182235] text-[#CBD5E1]"
            }`}
          >
            Siap Upload ({queueItems.length})
          </button>
          <button
            type="button"
            onClick={() => setView("history")}
            className={`rounded-xl px-3.5 py-2 text-xs font-bold transition ${
              view === "history"
                ? "bg-[#FF8A00] text-[#0B111E]"
                : "border border-white/15 bg-[#182235] text-[#CBD5E1]"
            }`}
          >
            Riwayat Publish ({historyItems.length})
          </button>
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1 rounded-xl border border-white/15 bg-[#182235] px-3 py-2 text-xs font-semibold text-[#CBD5E1] hover:border-white/30"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {notice && (
        <div className="rounded-xl border border-[#08E8F8]/35 bg-[#08E8F8]/10 px-4 py-2.5 text-xs text-[#3EEFFF]">
          {notice}
        </div>
      )}

      {items.length === 0 ? (
        <div className="rounded-3xl border border-dashed border-white/15 bg-[#182235]/50 p-10 text-center text-sm text-[#94A3B8]">
          {view === "queue"
            ? "Belum ada konten dalam antrean upload. Buka tab Content untuk menjadwalkan klip."
            : "Belum ada riwayat publish."}
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => {
            const overdue = item.status === "scheduled" && isOverdue(item.scheduled_at);
            const isPublishing = item.status === "publishing";
            const iv = item.clip?.rev || 1;
            const isEditing = editingId === item.id;
            const isManualOpen = manualId === item.id;
            const isPhoto = item.media_type === "photo" || item.media_type === "carousel";
            const targets = item.platforms?.length ? item.platforms : (["youtube", "facebook"] as PlatformTarget[]);

            return (
              <div
                key={item.id}
                className="rounded-3xl border border-white/10 bg-[#182235] p-4 sm:p-5"
              >
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                  {item.thumb ? (
                    <img
                      src={`/api/contents/${item.id}/files/${item.thumb}?v=${iv}`}
                      alt={item.title_hook}
                      className="h-28 w-16 shrink-0 rounded-xl border border-white/10 bg-black object-cover"
                    />
                  ) : (
                    <div className="flex h-28 w-16 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-[#121926] text-[10px] font-bold text-[#64748B]">
                      {isPhoto ? "4:5" : "9:16"}
                    </div>
                  )}

                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="rounded-full px-2.5 py-0.5 text-[10px] font-extrabold uppercase"
                        style={{
                          backgroundColor: item.niche === "podcast" ? "rgba(255,138,0,0.16)" : "rgba(8,232,248,0.14)",
                          color: item.niche === "podcast" ? "#FFA940" : "#3EEFFF",
                        }}
                      >
                        Nukil {item.niche}
                      </span>

                      <span className="rounded-full border border-white/15 bg-[#121926] px-2.5 py-0.5 text-[10px] font-bold text-[#CBD5E1] uppercase">
                        {item.status === "scheduled" ? "Siap Upload" : item.status}
                      </span>

                      {item.media_type === "carousel" ? (
                        <span className="rounded-full bg-fuchsia-500/20 px-2 py-0.5 text-[10px] font-extrabold text-fuchsia-200 uppercase">
                          CAROUSEL
                        </span>
                      ) : item.media_type === "photo" ? (
                        <span className="rounded-full bg-violet-500/20 px-2 py-0.5 text-[10px] font-extrabold text-violet-200 uppercase">
                          PHOTO
                        </span>
                      ) : null}

                      {overdue && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/40 bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-bold text-amber-300">
                          <AlertTriangle className="h-3 w-3" /> Lewat jadwal
                        </span>
                      )}

                      {targets.map((p) => {
                        const done = Boolean(item.publish_results?.[p]?.ok);
                        return (
                          <span
                            key={p}
                            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
                              done
                                ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300"
                                : "border-white/10 bg-[#121926] text-[#94A3B8]"
                            }`}
                          >
                            {done ? <Check className="h-2.5 w-2.5" /> : <Clock className="h-2.5 w-2.5" />}
                            {platformLabel(p)}
                          </span>
                        );
                      })}
                    </div>

                    <h3 className="text-base font-extrabold text-[#F8FAFC]">
                      {item.title_hook || item.headline || item.clip_id}
                    </h3>

                    <p className="text-xs text-[#94A3B8]">
                      {view === "queue"
                        ? `Target tayang: ${formatWib(item.scheduled_at)}`
                        : `Dipublish: ${formatWib(item.published_at || item.updated_at)}`}
                      {" · "}
                      {item.media_type === "carousel"
                        ? `${item.clip?.files?.length || item.clip?.slides?.length || 1} slide`
                        : item.media_type === "photo"
                        ? "1 foto"
                        : `${item.duration}s`}
                    </p>

                    {item.error && (
                      <p className="rounded-xl border border-red-500/35 bg-red-500/10 px-3 py-1.5 text-xs text-red-200">
                        {item.error}
                      </p>
                    )}

                    {Object.keys(item.publish_results || {}).length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {Object.entries(item.publish_results).map(([plat, r]) => (
                          <span
                            key={plat}
                            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
                              r.ok
                                ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300"
                                : "border-red-400/40 bg-red-500/15 text-red-300"
                            }`}
                          >
                            {plat.toUpperCase()}: {r.ok ? "OK" : "Gagal"}
                            {r.ok && r.url && (
                              <a href={r.url} target="_blank" rel="noreferrer" className="underline">
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            )}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Action buttons */}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {item.status === "scheduled" && (
                        <button
                          type="button"
                          onClick={() => (isManualOpen ? setManualId(null) : openManual(item))}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500/20 px-3.5 py-1.5 text-xs font-extrabold text-emerald-200 ring-1 ring-emerald-400/40 hover:bg-emerald-500/30"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Tandai Upload Manual
                        </button>
                      )}

                      {isPhoto ? (
                        <a
                          href={`/api/contents/${item.id}/download-zip`}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#121926] px-3 py-1.5 text-xs font-bold text-[#F8FAFC] hover:border-[#08E8F8]"
                        >
                          <Download className="h-3.5 w-3.5" /> ZIP Foto
                        </a>
                      ) : (
                        <>
                          <a
                            href={`/api/contents/${item.id}/files/${item.file}?download=1`}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#121926] px-3 py-1.5 text-xs font-bold text-[#F8FAFC] hover:border-[#08E8F8]"
                          >
                            <Download className="h-3.5 w-3.5" /> MP4
                          </a>
                          {item.thumb && (
                            <a
                              href={`/api/contents/${item.id}/files/${item.thumb}?download=1`}
                              className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#121926] px-3 py-1.5 text-xs font-bold text-[#F8FAFC] hover:border-[#FF8A00]"
                            >
                              <ImageDown className="h-3.5 w-3.5" /> Thumb
                            </a>
                          )}
                        </>
                      )}

                      {isPublishing && (
                        <span className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-500/20 px-3 py-1.5 text-xs font-bold text-indigo-300">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Memproses...
                        </span>
                      )}

                      <button
                        type="button"
                        onClick={() => onOpenContent(item.id)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#121926] px-3 py-1.5 text-xs font-bold text-[#F8FAFC] hover:border-[#08E8F8]"
                      >
                        <Pencil className="h-3.5 w-3.5" />{" "}
                        {item.status === "published" ? "Lihat di Published" : "Edit / Improve"}
                      </button>

                      {item.status === "scheduled" && (
                        <>
                          <button
                            type="button"
                            onClick={() => (isEditing ? setEditingId(null) : openReschedule(item))}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/35 bg-sky-500/10 px-3 py-1.5 text-xs font-bold text-sky-300 hover:bg-sky-500/20"
                          >
                            <CalendarClock className="h-3.5 w-3.5" /> Ubah Jadwal
                          </button>
                          <button
                            type="button"
                            onClick={() => handleUnschedule(item.id)}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#121926] px-3 py-1.5 text-xs font-semibold text-[#CBD5E1] hover:border-amber-400/50"
                          >
                            <XCircle className="h-3.5 w-3.5" /> Batalkan
                          </button>
                        </>
                      )}
                    </div>

                    {/* Inline Manual Progress / Complete Form */}
                    {isManualOpen && (
                      <div className="mt-3 space-y-3 rounded-2xl border border-emerald-400/35 bg-[#121926] p-4 text-xs">
                        <p className="font-bold text-emerald-300">
                          Checklist Upload Manual / Native Schedule (AGY)
                        </p>

                        <div className="flex flex-wrap items-center gap-3 font-bold text-[#CBD5E1]">
                          {ALL_PLATFORMS.filter((p) => !(isPhoto && p === "youtube")).map((p) => (
                            <label key={p} className="flex cursor-pointer items-center gap-1.5">
                              <input
                                type="checkbox"
                                checked={manualPlatforms.includes(p)}
                                onChange={() => toggleManualPlatform(p)}
                                className="h-3.5 w-3.5 accent-emerald-400"
                              />
                              {platformLabel(p)}
                            </label>
                          ))}
                        </div>

                        {manualPlatforms.length > 0 && (
                          <div className="grid gap-2 sm:grid-cols-2">
                            {manualPlatforms.map((plat) => (
                              <div key={plat}>
                                <label className="text-[10px] font-bold text-[#94A3B8] uppercase">
                                  URL {plat} (opsional)
                                </label>
                                <input
                                  value={manualUrls[plat] || ""}
                                  onChange={(e) =>
                                    setManualUrls((prev) => ({ ...prev, [plat]: e.target.value }))
                                  }
                                  placeholder={`Tempel link ${plat}...`}
                                  className="mt-1 w-full rounded-lg border border-white/15 bg-[#182235] px-2.5 py-1.5 text-xs text-[#F8FAFC] placeholder:text-[#64748B]"
                                />
                              </div>
                            ))}
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-3">
                          <input
                            value={manualNote}
                            onChange={(e) => setManualNote(e.target.value)}
                            placeholder="Catatan opsional (mis. dijadwalkan native 19:00 WIB)..."
                            className="min-w-[220px] flex-1 rounded-lg border border-white/15 bg-[#182235] px-2.5 py-1.5 text-xs text-[#F8FAFC] placeholder:text-[#64748B]"
                          />
                          <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[#CBD5E1]">
                            <input
                              type="checkbox"
                              checked={manualCleanup}
                              onChange={(e) => setManualCleanup(e.target.checked)}
                              className="h-3.5 w-3.5 accent-emerald-400"
                            />
                            Bersihkan raw saat selesai
                          </label>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={manualBusy || manualPlatforms.length === 0}
                            onClick={() => handleMarkManual(item, true)}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/40 bg-[#182235] px-3.5 py-2 text-xs font-bold text-emerald-200 hover:bg-emerald-500/15 disabled:opacity-50"
                          >
                            {manualBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            Simpan Progress
                          </button>
                          <button
                            type="button"
                            disabled={manualBusy || manualPlatforms.length === 0}
                            onClick={() => handleMarkManual(item, false)}
                            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-400 px-3.5 py-2 text-xs font-extrabold text-[#0B111E] hover:bg-emerald-300 disabled:opacity-50"
                          >
                            {manualBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            Selesai Semua &rarr; Published
                          </button>
                          <button
                            type="button"
                            onClick={() => setManualId(null)}
                            className="rounded-xl border border-white/15 px-3 py-2 text-xs font-semibold text-[#94A3B8] hover:text-white"
                          >
                            Tutup
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Inline Reschedule Form */}
                    {isEditing && (
                      <div className="mt-3 flex flex-wrap items-end gap-3 rounded-2xl border border-sky-400/30 bg-[#121926] p-3.5">
                        <div>
                          <label className="text-[11px] font-semibold text-[#94A3B8]">Jadwal Baru (WIB)</label>
                          <input
                            type="datetime-local"
                            value={editTime}
                            onChange={(e) => setEditTime(e.target.value)}
                            className="mt-1 block rounded-xl border border-white/15 bg-[#182235] px-3 py-1.5 text-xs text-[#F8FAFC]"
                          />
                        </div>

                        <div className="flex flex-wrap items-center gap-3 pb-1 text-xs font-bold text-[#CBD5E1]">
                          {!isPhoto && (
                            <label className="flex cursor-pointer items-center gap-1.5">
                              <input
                                type="checkbox"
                                checked={editPlatforms.includes("youtube")}
                                onChange={() => togglePlatform("youtube")}
                                className="h-3.5 w-3.5 accent-[#FF8A00]"
                              />
                              YT Shorts
                            </label>
                          )}
                          <label className="flex cursor-pointer items-center gap-1.5">
                            <input
                              type="checkbox"
                              checked={editPlatforms.includes("facebook")}
                              onChange={() => togglePlatform("facebook")}
                              className="h-3.5 w-3.5 accent-[#08E8F8]"
                            />
                            FB Reels
                          </label>
                          <label className="flex cursor-pointer items-center gap-1.5">
                            <input
                              type="checkbox"
                              checked={editPlatforms.includes("instagram")}
                              onChange={() => togglePlatform("instagram")}
                              className="h-3.5 w-3.5 accent-pink-500"
                            />
                            IG Reels
                          </label>
                          <label className="flex cursor-pointer items-center gap-1.5">
                            <input
                              type="checkbox"
                              checked={editPlatforms.includes("tiktok")}
                              onChange={() => togglePlatform("tiktok")}
                              className="h-3.5 w-3.5 accent-white"
                            />
                            TikTok
                          </label>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleSaveReschedule(item.id)}
                          className="rounded-xl bg-[#08E8F8] px-4 py-2 text-xs font-extrabold text-[#0B111E] hover:bg-[#47F0FF]"
                        >
                          Simpan Jadwal
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
