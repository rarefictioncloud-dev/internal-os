import { useEffect, useMemo, useState } from "react";
import {
  addDoc, collection, deleteDoc, doc, limit, onSnapshot, orderBy, query, serverTimestamp, updateDoc,
} from "firebase/firestore";
import {
  AlertTriangle, Check, Info, Megaphone, Pencil, Pin, PinOff, Plus, Search, Send, Trash2, X, Zap,
} from "lucide-react";
import { auth, db } from "../firebase/config";
import { useAuth } from "../context/AuthContext";

const POSTER_ROLES = ["CEO", "COO", "MANAGER"];
const FULL_CONTROL_ROLES = ["CEO", "COO"];
const TITLE_MAX = 150;
const MESSAGE_MAX = 5000;
const NEW_WINDOW_MS = 24 * 60 * 60 * 1000;

const PRIORITIES = {
  NORMAL: {
    label: "General",
    icon: Info,
    rail: "from-black/25 to-black/10",
    chip: "border-black/10 bg-black/[0.04] text-black/60",
    iconBox: "bg-black/[0.05] text-black/60",
    glow: "",
  },
  IMPORTANT: {
    label: "Important",
    icon: AlertTriangle,
    rail: "from-amber-400 to-amber-600",
    chip: "border-amber-300/60 bg-amber-50 text-amber-700",
    iconBox: "bg-amber-50 text-amber-600",
    glow: "",
  },
  URGENT: {
    label: "Urgent",
    icon: Zap,
    rail: "from-red-500 to-red-700",
    chip: "border-red-300/60 bg-red-50 text-red-600",
    iconBox: "bg-[#050505] text-red-500",
    glow: "shadow-[0_18px_40px_-24px_rgba(239,68,68,.55)]",
  },
};

const FILTERS = [
  ["ALL", "All"],
  ["PINNED", "Pinned"],
  ["IMPORTANT", "Important"],
  ["URGENT", "Urgent"],
];

const millis = (v) => {
  if (!v) return 0;
  if (typeof v?.toMillis === "function") return v.toMillis();
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? 0 : t;
};

const timeAgo = (v) => {
  const t = millis(v);
  if (!t) return "Just now";
  const diff = Math.max(0, Date.now() - t);
  const min = Math.floor(diff / 60000);
  if (min < 1) return "Just now";
  if (min < 60) return `${min} min ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} hr ago`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day} day${day > 1 ? "s" : ""} ago`;
  return new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
};

const fullDate = (v) => {
  const t = millis(v);
  return t
    ? new Date(t).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" })
    : "";
};

const sentenceCase = (s) => {
  const lower = String(s || "").toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
};

const initialOf = (name) => String(name || "?").trim().charAt(0).toUpperCase() || "?";

const emptyForm = { title: "", message: "", priority: "NORMAL", pinned: false };

function Skeleton() {
  return (
    <div className="space-y-4 sm:space-y-5">
      {[0, 1, 2].map((i) => (
        <div key={i} className="relative overflow-hidden rounded-[22px] border border-black/[0.07] bg-white p-5 sm:rounded-[24px] sm:p-6">
          <div className="mb-4 flex items-center gap-3">
            <div className="h-10 w-10 animate-pulse rounded-[14px] bg-black/[0.06]" />
            <div className="space-y-2">
              <div className="h-3 w-32 animate-pulse rounded-full bg-black/[0.06]" />
              <div className="h-2.5 w-20 animate-pulse rounded-full bg-black/[0.05]" />
            </div>
          </div>
          <div className="mb-2 h-4 w-2/3 animate-pulse rounded-full bg-black/[0.07]" />
          <div className="h-3 w-full animate-pulse rounded-full bg-black/[0.05]" />
          <div className="mt-2 h-3 w-4/5 animate-pulse rounded-full bg-black/[0.05]" />
        </div>
      ))}
    </div>
  );
}

function SectionLabel({ children, count }) {
  return (
    <div className="flex items-center gap-2.5 px-1 pt-1">
      <span className="h-1 w-3 rounded-full bg-red-500" />
      <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-black/40">{children}</p>
      <span className="text-[11px] font-semibold tabular-nums text-black/30">{count}</span>
      <span className="h-px flex-1 bg-gradient-to-r from-black/10 to-transparent" />
    </div>
  );
}

export default function Announcements() {
  const { profile, user } = useAuth();
  const role = String(profile?.role || "").trim().toUpperCase();
  const uid = user?.uid || auth.currentUser?.uid || "";
  const authorName = profile?.name || user?.displayName || "Team member";
  const canPost = POSTER_ROLES.includes(role);
  const hasFullControl = FULL_CONTROL_ROLES.includes(role);

  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [filter, setFilter] = useState("ALL");
  const [search, setSearch] = useState("");

  const [composerOpen, setComposerOpen] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!uid) { setItems([]); setLoading(false); return undefined; }
    const q = query(collection(db, "announcements"), orderBy("createdAt", "desc"), limit(100));
    return onSnapshot(
      q,
      (snap) => {
        setItems(snap.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) })));
        setLoadError("");
        setLoading(false);
      },
      (error) => {
        console.error("Announcements listener error:", error);
        setLoadError("We couldn't load announcements right now. Please try again in a moment.");
        setLoading(false);
      },
    );
  }, [uid]);

  useEffect(() => {
    if (!notice) return undefined;
    const t = window.setTimeout(() => setNotice(""), 3000);
    return () => window.clearTimeout(t);
  }, [notice]);

  const canManage = (a) => hasFullControl || (role === "MANAGER" && a.createdBy === uid);

  const counts = useMemo(() => ({
    ALL: items.length,
    PINNED: items.filter((a) => a.pinned).length,
    IMPORTANT: items.filter((a) => a.priority === "IMPORTANT").length,
    URGENT: items.filter((a) => a.priority === "URGENT").length,
  }), [items]);

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return items
      .filter((a) => {
        if (filter === "PINNED") return !!a.pinned;
        if (filter === "IMPORTANT" || filter === "URGENT") return a.priority === filter;
        return true;
      })
      .filter((a) => !term
        || String(a.title || "").toLowerCase().includes(term)
        || String(a.message || "").toLowerCase().includes(term)
        || String(a.createdByName || "").toLowerCase().includes(term))
      .sort((a, b) => (Number(!!b.pinned) - Number(!!a.pinned)) || (millis(b.createdAt) - millis(a.createdAt)));
  }, [items, filter, search]);

  const pinnedVisible = visible.filter((a) => a.pinned);
  const restVisible = visible.filter((a) => !a.pinned);
  const showSections = pinnedVisible.length > 0 && restVisible.length > 0;

  const openComposer = () => {
    setEditingId(null);
    setForm(emptyForm);
    setFormError("");
    setComposerOpen(true);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const closeComposer = () => {
    setComposerOpen(false);
    setEditingId(null);
    setForm(emptyForm);
    setFormError("");
  };

  const startEdit = (a) => {
    setEditingId(a.id);
    setForm({
      title: a.title || "",
      message: a.message || "",
      priority: PRIORITIES[a.priority] ? a.priority : "NORMAL",
      pinned: !!a.pinned,
    });
    setFormError("");
    setComposerOpen(true);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const submit = async (e) => {
    e.preventDefault();
    const title = form.title.trim();
    const message = form.message.trim();
    if (!title) { setFormError("Please add a title."); return; }
    if (!message) { setFormError("Please write the announcement message."); return; }
    setSaving(true);
    setFormError("");
    try {
      if (editingId) {
        await updateDoc(doc(db, "announcements", editingId), {
          title,
          message,
          priority: form.priority,
          pinned: form.pinned,
          updatedAt: serverTimestamp(),
        });
        setNotice("Announcement updated");
      } else {
        await addDoc(collection(db, "announcements"), {
          title,
          message,
          priority: form.priority,
          pinned: form.pinned,
          createdBy: uid,
          createdByName: authorName,
          createdByRole: role,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        setNotice("Announcement published");
      }
      closeComposer();
    } catch (error) {
      console.error("Save announcement error:", error);
      setFormError(error?.code === "permission-denied"
        ? "You don't have permission to do that."
        : "Something went wrong while saving. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const togglePin = async (a) => {
    setBusyId(a.id);
    try {
      await updateDoc(doc(db, "announcements", a.id), { pinned: !a.pinned, updatedAt: serverTimestamp() });
      setNotice(a.pinned ? "Announcement unpinned" : "Announcement pinned");
    } catch (error) {
      console.error("Pin announcement error:", error);
      setNotice("Couldn't update the pin");
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (a) => {
    setBusyId(a.id);
    try {
      await deleteDoc(doc(db, "announcements", a.id));
      setConfirmDeleteId(null);
      if (editingId === a.id) closeComposer();
      setNotice("Announcement deleted");
    } catch (error) {
      console.error("Delete announcement error:", error);
      setNotice("Couldn't delete the announcement");
    } finally {
      setBusyId(null);
    }
  };

  const filterEmptyText = search.trim()
    ? "No announcements match your search."
    : filter === "ALL"
      ? "Nothing has been announced yet."
      : "No announcements in this view.";

  const renderCard = (a) => {
    const p = PRIORITIES[a.priority] || PRIORITIES.NORMAL;
    const PIcon = p.icon;
    const isNew = Date.now() - millis(a.createdAt) < NEW_WINDOW_MS;
    const manageable = canManage(a);
    const confirming = confirmDeleteId === a.id;
    const edited = millis(a.updatedAt) - millis(a.createdAt) > 60000;
    const iconBtn = "inline-flex h-10 min-w-10 items-center justify-center gap-1.5 rounded-[12px] px-2.5 text-[12.5px] font-semibold text-black/55 transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-500 sm:px-3.5";

    return (
      <article key={a.id}
        className={`group relative min-w-0 overflow-hidden rounded-[22px] border border-black/[0.08] bg-white transition duration-300 sm:rounded-[24px] sm:hover:-translate-y-0.5 sm:hover:shadow-[0_24px_50px_-28px_rgba(5,5,5,.4)] ${p.glow || "shadow-[0_14px_36px_-26px_rgba(5,5,5,.3)]"}`}
        style={{ animation: "annFadeIn .35s cubic-bezier(.2,.9,.25,1.05)" }}>
        <span className={`absolute inset-y-0 left-0 w-1 bg-gradient-to-b sm:w-[5px] ${p.rail}`} />
        <div className="p-5 pl-6 sm:p-7 sm:pl-9">
          {/* author row */}
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-[13px] border border-black/10 bg-[#f6f6f4] text-[14px] font-bold text-[#050505] sm:h-11 sm:w-11 sm:rounded-[14px] sm:text-[15px]">
                {initialOf(a.createdByName)}
              </span>
              <div className="min-w-0 leading-tight">
                <p className="truncate text-[13.5px] font-semibold text-[#050505]">{a.createdByName || "Team member"}</p>
                <p className="mt-0.5 truncate text-[11.5px] font-medium text-black/45" title={fullDate(a.createdAt)}>
                  {sentenceCase(a.createdByRole || "Team")} · {timeAgo(a.createdAt)}{edited ? " · Edited" : ""}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {isNew ? (
                <span className="rounded-full bg-gradient-to-b from-red-500 to-red-600 px-2.5 py-1 text-[10.5px] font-bold text-white shadow-[0_4px_10px_-2px_rgba(239,68,68,.6)]">
                  New
                </span>
              ) : null}
              {a.pinned ? (
                <span title="Pinned" className="grid h-7 w-7 place-items-center rounded-full bg-black/[0.05] text-[#050505]">
                  <Pin size={13} />
                </span>
              ) : null}
            </div>
          </div>

          {/* content */}
          <div className="mt-5 flex min-w-0 items-start gap-3.5">
            <span className={`mt-0.5 hidden h-8 w-8 shrink-0 place-items-center rounded-[11px] sm:grid ${p.iconBox}`}>
              <PIcon size={15} strokeWidth={2} />
            </span>
            <div className="min-w-0 flex-1">
              <span className={`mb-2 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-[3px] text-[10.5px] font-semibold ${p.chip}`}>
                <PIcon size={11} className="sm:hidden" />
                {p.label}
              </span>
              <h3 className="break-words text-[16px] font-bold leading-snug tracking-[-0.015em] text-[#050505] sm:text-[17px]">{a.title}</h3>
              <p className="mt-2 whitespace-pre-wrap break-words text-[13.5px] leading-[1.7] text-black/65">{a.message}</p>
            </div>
          </div>

          {/* actions */}
          {manageable ? (
            <div className="mt-6 border-t border-black/[0.06] pt-4 sm:mt-7">
              {confirming ? (
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                  <span className="text-[12.5px] font-semibold text-red-600">Delete this announcement permanently?</span>
                  <div className="grid grid-cols-2 gap-2 sm:flex">
                    <button type="button" onClick={() => setConfirmDeleteId(null)}
                      className="h-10 rounded-[12px] border border-black/10 px-4 text-[12.5px] font-semibold text-black/60 transition hover:bg-black/[0.05] hover:text-black">
                      Keep
                    </button>
                    <button type="button" disabled={busyId === a.id} onClick={() => remove(a)}
                      className="inline-flex h-10 items-center justify-center gap-1.5 rounded-[12px] bg-red-600 px-4 text-[12.5px] font-semibold text-white transition hover:bg-red-700 disabled:opacity-60">
                      <Trash2 size={13} />
                      {busyId === a.id ? "Deleting…" : "Delete"}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-end gap-1">
                  <button type="button" disabled={busyId === a.id} onClick={() => togglePin(a)}
                    aria-label={a.pinned ? "Unpin announcement" : "Pin announcement"} title={a.pinned ? "Unpin" : "Pin"}
                    className={`${iconBtn} hover:bg-black/[0.05] hover:text-black disabled:opacity-60`}>
                    {a.pinned ? <PinOff size={15} /> : <Pin size={15} />}
                    <span className="hidden sm:inline">{a.pinned ? "Unpin" : "Pin"}</span>
                  </button>
                  <button type="button" onClick={() => startEdit(a)}
                    aria-label="Edit announcement" title="Edit"
                    className={`${iconBtn} hover:bg-black/[0.05] hover:text-black`}>
                    <Pencil size={15} />
                    <span className="hidden sm:inline">Edit</span>
                  </button>
                  <button type="button" onClick={() => setConfirmDeleteId(a.id)}
                    aria-label="Delete announcement" title="Delete"
                    className={`${iconBtn} hover:bg-red-50 hover:text-red-600`}>
                    <Trash2 size={15} />
                    <span className="hidden sm:inline">Delete</span>
                  </button>
                </div>
              )}
            </div>
          ) : null}
        </div>
      </article>
    );
  };

  return (
    <div className="mx-auto w-full min-w-0 max-w-[1040px] px-4 pb-28 pt-6 sm:px-6 sm:pb-20 sm:pt-8 lg:px-8">
      {/* HERO */}
      <section className="relative overflow-hidden rounded-[26px] border border-black/[0.08] bg-white p-6 shadow-[0_24px_60px_-34px_rgba(5,5,5,.35)] sm:rounded-[30px] sm:p-9">
        <div className="pointer-events-none absolute -right-20 -top-24 h-72 w-72 rounded-full bg-red-500/[0.07] blur-[80px]" />
        <div className="pointer-events-none absolute inset-0 opacity-60" style={{
          backgroundImage: "radial-gradient(rgba(5,5,5,.08) 1px, transparent 1px)",
          backgroundSize: "20px 20px",
          maskImage: "linear-gradient(135deg, #000, transparent 55%)",
          WebkitMaskImage: "linear-gradient(135deg, #000, transparent 55%)",
        }} />

        <div className="relative flex flex-col gap-8 sm:gap-10">
          <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between sm:gap-8">
            <div className="flex min-w-0 items-center gap-4 sm:gap-5">
              <span className="grid h-14 w-14 shrink-0 place-items-center rounded-[18px] bg-[#050505] text-red-500 shadow-[0_14px_28px_-10px_rgba(5,5,5,.6)] sm:h-16 sm:w-16 sm:rounded-[20px]">
                <Megaphone size={24} strokeWidth={1.9} />
              </span>
              <h1 className="min-w-0 text-[21px] font-extrabold leading-[1.1] tracking-[-0.025em] text-[#050505] sm:text-[26px] lg:text-[30px]">
                What the team needs to know
              </h1>
            </div>

            {canPost && !composerOpen ? (
              <button type="button" onClick={openComposer}
                className="inline-flex h-12 w-full shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-[16px] bg-[#050505] px-6 text-[13px] font-semibold text-white shadow-[0_14px_28px_-12px_rgba(5,5,5,.7)] transition hover:-translate-y-0.5 hover:bg-black focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-500 sm:h-12 sm:w-auto">
                <Plus size={16} className="text-red-500" />
                New announcement
              </button>
            ) : null}
          </div>

          <div className="grid grid-cols-3 gap-3 sm:gap-4">
            {[["Total", counts.ALL], ["Pinned", counts.PINNED], ["Urgent", counts.URGENT]].map(([label, value]) => (
              <div key={label} className="rounded-[18px] border border-black/[0.07] bg-[#f6f6f4] px-4 py-4 sm:rounded-[20px] sm:px-6 sm:py-5">
                <p className="text-[11px] font-semibold text-black/45 sm:text-[12px]">{label}</p>
                <p className="mt-1.5 text-[26px] font-extrabold leading-none tabular-nums text-[#050505] sm:text-[32px]">{value}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* COMPOSER */}
      {canPost && composerOpen ? (
        <form onSubmit={submit}
          className="relative mt-6 overflow-hidden rounded-[24px] border border-black/[0.08] bg-white shadow-[0_24px_60px_-34px_rgba(5,5,5,.35)] sm:mt-8 sm:rounded-[28px]"
          style={{ animation: "annFadeIn .3s cubic-bezier(.2,.9,.25,1.05)" }}>
          <span className="absolute inset-y-0 left-0 w-1 bg-gradient-to-b from-red-500 to-red-700 sm:w-[5px]" />
          <div className="p-5 pl-6 sm:p-9 sm:pl-11">
            <div className="mb-6 flex items-center justify-between gap-3 sm:mb-7">
              <div className="flex min-w-0 items-center gap-3">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-[13px] bg-[#050505] text-red-500">
                  {editingId ? <Pencil size={17} /> : <Megaphone size={17} />}
                </span>
                <div className="min-w-0">
                  <h2 className="truncate text-[15.5px] font-bold tracking-[-0.01em] text-[#050505] sm:text-[16px]">
                    {editingId ? "Edit announcement" : "New announcement"}
                  </h2>
                  <p className="truncate text-[12px] text-black/45">Visible to everyone in the workspace</p>
                </div>
              </div>
              <button type="button" onClick={closeComposer} aria-label="Close composer"
                className="grid h-10 w-10 shrink-0 place-items-center rounded-[12px] text-black/40 transition hover:bg-black/[0.06] hover:text-black focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-500">
                <X size={17} />
              </button>
            </div>

            <label className="block">
              <span className="mb-1.5 flex items-center justify-between text-[12px] font-semibold text-black/60">
                Title
                <span className="font-medium tabular-nums text-black/35">{form.title.length}/{TITLE_MAX}</span>
              </span>
              <input
                value={form.title}
                maxLength={TITLE_MAX}
                onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
                placeholder="e.g. Office closed this Friday"
                className="h-12 w-full rounded-[14px] border border-black/10 bg-[#fafaf9] px-4 text-[16px] font-semibold text-[#050505] outline-none transition placeholder:font-normal placeholder:text-black/30 focus:border-red-500/60 focus:bg-white focus:ring-4 focus:ring-red-500/10 sm:text-[14px]"
              />
            </label>

            <label className="mt-5 block">
              <span className="mb-1.5 flex items-center justify-between text-[12px] font-semibold text-black/60">
                Message
                <span className="font-medium tabular-nums text-black/35">{form.message.length}/{MESSAGE_MAX}</span>
              </span>
              <textarea
                value={form.message}
                maxLength={MESSAGE_MAX}
                rows={5}
                onChange={(e) => setForm((f) => ({ ...f, message: e.target.value }))}
                placeholder="Write the details your team needs to know…"
                className="w-full resize-y rounded-[14px] border border-black/10 bg-[#fafaf9] px-4 py-3 text-[16px] leading-relaxed text-[#050505] outline-none transition placeholder:text-black/30 focus:border-red-500/60 focus:bg-white focus:ring-4 focus:ring-red-500/10 sm:text-[14px]"
              />
            </label>

            <div className="mt-6 grid gap-5 sm:grid-cols-[1fr_auto] sm:items-end">
              <div className="min-w-0">
                <span className="mb-1.5 block text-[12px] font-semibold text-black/60">Priority</span>
                <div className="grid grid-cols-3 gap-1 rounded-[14px] border border-black/[0.08] bg-[#f6f6f4] p-1 sm:inline-grid sm:w-auto">
                  {Object.entries(PRIORITIES).map(([key, p]) => {
                    const active = form.priority === key;
                    const PIcon = p.icon;
                    return (
                      <button key={key} type="button" onClick={() => setForm((f) => ({ ...f, priority: key }))}
                        aria-pressed={active}
                        className={`inline-flex h-10 items-center justify-center gap-1.5 rounded-[11px] px-2 text-[12.5px] font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-500 sm:px-3.5 ${
                          active ? "bg-white text-[#050505] shadow-[0_6px_14px_-6px_rgba(5,5,5,.35)]" : "text-black/50 hover:text-black"
                        }`}>
                        <PIcon size={14} className={active && key === "URGENT" ? "text-red-500" : active && key === "IMPORTANT" ? "text-amber-500" : ""} />
                        {p.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <button type="button" onClick={() => setForm((f) => ({ ...f, pinned: !f.pinned }))}
                aria-pressed={form.pinned}
                className={`inline-flex h-12 w-full items-center justify-center gap-2 rounded-[14px] border px-4 text-[12.5px] font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-500 sm:w-auto ${
                  form.pinned
                    ? "border-red-300/70 bg-red-50 text-red-600"
                    : "border-black/10 bg-white text-black/55 hover:bg-black/[0.03] hover:text-black"
                }`}>
                <Pin size={14} />
                {form.pinned ? "Pinned to top" : "Pin to top"}
              </button>
            </div>

            {formError ? (
              <p role="alert" className="mt-4 rounded-[12px] border border-red-200 bg-red-50 px-3.5 py-2.5 text-[12.5px] font-medium text-red-600">
                {formError}
              </p>
            ) : null}

            <div className="mt-7 grid grid-cols-2 gap-3 border-t border-black/[0.06] pt-5 sm:mt-8 sm:flex sm:justify-end sm:pt-6">
              <button type="button" onClick={closeComposer}
                className="h-12 rounded-[14px] border border-black/10 px-5 text-[13px] font-semibold text-black/60 transition hover:bg-black/[0.05] hover:text-black focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-500 sm:h-11 sm:border-transparent">
                Cancel
              </button>
              <button type="submit" disabled={saving}
                className="inline-flex h-12 items-center justify-center gap-2 rounded-[14px] bg-[#050505] px-6 text-[13px] font-semibold text-white shadow-[0_14px_28px_-12px_rgba(5,5,5,.7)] transition hover:bg-black disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-500 sm:h-11">
                {editingId ? <Check size={15} className="text-red-500" /> : <Send size={15} className="text-red-500" />}
                {saving ? "Saving…" : editingId ? "Save" : "Publish"}
              </button>
            </div>
          </div>
        </form>
      ) : null}

      {/* TOOLBAR */}
      <div className="mt-8 flex min-w-0 flex-col gap-4 sm:mt-10 md:flex-row md:items-center md:justify-between">
        <div className="ann-noscroll -mx-0.5 flex min-w-0 gap-2 overflow-x-auto px-0.5 py-1 md:flex-wrap md:overflow-visible">
          {FILTERS.map(([key, label]) => {
            const active = filter === key;
            return (
              <button key={key} type="button" onClick={() => setFilter(key)} aria-pressed={active}
                className={`inline-flex h-10 shrink-0 items-center gap-2 rounded-full border px-4 text-[12.5px] font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-500 md:h-9 ${
                  active
                    ? "border-[#050505] bg-[#050505] text-white shadow-[0_10px_20px_-10px_rgba(5,5,5,.6)]"
                    : "border-black/10 bg-white text-black/55 hover:border-black/20 hover:text-black"
                }`}>
                {label}
                <span className={`tabular-nums text-[11px] ${active ? "text-red-400" : "text-black/35"}`}>{counts[key]}</span>
              </button>
            );
          })}
        </div>
        <div className="relative w-full md:w-[260px]">
          <Search size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-black/35" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search announcements"
            className="h-11 w-full rounded-full border border-black/10 bg-white pl-10 pr-4 text-[16px] text-[#050505] outline-none transition placeholder:text-black/30 focus:border-red-500/60 focus:ring-4 focus:ring-red-500/10 md:h-10 md:text-[13px]" />
        </div>
      </div>

      {/* LIST */}
      <div className="mt-5 space-y-4 sm:mt-6 sm:space-y-5">
        {loading ? <Skeleton /> : null}

        {!loading && loadError ? (
          <div role="alert" className="rounded-[22px] border border-red-200 bg-red-50 p-6 text-center text-[13.5px] font-medium text-red-600">
            {loadError}
          </div>
        ) : null}

        {!loading && !loadError && visible.length === 0 ? (
          <div className="relative overflow-hidden rounded-[24px] border border-dashed border-black/15 bg-white px-6 py-16 text-center sm:rounded-[28px] sm:px-8 sm:py-24">
            <span className="mx-auto grid h-14 w-14 place-items-center rounded-[18px] bg-black/[0.04] text-black/35">
              <Megaphone size={24} />
            </span>
            <p className="mt-4 text-[15px] font-bold text-[#050505]">{filterEmptyText}</p>
            <p className="mx-auto mt-1 max-w-[340px] text-[13px] text-black/45">
              {canPost && filter === "ALL" && !search.trim()
                ? "Be the first to share an update with the team."
                : "Check back soon — new updates appear here as soon as they're posted."}
            </p>
            {canPost && filter === "ALL" && !search.trim() && !composerOpen ? (
              <button type="button" onClick={openComposer}
                className="mt-5 inline-flex h-12 items-center gap-2 whitespace-nowrap rounded-[14px] bg-[#050505] px-5 text-[13px] font-semibold text-white shadow-[0_14px_28px_-12px_rgba(5,5,5,.7)] transition hover:bg-black">
                <Plus size={15} className="text-red-500" />
                New announcement
              </button>
            ) : null}
          </div>
        ) : null}

        {!loading && !loadError && visible.length > 0 ? (
          showSections ? (
            <>
              <SectionLabel count={pinnedVisible.length}>Pinned</SectionLabel>
              {pinnedVisible.map(renderCard)}
              <div className="pt-2">
                <SectionLabel count={restVisible.length}>Latest</SectionLabel>
              </div>
              {restVisible.map(renderCard)}
            </>
          ) : visible.map(renderCard)
        ) : null}
      </div>

      {/* FLOATING ACTION BUTTON (mobile) */}
      {canPost && !composerOpen ? (
        <button type="button" onClick={openComposer} aria-label="New announcement"
          className="fixed bottom-5 right-5 z-30 grid h-14 w-14 place-items-center rounded-[18px] bg-[#050505] text-white shadow-[0_20px_40px_-10px_rgba(5,5,5,.7)] transition active:scale-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-500 sm:hidden"
          style={{ marginBottom: "env(safe-area-inset-bottom, 0px)" }}>
          <Plus size={24} className="text-red-500" />
        </button>
      ) : null}

      {/* TOAST */}
      {notice ? (
        <div className="pointer-events-none fixed inset-x-0 bottom-24 z-[100] flex justify-center px-4 sm:bottom-6">
          <div role="status" aria-live="polite"
            className="max-w-full rounded-full bg-[#050505] px-5 py-3 text-[13px] font-semibold text-white shadow-[0_20px_50px_-12px_rgba(5,5,5,.6)]"
            style={{ animation: "annFadeIn .3s cubic-bezier(.2,.9,.25,1.05)" }}>
            <span className="mr-2 inline-block h-1.5 w-1.5 rounded-full bg-red-500 align-middle" />
            {notice}
          </div>
        </div>
      ) : null}

      <style>{`
        @keyframes annFadeIn { from { opacity: 0; transform: translateY(10px) } to { opacity: 1; transform: none } }
        .ann-noscroll { scrollbar-width: none; -ms-overflow-style: none; }
        .ann-noscroll::-webkit-scrollbar { display: none; }
        @media (prefers-reduced-motion: reduce) { article, form, [role="status"] { animation: none !important; } }
      `}</style>
    </div>
  );
}