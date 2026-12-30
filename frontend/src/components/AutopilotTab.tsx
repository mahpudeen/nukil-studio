import { useEffect, useState } from "react";
import { CalendarClock, Play, Save } from "lucide-react";
import { api } from "../api";
import type { Job, ScheduleConfig } from "../types";

interface Props {
  onJobCreated: (job: Job) => void;
}

export function AutopilotTab({ onJobCreated }: Props) {
  const [items, setItems] = useState<ScheduleConfig[]>([]);
  const [runCounts, setRunCounts] = useState<Record<string, number>>({});
  const [msg, setMsg] = useState("");
  const [busyNiche, setBusyNiche] = useState("");

  async function load() {
    const res = await api.listSchedules();
    setItems(res.items);
    setRunCounts((prev) => {
      const next = { ...prev };
      for (const s of res.items) {
        if (next[s.niche] === undefined) next[s.niche] = s.videos_per_run ?? 3;
      }
      return next;
    });
  }

  useEffect(() => {
    load().catch(() => {});
  }, []);

  function patchLocal(idx: number, patch: Partial<ScheduleConfig>) {
    setItems((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  }

  async function handleSave(s: ScheduleConfig) {
    setMsg("");
    await api.updateSchedule(s.niche, {
      enabled: s.enabled,
      days: s.days,
      hour: s.hour,
      minute: s.minute,
      auto_upload: false,
      max_clips: s.max_clips,
      planner: s.planner || "auto",
      videos_per_run: s.videos_per_run ?? 3,
      friday_videos_per_run: s.friday_videos_per_run ?? 6,
      auto_cleanup_raw: s.auto_cleanup_raw ?? true,
    });
    setMsg(`Jadwal Autopilot Nukil ${s.niche === "podcast" ? "Podcast" : "Gaming"} tersimpan.`);
    await load();
  }

  async function handleRunNow(s: ScheduleConfig) {
    setMsg("");
    setBusyNiche(s.niche);
    try {
      const count = runCounts[s.niche] ?? s.videos_per_run ?? 3;
      const res = await api.runScheduleNow(s.niche, count);
      if (res.enqueued && res.job) {
        const total = res.count ?? res.jobs?.length ?? 1;
        setMsg(
          `${total} video Nukil ${s.niche === "podcast" ? "Podcast" : "Gaming"} berhasil masuk antrean render (maks 1 video per kreator di pass pertama).`
        );
        if (total === 1) {
          onJobCreated(res.job);
        }
      } else {
        setMsg(res.reason || "Tidak ada video baru untuk diklip.");
      }
    } catch (err) {
      setMsg(err instanceof Error ? err.message : "Gagal menjalankan autopilot");
    } finally {
      setBusyNiche("");
    }
  }

  return (
    <div className="space-y-5">
      <div className="max-w-3xl">
        <h2 className="flex items-center gap-2 text-lg font-extrabold text-[#F8FAFC]">
          <CalendarClock className="h-5 w-5 text-[#08E8F8]" />
          Jadwal Autopilot Malam (WIB)
        </h2>
        <p className="mt-1 text-sm text-[#94A3B8]">
          Produksi stok klip otomatis saat malam (disarankan <strong>00:30</strong> Gaming &amp;{" "}
          <strong>02:30</strong> Podcast), lalu pagi tinggal jalankan{" "}
          <code className="text-[#08E8F8]">/nukil plan</code> di AGY agar klip terbaik &amp; pemenang
          kemarin langsung dijadwalkan ke tab <strong>Schedule</strong>.
        </p>
      </div>

      {msg && (
        <div className="rounded-xl border border-[#08E8F8]/35 bg-[#08E8F8]/10 px-4 py-2.5 text-sm text-[#3EEFFF]">
          {msg}
        </div>
      )}

      <div className="grid gap-5 md:grid-cols-2">
        {items.map((s, idx) => {
          const color = s.niche === "podcast" ? "#FF8A00" : "#08E8F8";
          const vpr = s.videos_per_run ?? 3;
          const fvpr = s.friday_videos_per_run ?? 6;
          const autoClean = s.auto_cleanup_raw ?? true;
          const estDaily = vpr * s.max_clips;
          const estFriday = fvpr * s.max_clips;

          return (
            <div
              key={s.niche}
              className="space-y-4 rounded-3xl border bg-[#182235] p-4 sm:p-6"
              style={{ borderColor: s.enabled ? color : "rgba(255,255,255,0.1)" }}
            >
              <div className="flex items-center justify-between">
                <h3 className="text-lg font-extrabold text-[#F8FAFC]">
                  Nukil {s.niche === "podcast" ? "Podcast" : "Gaming"}
                </h3>
                <label className="flex cursor-pointer items-center gap-2 text-xs font-bold text-[#CBD5E1]">
                  <input
                    type="checkbox"
                    checked={s.enabled}
                    onChange={(e) => patchLocal(idx, { enabled: e.target.checked })}
                    className="h-4 w-4 accent-[#08E8F8]"
                  />
                  {s.enabled ? "Aktif" : "Nonaktif"}
                </label>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="col-span-2">
                  <label className="text-xs font-semibold text-[#94A3B8]">Hari (format cron)</label>
                  <select
                    value={s.days}
                    onChange={(e) => patchLocal(idx, { days: e.target.value })}
                    className="mt-1 w-full rounded-xl border border-white/15 bg-[#121926] px-3 py-2 text-sm text-[#F8FAFC]"
                  >
                    <option value="*">Setiap Hari (Rekomendasi)</option>
                    <option value="mon-fri">Senin – Jumat</option>
                    <option value="mon,wed,fri">Senin, Rabu, Jumat</option>
                    <option value="sat,sun">Sabtu &amp; Minggu (Weekend)</option>
                  </select>
                </div>

                <div>
                  <label className="text-xs font-semibold text-[#94A3B8]">Jam (WIB)</label>
                  <input
                    type="number"
                    min={0}
                    max={23}
                    value={s.hour}
                    onChange={(e) => patchLocal(idx, { hour: Number(e.target.value) })}
                    className="mt-1 w-full rounded-xl border border-white/15 bg-[#121926] px-3 py-2 text-sm text-[#F8FAFC]"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-[#94A3B8]">Menit</label>
                  <input
                    type="number"
                    min={0}
                    max={59}
                    value={s.minute}
                    onChange={(e) => patchLocal(idx, { minute: Number(e.target.value) })}
                    className="mt-1 w-full rounded-xl border border-white/15 bg-[#121926] px-3 py-2 text-sm text-[#F8FAFC]"
                  />
                </div>

                <div>
                  <label className="text-xs font-semibold text-[#94A3B8]">Video / Malam</label>
                  <input
                    type="number"
                    min={1}
                    max={8}
                    value={vpr}
                    onChange={(e) =>
                      patchLocal(idx, { videos_per_run: Math.max(1, Math.min(10, Number(e.target.value))) })
                    }
                    className="mt-1 w-full rounded-xl border border-white/15 bg-[#121926] px-3 py-2 text-sm text-[#F8FAFC]"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-[#94A3B8]">Khusus Jumat (Weekend)</label>
                  <input
                    type="number"
                    min={0}
                    max={12}
                    value={fvpr}
                    onChange={(e) =>
                      patchLocal(idx, {
                        friday_videos_per_run: Math.max(0, Math.min(12, Number(e.target.value))),
                      })
                    }
                    className="mt-1 w-full rounded-xl border border-white/15 bg-[#121926] px-3 py-2 text-sm text-[#F8FAFC]"
                  />
                </div>
              </div>

              <div className="rounded-xl border border-white/10 bg-[#121926]/70 px-3 py-2 text-[11px] text-[#CBD5E1]">
                Estimasi produksi: <strong>±{estDaily} klip/malam</strong> ({vpr} video × {s.max_clips} klip)
                {fvpr > 0 ? (
                  <>
                    {" · "}Jumat: <strong>±{estFriday} klip</strong> buat stok Sabtu–Minggu
                  </>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 text-xs font-semibold text-[#CBD5E1]">
                <label className="flex items-center gap-2">
                  <span>Maks Klip / Video</span>
                  <select
                    value={s.max_clips}
                    onChange={(e) => patchLocal(idx, { max_clips: Number(e.target.value) })}
                    className="rounded-lg border border-white/15 bg-[#121926] px-2.5 py-1 text-xs text-[#F8FAFC]"
                  >
                    <option value={1}>1</option>
                    <option value={2}>2</option>
                    <option value={3}>3</option>
                  </select>
                </label>

                <label className="flex items-center gap-2">
                  <span>Mode Kurasi</span>
                  <select
                    value={s.planner || "auto"}
                    onChange={(e) => patchLocal(idx, { planner: e.target.value as "auto" | "agy" })}
                    className="rounded-lg border border-white/15 bg-[#121926] px-2.5 py-1 text-xs text-[#F8FAFC]"
                  >
                    <option value="auto">Auto LLM (Otomatis)</option>
                    <option value="agy">Tunggu AGY (Neon)</option>
                  </select>
                </label>
              </div>

              <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-[#CBD5E1]">
                <input
                  type="checkbox"
                  checked={autoClean}
                  onChange={(e) => patchLocal(idx, { auto_cleanup_raw: e.target.checked })}
                  className="h-4 w-4 accent-[#08E8F8]"
                />
                Auto-simpan ke Content &amp; bersihkan file raw setelah selesai (hemat disk VPS)
              </label>

              {s.last_run_at && (
                <p className="text-[11px] text-[#94A3B8]">Terakhir jalan: {s.last_run_at}</p>
              )}

              <div className="flex flex-wrap items-center gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => handleSave(s)}
                  className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-extrabold text-[#0B111E]"
                  style={{ backgroundColor: color }}
                >
                  <Save className="h-3.5 w-3.5" /> Simpan
                </button>
                <div className="flex items-center gap-1.5 rounded-xl border border-white/20 bg-[#121926] p-1 pl-2.5">
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={runCounts[s.niche] ?? vpr}
                    onChange={(e) =>
                      setRunCounts((prev) => ({
                        ...prev,
                        [s.niche]: Math.max(1, Math.min(10, Number(e.target.value))),
                      }))
                    }
                    className="w-10 bg-transparent text-xs font-bold text-[#F8FAFC] focus:outline-none"
                    title="Jumlah video untuk dijalankan sekarang"
                  />
                  <button
                    type="button"
                    disabled={busyNiche === s.niche}
                    onClick={() => handleRunNow(s)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-3 py-1.5 text-xs font-bold text-[#F8FAFC] hover:bg-white/20 disabled:opacity-50"
                  >
                    <Play className="h-3.5 w-3.5" />{" "}
                    {busyNiche === s.niche ? "Memproses..." : "Jalankan Sekarang"}
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
