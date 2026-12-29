import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Cookie,
  Cpu,
  HardDrive,
  Link2,
  Loader2,
  LogIn,
  Trash2,
  Unlink,
  UploadCloud,
} from "lucide-react";
import { api } from "../api";
import type { HealthInfo, Niche, SocialStatusResponse } from "../types";

interface Props {
  health: HealthInfo | null;
  onRefresh: () => void;
  oauthNotice?: string;
  oauthError?: string;
}

export function SettingsTab({ health, onRefresh, oauthNotice, oauthError }: Props) {
  const [social, setSocial] = useState<SocialStatusResponse | null>(null);
  const [testing, setTesting] = useState(false);
  const [llmResult, setLlmResult] = useState("");
  const [browser, setBrowser] = useState("brave");
  const [extracting, setExtracting] = useState(false);
  const [cookieMsg, setCookieMsg] = useState("");
  const [socialMsg, setSocialMsg] = useState("");
  const [tgBusy, setTgBusy] = useState(false);
  const [tgMsg, setTgMsg] = useState("");

  function loadSocial() {
    api.socialStatus().then(setSocial).catch(() => {});
  }

  useEffect(() => {
    loadSocial();
  }, []);

  async function handleDisconnectTikTok(niche: Niche) {
    setSocialMsg("");
    try {
      await api.disconnectTikTok(niche);
      setSocialMsg(`Akun TikTok Nukil ${niche === "podcast" ? "Podcast" : "Gaming"} diputuskan.`);
      loadSocial();
    } catch (err) {
      setSocialMsg(err instanceof Error ? err.message : "Gagal memutuskan TikTok.");
    }
  }

  async function handleTestLlm() {
    setTesting(true);
    setLlmResult("");
    try {
      const res = await api.testLlm();
      if (res.providers && res.providers.length > 0) {
        const lines = res.providers.map((p) =>
          p.ok
            ? `${p.provider} (${p.model}): OK ${p.latency_ms}ms`
            : `${p.provider} (${p.model}): Gagal — ${p.error}`
        );
        setLlmResult(lines.join(" | "));
      } else if (res.ok) {
        setLlmResult(`OK — model: ${res.model} (${res.latency_ms}ms, ${res.tokens} token)`);
      } else {
        setLlmResult(`Gagal: ${res.error}`);
      }
    } catch (err) {
      setLlmResult(err instanceof Error ? err.message : "Error koneksi LLM");
    } finally {
      setTesting(false);
    }
  }

  async function handleTestTelegram() {
    setTgBusy(true);
    setTgMsg("");
    try {
      const res = await api.testTelegram();
      setTgMsg(res.ok ? "Notifikasi Telegram terkirim!" : `Gagal: ${res.error}`);
    } catch (err) {
      setTgMsg(err instanceof Error ? err.message : "Gagal test Telegram");
    } finally {
      setTgBusy(false);
    }
  }

  async function handleCookieFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setCookieMsg("");
    try {
      const res = await api.uploadCookies(file);
      setCookieMsg(`cookies.txt diunggah (${(res.size_bytes / 1024).toFixed(1)} KB).`);
      onRefresh();
    } catch (err) {
      setCookieMsg(err instanceof Error ? err.message : "Gagal unggah cookies.txt");
    }
  }

  async function handleExtractBrowser() {
    setExtracting(true);
    setCookieMsg("");
    try {
      const res = await api.extractBrowserCookies(browser);
      setCookieMsg(
        `Berhasil mengambil cookies dari ${res.browser} (${(res.size_bytes / 1024).toFixed(1)} KB).`
      );
      onRefresh();
    } catch (err) {
      setCookieMsg(err instanceof Error ? err.message : "Gagal mengambil cookies dari browser");
    } finally {
      setExtracting(false);
    }
  }

  async function handleDeleteCookies() {
    await api.deleteCookies();
    setCookieMsg("cookies.txt dihapus.");
    onRefresh();
  }

  return (
    <div className="space-y-5">
      {/* OAuth callback notices */}
      {oauthNotice && (
        <div className="flex items-center gap-2 rounded-2xl border border-emerald-400/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          {oauthNotice}
        </div>
      )}
      {oauthError && (
        <div className="rounded-2xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200">
          Login TikTok gagal: {oauthError}
        </div>
      )}
      {socialMsg && (
        <div className="rounded-2xl border border-[#08E8F8]/35 bg-[#08E8F8]/10 px-4 py-2.5 text-xs text-[#3EEFFF]">
          {socialMsg}
        </div>
      )}

      {/* Social Accounts Connection Status */}
      <div className="space-y-4 rounded-3xl border border-white/10 bg-[#182235] p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-base font-extrabold text-[#F8FAFC]">
              <Link2 className="h-4 w-4 text-[#08E8F8]" /> Koneksi Akun Sosmed
            </h2>
            <p className="mt-0.5 text-xs text-[#94A3B8]">
              Status token YouTube Shorts, Facebook Reels, Instagram Reels, dan TikTok Direct Post per kanal.
            </p>
          </div>
          {social && (
            <span
              className={`rounded-full px-3 py-1 text-[11px] font-bold ${
                social.tiktok_configured
                  ? "bg-emerald-500/15 text-emerald-300"
                  : "bg-amber-500/15 text-amber-300"
              }`}
            >
              {social.tiktok_configured ? "TikTok API Siap" : "TIKTOK_CLIENT_KEY belum diisi (.env)"}
            </span>
          )}
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          {(["podcast", "gaming"] as Niche[]).map((niche) => {
            const st = social?.niches?.[niche];
            const accent = niche === "podcast" ? "#FF8A00" : "#08E8F8";
            const tt = st?.tiktok;
            return (
              <div
                key={niche}
                className="space-y-3 rounded-2xl border bg-[#121926] p-4"
                style={{ borderColor: niche === "podcast" ? "rgba(255,138,0,0.35)" : "rgba(8,232,248,0.35)" }}
              >
                <p className="text-sm font-extrabold" style={{ color: accent }}>
                  Nukil {niche === "podcast" ? "Podcast" : "Gaming"}
                </p>

                <div className="space-y-2 text-xs">
                  {/* YouTube */}
                  <div className="flex items-center justify-between rounded-xl border border-white/10 bg-[#182235] px-3 py-2.5">
                    <span className="font-bold text-[#F8FAFC]">YouTube Shorts</span>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                        st?.youtube.connected
                          ? "bg-emerald-500/15 text-emerald-300"
                          : "bg-slate-500/20 text-slate-300"
                      }`}
                    >
                      {st?.youtube.connected ? "Terhubung" : "Belum"}
                    </span>
                  </div>

                  {/* Facebook */}
                  <div className="flex items-center justify-between rounded-xl border border-white/10 bg-[#182235] px-3 py-2.5">
                    <div>
                      <p className="font-bold text-[#F8FAFC]">Facebook Reels</p>
                      {st?.facebook.page_name && (
                        <p className="text-[11px] text-[#94A3B8]">{st.facebook.page_name}</p>
                      )}
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                        st?.facebook.connected
                          ? "bg-emerald-500/15 text-emerald-300"
                          : "bg-slate-500/20 text-slate-300"
                      }`}
                    >
                      {st?.facebook.connected ? "Terhubung" : "Belum"}
                    </span>
                  </div>

                  {/* Instagram */}
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#182235] px-3 py-2.5">
                    <div className="flex min-w-0 items-center gap-2.5">
                      {st?.instagram?.connected && st.instagram.avatar_url ? (
                        <img
                          src={st.instagram.avatar_url}
                          alt={st.instagram.username || "Instagram"}
                          className="h-8 w-8 shrink-0 rounded-full border border-white/15 object-cover"
                        />
                      ) : null}
                      <div className="min-w-0">
                        <p className="font-bold text-[#F8FAFC]">Instagram Reels</p>
                        {st?.instagram?.connected && (
                          <p className="truncate text-[11px] text-[#94A3B8]">
                            @{st.instagram.username || st.instagram.ig_user_id}
                            {st.instagram.has_publish_perm ? "" : " · izin publish kurang"}
                          </p>
                        )}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                        st?.instagram?.connected && st.instagram.has_publish_perm
                          ? "bg-emerald-500/15 text-emerald-300"
                          : st?.instagram?.connected
                          ? "bg-amber-500/15 text-amber-300"
                          : "bg-slate-500/20 text-slate-300"
                      }`}
                    >
                      {st?.instagram?.connected && st.instagram.has_publish_perm
                        ? "Terhubung"
                        : st?.instagram?.connected
                        ? "Perlu izin"
                        : "Belum"}
                    </span>
                  </div>

                  {/* TikTok */}
                  <div className="space-y-2.5 rounded-xl border border-white/10 bg-[#182235] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        {tt?.connected && tt.avatar_url ? (
                          <img
                            src={tt.avatar_url}
                            alt={tt.display_name || "TikTok"}
                            className="h-9 w-9 shrink-0 rounded-full border border-white/15 object-cover"
                          />
                        ) : null}
                        <div className="min-w-0">
                          <p className="font-bold text-[#F8FAFC]">TikTok (Direct Post)</p>
                          {tt?.connected && (
                            <p className="truncate text-[11px] text-[#94A3B8]">
                              {tt.display_name || "TikTok User"}
                              {tt.username ? ` (@${tt.username})` : ""}
                            </p>
                          )}
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                          tt?.connected
                            ? "bg-emerald-500/15 text-emerald-300"
                            : "bg-slate-500/20 text-slate-300"
                        }`}
                      >
                        {tt?.connected ? "Terhubung" : "Belum"}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href={`/api/tiktok/auth?niche=${niche}&return_to=${encodeURIComponent("/?tab=settings")}`}
                        className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-extrabold text-[#0B111E]"
                        style={{ backgroundColor: accent }}
                      >
                        <LogIn className="h-3.5 w-3.5" />
                        {tt?.connected ? "Reconnect TikTok" : "Login with TikTok"}
                      </a>
                      {tt?.connected && (
                        <button
                          type="button"
                          onClick={() => handleDisconnectTikTok(niche)}
                          className="inline-flex items-center gap-1 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-1.5 text-xs font-bold text-red-200 hover:bg-red-500/20"
                        >
                          <Unlink className="h-3.5 w-3.5" /> Putuskan
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {social?.tiktok_redirect_uri && (
          <p className="text-[11px] text-[#94A3B8]">
            Redirect URI OAuth TikTok: <code className="text-[#CBD5E1]">{social.tiktok_redirect_uri}</code>
          </p>
        )}
      </div>

      <div className="grid gap-5 md:grid-cols-2">
        {/* System Health */}
        <div className="space-y-4 rounded-3xl border border-white/10 bg-[#182235] p-6">
          <h2 className="flex items-center gap-2 text-base font-extrabold text-[#F8FAFC]">
            <HardDrive className="h-4 w-4 text-[#08E8F8]" /> Status Server VPS
          </h2>

          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div className="rounded-2xl border border-white/10 bg-[#121926] p-3.5">
              <dt className="text-xs text-[#94A3B8]">Disk Tersisa</dt>
              <dd className="mt-1 font-extrabold text-[#F8FAFC]">
                {health ? `${health.disk_free_gb} / ${health.disk_total_gb} GB` : "-"}
              </dd>
            </div>
            <div className="rounded-2xl border border-white/10 bg-[#121926] p-3.5">
              <dt className="text-xs text-[#94A3B8]">RAM VPS</dt>
              <dd className="mt-1 font-extrabold text-[#F8FAFC]">
                {health && health.ram_total_mb > 0
                  ? `${health.ram_used_mb} / ${health.ram_total_mb} MB`
                  : "macOS Local"}
              </dd>
            </div>
            <div className="col-span-2 rounded-2xl border border-white/10 bg-[#121926] p-3.5">
              <dt className="text-xs text-[#94A3B8]">Worker Aktif</dt>
              <dd className="mt-1 font-bold text-[#F8FAFC]">
                {health?.active_job_id ? `Job ${health.active_job_id}` : "Idle (concurrency = 1)"}
              </dd>
            </div>
            <div className="col-span-2 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/10 bg-[#121926] p-3.5">
              <div>
                <dt className="text-xs text-[#94A3B8]">Notifikasi Telegram</dt>
                <dd className={`mt-0.5 text-xs font-bold ${health?.telegram_configured ? "text-emerald-400" : "text-amber-300"}`}>
                  {health?.telegram_configured ? "Aktif (awaiting_plan / publish / fail)" : "Belum diisi (.env)"}
                </dd>
                {tgMsg && <p className="mt-1 text-[11px] text-[#3EEFFF]">{tgMsg}</p>}
              </div>
              <button
                type="button"
                onClick={handleTestTelegram}
                disabled={tgBusy || !health?.telegram_configured}
                className="rounded-xl border border-white/15 bg-[#182235] px-3 py-1.5 text-[11px] font-bold text-[#F8FAFC] hover:border-[#08E8F8] disabled:opacity-45"
              >
                {tgBusy ? "Mengirim..." : "Test Telegram"}
              </button>
            </div>
          </dl>
        </div>

        {/* LLM Providers (NBytes + KoboiLLM Backup) */}
        <div className="space-y-4 rounded-3xl border border-white/10 bg-[#182235] p-6">
          <h2 className="flex items-center gap-2 text-base font-extrabold text-[#F8FAFC]">
            <Cpu className="h-4 w-4 text-[#FF8A00]" /> LLM Providers (NBytes + KoboiLLM Backup)
          </h2>
          <div className="space-y-1.5 text-sm text-[#CBD5E1]">
            <p>
              Utama (NBytes):{" "}
              <strong className={health?.llm_configured ? "text-emerald-400" : "text-amber-300"}>
                {health?.llm_configured ? "Terpasang" : "Belum diisi"}
              </strong>
              <span className="ml-1.5 text-xs text-[#94A3B8]">
                ({health?.llm_model || "-"} → {health?.llm_fallback_model || "-"})
              </span>
            </p>
            <p>
              Backup (KoboiLLM):{" "}
              <strong className={health?.llm_backup_configured ? "text-emerald-400" : "text-amber-300"}>
                {health?.llm_backup_configured ? "Terpasang" : "Belum diisi"}
              </strong>
              <span className="ml-1.5 text-xs text-[#94A3B8]">
                ({health?.llm_backup_model || "gpt-6-luna"})
              </span>
            </p>
          </div>

          <button
            type="button"
            onClick={handleTestLlm}
            disabled={testing}
            className="inline-flex items-center gap-2 rounded-xl bg-[#FF8A00] px-4 py-2 text-xs font-extrabold text-[#0B111E] hover:bg-[#FFA033] disabled:opacity-60"
          >
            {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Cpu className="h-3.5 w-3.5" />}
            Test Koneksi LLM
          </button>

          {llmResult && (
            <p className="rounded-xl border border-white/10 bg-[#121926] px-3 py-2 text-xs text-[#CBD5E1]">
              {llmResult}
            </p>
          )}
        </div>
      </div>

      {/* cookies.txt manager */}
      <div className="space-y-4 rounded-3xl border border-white/10 bg-[#182235] p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-extrabold text-[#F8FAFC]">
              <Cookie className="h-4 w-4 text-[#08E8F8]" /> YouTube `cookies.txt`
            </h2>
            <p className="mt-1 text-xs text-[#94A3B8]">
              Upload ulang file export Netscape `cookies.txt` jika `yt-dlp` di IP VPS meminta verifikasi login.
            </p>
          </div>
          <span
            className={`rounded-full px-3 py-1 text-xs font-bold ${
              health?.cookies_present
                ? "bg-emerald-500/15 text-emerald-300"
                : "bg-slate-500/20 text-slate-300"
            }`}
          >
            {health?.cookies_present
              ? `Aktif (${((health.cookies_size_bytes || 0) / 1024).toFixed(1)} KB)`
              : "Belum diunggah"}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <select
            value={browser}
            onChange={(e) => setBrowser(e.target.value)}
            aria-label="Pilih browser"
            className="rounded-xl border border-white/15 bg-[#121926] px-3 py-2.5 text-xs font-bold text-[#F8FAFC]"
          >
            <option value="brave">Brave</option>
            <option value="chrome">Chrome</option>
            <option value="firefox">Firefox</option>
            <option value="edge">Edge</option>
            <option value="safari">Safari</option>
          </select>

          <button
            type="button"
            onClick={handleExtractBrowser}
            disabled={extracting}
            className="inline-flex items-center gap-2 rounded-xl bg-[#FF8A00] px-4 py-2.5 text-xs font-extrabold text-[#0B111E] hover:bg-[#FFA033] disabled:opacity-60"
          >
            {extracting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Cookie className="h-4 w-4" />}
            Ambil dari Browser (Lokal)
          </button>

          <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-[#08E8F8] px-4 py-2.5 text-xs font-extrabold text-[#0B111E] hover:bg-[#47F0FF]">
            <UploadCloud className="h-4 w-4" />
            Upload cookies.txt (VPS)
            <input type="file" accept=".txt" onChange={handleCookieFile} className="hidden" />
          </label>

          {health?.cookies_present && (
            <button
              type="button"
              onClick={handleDeleteCookies}
              className="inline-flex items-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs font-bold text-red-200"
            >
              <Trash2 className="h-3.5 w-3.5" /> Hapus
            </button>
          )}
        </div>

        {cookieMsg && <p className="text-xs text-[#3EEFFF]">{cookieMsg}</p>}
      </div>
    </div>
  );
}
