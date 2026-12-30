import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Pencil, Plus, Search, Sparkles, Trash2, Users, X } from "lucide-react";
import { api } from "../api";
import type { CreatorItem, Niche, PlatformTarget } from "../types";

const ALL_PLATFORMS: { key: PlatformTarget; label: string; short: string }[] = [
  { key: "youtube", label: "YouTube Shorts", short: "YT" },
  { key: "facebook", label: "Facebook Reels", short: "FB" },
  { key: "instagram", label: "Instagram Reels", short: "IG" },
  { key: "tiktok", label: "TikTok", short: "TT" },
];

const EMPTY_FORM = (niche: Niche): CreatorItem => ({
  name: "",
  slug: "",
  handle: "",
  channel_id: "",
  socials: {
    youtube: "",
    instagram: "",
    tiktok: "",
    facebook: "",
  },
  tags: niche === "podcast" ? ["podcast"] : ["gaming"],
  default_layout: niche === "podcast" ? "face" : "split",
  tabs: niche === "podcast" ? ["videos"] : ["videos", "streams"],
  blocked_platforms: [],
  active: true,
});

export function CreatorsTab() {
  const [niche, setNiche] = useState<Niche>("gaming");
  const [items, setItems] = useState<CreatorItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editingSlug, setEditingSlug] = useState<string | null>(null);
  const [form, setForm] = useState<CreatorItem>(EMPTY_FORM("gaming"));
  const [tagsText, setTagsText] = useState("gaming");
  const [resolving, setResolving] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (targetNiche: Niche) => {
    setLoading(true);
    try {
      const res = await api.listCreators(targetNiche);
      setItems(res.items);
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Gagal memuat daftar kreator" });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(niche);
    setFormOpen(false);
    setEditingSlug(null);
    setMsg(null);
  }, [niche, load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter((it) => {
      const hay = [
        it.name,
        it.slug,
        it.handle,
        ...(it.tags || []),
        it.socials.youtube || "",
        it.socials.instagram || "",
        it.socials.tiktok || "",
        it.socials.facebook || "",
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [items, search]);

  const activeCount = items.filter((it) => it.active).length;
  const accent = niche === "podcast" ? "#FF8A00" : "#08E8F8";

  function openAdd() {
    const empty = EMPTY_FORM(niche);
    setEditingSlug(null);
    setForm(empty);
    setTagsText(empty.tags.join(", "));
    setFormOpen(true);
    setMsg(null);
  }

  function openEdit(item: CreatorItem) {
    setEditingSlug(item.slug);
    setForm({
      ...item,
      blocked_platforms: item.blocked_platforms || [],
      socials: {
        youtube: item.socials.youtube || "",
        instagram: item.socials.instagram || "",
        tiktok: item.socials.tiktok || "",
        facebook: item.socials.facebook || "",
      },
    });
    setTagsText((item.tags || []).join(", "));
    setFormOpen(true);
    setMsg(null);
  }

  function closeForm() {
    setFormOpen(false);
    setEditingSlug(null);
  }

  function toggleTab(tabName: string) {
    setForm((prev) => {
      const has = prev.tabs.includes(tabName);
      const next = has ? prev.tabs.filter((t) => t !== tabName) : [...prev.tabs, tabName];
      return { ...prev, tabs: next.length ? next : ["videos"] };
    });
  }

  function toggleBlockedPlatform(plat: PlatformTarget) {
    setForm((prev) => {
      const cur = prev.blocked_platforms || [];
      const next = cur.includes(plat) ? cur.filter((p) => p !== plat) : [...cur, plat];
      return { ...prev, blocked_platforms: next };
    });
  }

  async function handleResolve() {
    const target = form.handle.trim();
    if (!target) {
      setMsg({ type: "err", text: "Isi Handle atau URL YouTube terlebih dahulu." });
      return;
    }
    setResolving(true);
    setMsg(null);
    try {
      const res = await api.resolveCreatorChannel(target);
      setForm((prev) => ({
        ...prev,
        channel_id: res.channel_id || prev.channel_id,
        name: prev.name.trim() || res.name || prev.name,
        handle: res.handle || prev.handle,
        slug: prev.slug.trim() || res.slug || prev.slug,
        socials: {
          ...prev.socials,
          youtube: prev.socials.youtube?.trim() || res.handle || prev.handle,
        },
      }));
      setMsg({ type: "ok", text: `Channel ditemukan: ${res.name || res.handle} (${res.channel_id})` });
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Gagal resolve Channel ID" });
    } finally {
      setResolving(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setMsg(null);
    const payload: CreatorItem = {
      ...form,
      tags: tagsText
        .split(",")
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean),
      socials: {
        youtube: form.socials.youtube?.trim() || null,
        instagram: form.socials.instagram?.trim() || null,
        tiktok: form.socials.tiktok?.trim() || null,
        facebook: form.socials.facebook?.trim() || null,
      },
    };
    try {
      if (editingSlug) {
        await api.updateCreator(niche, editingSlug, payload);
        setMsg({ type: "ok", text: `${payload.name} berhasil diperbarui.` });
      } else {
        await api.createCreator(niche, payload);
        setMsg({ type: "ok", text: `${payload.name} ditambahkan ke daftar ${niche}.` });
      }
      closeForm();
      await load(niche);
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Gagal menyimpan kreator" });
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActive(item: CreatorItem) {
    setMsg(null);
    try {
      await api.toggleCreatorActive(niche, item.slug, !item.active);
      await load(niche);
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Gagal ubah status aktif" });
    }
  }

  async function handleDelete(item: CreatorItem) {
    if (!window.confirm(`Hapus "${item.name}" dari daftar ${niche}?`)) return;
    setMsg(null);
    try {
      await api.deleteCreator(niche, item.slug);
      setMsg({ type: "ok", text: `${item.name} dihapus.` });
      await load(niche);
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Gagal menghapus kreator" });
    }
  }

  return (
    <div className="space-y-5">
      {/* Header + Niche Switch */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-extrabold text-[#F8FAFC]">
            <Users className="h-5 w-5" style={{ color: accent }} />
            Daftar Kreator &amp; Streamer
          </h2>
          <p className="mt-0.5 text-xs text-[#94A3B8]">
            {activeCount} aktif dari {items.length} total &middot; tersimpan langsung ke referensi skill ({niche === "podcast" ? "creators.json" : "streamers.json"}).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(["podcast", "gaming"] as Niche[]).map((n) => {
            const active = niche === n;
            const color = n === "podcast" ? "#FF8A00" : "#08E8F8";
            return (
              <button
                key={n}
                type="button"
                onClick={() => setNiche(n)}
                className={`rounded-xl border px-3.5 py-2 text-xs font-bold transition ${
                  active ? "bg-[#182235] text-[#F8FAFC]" : "border-white/10 bg-[#0D131E] text-[#94A3B8]"
                }`}
                style={active ? { borderColor: color } : undefined}
              >
                {n === "podcast" ? "Podcast" : "Gaming"}
              </button>
            );
          })}

          <button
            type="button"
            onClick={openAdd}
            className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-extrabold text-[#0B111E]"
            style={{ backgroundColor: accent }}
          >
            <Plus className="h-3.5 w-3.5" /> Tambah Kreator
          </button>
        </div>
      </div>

      {msg && (
        <div
          className={`rounded-xl border px-4 py-2.5 text-xs font-semibold ${
            msg.type === "ok"
              ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-300"
              : "border-red-500/40 bg-red-500/10 text-red-200"
          }`}
        >
          {msg.text}
        </div>
      )}

      {/* Inline Add / Edit Form */}
      {formOpen && (
        <form
          onSubmit={handleSubmit}
          className="space-y-4 rounded-3xl border bg-[#182235] p-4 sm:p-6"
          style={{ borderColor: accent }}
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-extrabold text-[#F8FAFC]">
              {editingSlug ? `Edit Kreator: ${form.name}` : `Tambah ${niche === "podcast" ? "Kreator Podcast" : "Streamer Gaming"}`}
            </h3>
            <button type="button" onClick={closeForm} className="rounded-lg p-1 text-[#94A3B8] hover:bg-white/10">
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="text-xs font-semibold text-[#94A3B8]">Handle / URL YouTube *</label>
              <div className="mt-1 flex flex-col gap-2 sm:flex-row">
                <input
                  required
                  value={form.handle}
                  onChange={(e) => setForm((p) => ({ ...p, handle: e.target.value }))}
                  placeholder="@WindahBasudara atau URL channel"
                  className="flex-1 rounded-xl border border-white/15 bg-[#121926] px-3 py-2 text-xs text-[#F8FAFC]"
                />
                <button
                  type="button"
                  onClick={handleResolve}
                  disabled={resolving}
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-white/20 bg-[#121926] px-3 py-2 text-xs font-bold text-[#3EEFFF] hover:border-[#08E8F8] disabled:opacity-50"
                >
                  {resolving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                  Resolve ID
                </button>
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold text-[#94A3B8]">Nama Kreator *</label>
              <input
                required
                value={form.name}
                onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                placeholder="Windah Basudara"
                className="mt-1 w-full rounded-xl border border-white/15 bg-[#121926] px-3 py-2 text-xs text-[#F8FAFC]"
              />
            </div>

            <div>
              <label className="text-xs font-semibold text-[#94A3B8]">Slug (otomatis bila kosong)</label>
              <input
                value={form.slug}
                onChange={(e) => setForm((p) => ({ ...p, slug: e.target.value }))}
                placeholder="windah-basudara"
                className="mt-1 w-full rounded-xl border border-white/15 bg-[#121926] px-3 py-2 text-xs text-[#F8FAFC]"
              />
            </div>

            <div>
              <label className="text-xs font-semibold text-[#94A3B8]">YouTube Channel ID</label>
              <input
                value={form.channel_id}
                onChange={(e) => setForm((p) => ({ ...p, channel_id: e.target.value }))}
                placeholder="UC..."
                className="mt-1 w-full rounded-xl border border-white/15 bg-[#121926] px-3 py-2 font-mono text-xs text-[#F8FAFC]"
              />
            </div>
          </div>

          {/* Social media credits */}
          <div className="rounded-2xl border border-white/10 bg-[#121926]/70 p-4">
            <p className="mb-2.5 text-xs font-bold text-[#CBD5E1]">
              Sosial Media Resmi (dipakai otomatis di baris kredit <code className="text-[#3EEFFF]">Sc:</code>)
            </p>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {(
                [
                  ["youtube", "YouTube", "@handle"],
                  ["instagram", "Instagram", "@handle"],
                  ["tiktok", "TikTok", "@handle"],
                  ["facebook", "Facebook", "nama / @page"],
                ] as const
              ).map(([key, label, ph]) => (
                <div key={key}>
                  <label className="text-[11px] font-semibold text-[#94A3B8]">{label}</label>
                  <input
                    value={form.socials[key] || ""}
                    onChange={(e) =>
                      setForm((p) => ({
                        ...p,
                        socials: { ...p.socials, [key]: e.target.value },
                      }))
                    }
                    placeholder={ph}
                    className="mt-1 w-full rounded-lg border border-white/15 bg-[#182235] px-3 py-1.5 text-xs text-[#F8FAFC]"
                  />
                </div>
              ))}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="text-xs font-semibold text-[#94A3B8]">Tags (pisah koma)</label>
              <input
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder="horror, variety, gaming"
                className="mt-1 w-full rounded-xl border border-white/15 bg-[#121926] px-3 py-2 text-xs text-[#F8FAFC]"
              />
            </div>

            <div>
              <label className="text-xs font-semibold text-[#94A3B8]">Default Layout</label>
              <select
                value={form.default_layout}
                onChange={(e) => setForm((p) => ({ ...p, default_layout: e.target.value }))}
                className="mt-1 w-full rounded-xl border border-white/15 bg-[#121926] px-3 py-2 text-xs text-[#F8FAFC]"
              >
                <option value="face">face (shot-locked)</option>
                <option value="split">split (facecam + game)</option>
                <option value="blur">blur</option>
                <option value="center">center</option>
              </select>
            </div>

            <div className="flex flex-col justify-end gap-2">
              <div className="flex flex-wrap items-center gap-4 text-xs font-semibold text-[#CBD5E1]">
                {(["videos", "streams"] as const).map((t) => (
                  <label key={t} className="flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={form.tabs.includes(t)}
                      onChange={() => toggleTab(t)}
                      className="h-3.5 w-3.5 accent-[#08E8F8]"
                    />
                    {t}
                  </label>
                ))}
                <label className="flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={form.active}
                    onChange={(e) => setForm((p) => ({ ...p, active: e.target.checked }))}
                    className="h-3.5 w-3.5 accent-emerald-400"
                  />
                  Aktif
                </label>
              </div>
            </div>
          </div>

          {/* Platform block rules */}
          <div className="rounded-2xl border border-rose-500/25 bg-rose-500/5 p-4">
            <p className="text-xs font-bold text-rose-200">
              Blokir Upload di Platform (mis. Copyright)
            </p>
            <p className="mt-0.5 text-[11px] text-[#94A3B8]">
              Platform yang dicentang tidak bisa dijadwalkan untuk kreator ini (juga otomatis dilewati oleh Analytics Repurpose &amp; <code className="text-[#CBD5E1]">/nukil plan</code>).
            </p>
            <div className="mt-2.5 flex flex-wrap gap-3 text-xs font-bold">
              {ALL_PLATFORMS.map((p) => {
                const blocked = (form.blocked_platforms || []).includes(p.key);
                return (
                  <label
                    key={p.key}
                    className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-1.5 transition ${
                      blocked
                        ? "border-rose-400/50 bg-rose-500/20 text-rose-200"
                        : "border-white/15 bg-[#121926] text-[#CBD5E1] hover:border-white/30"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={blocked}
                      onChange={() => toggleBlockedPlatform(p.key)}
                      className="h-3.5 w-3.5 accent-rose-500"
                    />
                    {p.label}
                  </label>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-2 pt-1">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-xl px-5 py-2 text-xs font-extrabold text-[#0B111E] disabled:opacity-60"
              style={{ backgroundColor: accent }}
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {editingSlug ? "Simpan Perubahan" : "Tambah ke Daftar"}
            </button>
            <button
              type="button"
              onClick={closeForm}
              className="rounded-xl border border-white/15 bg-[#121926] px-4 py-2 text-xs font-bold text-[#CBD5E1]"
            >
              Batal
            </button>
          </div>
        </form>
      )}

      {/* Search */}
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Cari nama, @handle, tag, atau akun sosmed..."
          className="w-full rounded-2xl border border-white/10 bg-[#182235] py-2.5 pr-4 pl-10 text-sm text-[#F8FAFC] placeholder-[#64748B] focus:border-[#08E8F8] focus:outline-none"
        />
      </div>

      {/* Creator list */}
      {loading ? (
        <div className="flex items-center justify-center gap-2 rounded-2xl border border-white/10 bg-[#182235] p-10 text-sm text-[#94A3B8]">
          <Loader2 className="h-4 w-4 animate-spin" /> Memuat daftar...
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-white/15 bg-[#182235]/40 p-10 text-center text-sm text-[#94A3B8]">
          Tidak ada kreator yang cocok.
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {filtered.map((item) => (
            <div
              key={item.slug}
              className={`flex flex-col justify-between gap-3 rounded-2xl border bg-[#182235] p-4 transition ${
                item.active ? "border-white/10" : "border-white/5 opacity-60"
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-extrabold text-[#F8FAFC]">{item.name}</h3>
                    <p className="text-xs text-[#94A3B8]">
                      {item.handle} &middot; {item.default_layout} &middot; {item.tabs.join("+")}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleToggleActive(item)}
                    className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                      item.active
                        ? "bg-emerald-500/15 text-emerald-300"
                        : "bg-slate-500/20 text-slate-400"
                    }`}
                  >
                    {item.active ? "Aktif" : "Off"}
                  </button>
                </div>

                {/* Social chips */}
                <div className="mt-3 flex flex-wrap gap-1.5 text-[11px]">
                  {(
                    [
                      ["YT", item.socials.youtube],
                      ["IG", item.socials.instagram],
                      ["TT", item.socials.tiktok],
                      ["FB", item.socials.facebook],
                    ] as const
                  ).map(([lbl, val]) => (
                    <span
                      key={lbl}
                      className={`rounded-md border px-2 py-0.5 ${
                        val
                          ? "border-white/15 bg-[#121926] text-[#CBD5E1]"
                          : "border-white/5 bg-[#121926]/40 text-[#64748B]"
                      }`}
                    >
                      <strong className="text-[#94A3B8]">{lbl}:</strong> {val || "—"}
                    </span>
                  ))}
                </div>

                {(item.blocked_platforms || []).length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    <span className="rounded-md border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[10px] font-extrabold text-rose-200">
                      ⛔ Blokir:{" "}
                      {(item.blocked_platforms || [])
                        .map((bp) => ALL_PLATFORMS.find((x) => x.key === bp)?.short || bp.toUpperCase())
                        .join(", ")}
                    </span>
                  </div>
                )}

                {item.tags.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {item.tags.map((t) => (
                      <span
                        key={t}
                        className="rounded-full bg-white/5 px-2 py-0.5 text-[10px] font-semibold text-[#94A3B8]"
                      >
                        #{t}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between border-t border-white/10 pt-2.5">
                <span className="truncate font-mono text-[10px] text-[#64748B]">
                  {item.channel_id || "channel_id kosong"}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => openEdit(item)}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-[#121926] px-2.5 py-1 text-[11px] font-bold text-[#F8FAFC] hover:border-[#08E8F8]"
                  >
                    <Pencil className="h-3 w-3" /> Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(item)}
                    className="inline-flex items-center gap-1 rounded-lg border border-red-500/25 bg-red-500/10 px-2.5 py-1 text-[11px] font-bold text-red-200 hover:bg-red-500/20"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
