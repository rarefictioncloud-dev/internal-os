import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle, CalendarDays, CalendarOff, CheckCircle2, ChevronRight, Clock3, Plus, Search, X, XCircle,
} from "lucide-react";
import { addDoc, collection, doc, onSnapshot, query, serverTimestamp, updateDoc, where } from "firebase/firestore";
import { db } from "../firebase/config";
import { useAuth } from "../context/AuthContext";

/* ---------------------------------------------------------------------------
   LEAVES
   Everyone        → apply for their own leave, see their history, cancel pending
   CEO / COO / HR  → approve / reject others' leave + team overview per person
   (Enforced by firestore.rules → match /leaves — not only by this UI.)
--------------------------------------------------------------------------- */

const APPROVER_ROLES = ["CEO", "COO", "HR"];
const TYPES = [["CASUAL", "Casual"], ["SICK", "Sick"], ["EARNED", "Earned"], ["UNPAID", "Unpaid"], ["OTHER", "Other"]];
const typeLabel = (t) => TYPES.find(([k]) => k === t)?.[1] || t || "Leave";
const STATUS = {
  PENDING: ["Pending", "bg-amber-50 text-amber-700 ring-amber-200"],
  APPROVED: ["Approved", "bg-emerald-50 text-emerald-700 ring-emerald-200"],
  REJECTED: ["Rejected", "bg-red-50 text-red-700 ring-red-200"],
  CANCELLED: ["Cancelled", "bg-slate-100 text-slate-500 ring-slate-200"],
};
const field = "h-12 w-full rounded-[14px] border border-black/10 bg-[#fafaf9] px-4 text-base text-[#050505] outline-none transition placeholder:text-black/30 focus:border-red-500/60 focus:bg-white focus:ring-4 focus:ring-red-500/10 sm:h-11 sm:text-sm";
const noteField = "h-11 w-full rounded-[14px] border border-black/10 bg-[#fafaf9] px-4 text-base text-[#050505] outline-none transition placeholder:text-black/30 focus:border-red-500/60 focus:bg-white focus:ring-4 focus:ring-red-500/10 sm:text-sm";
const millis = (v) => (typeof v?.toMillis === "function" ? v.toMillis() : 0);
const initials = (n) => String(n || "?").split(" ").filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join("");
const toUTC = (key) => { const [y, m, d] = key.split("-").map(Number); return Date.UTC(y, m - 1, d); };
const daysBetween = (a, b) => (a && b && a <= b ? Math.round((toUTC(b) - toUTC(a)) / 86400000) + 1 : 0);
const fmt = (key) => (key ? new Date(toUTC(key)).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "—");
const todayKey = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const errorText = (e, fallback) => (e?.code === "permission-denied" ? "Firestore blocked this action for your role." : e?.message || fallback);

function summarize(list) {
  const year = String(new Date().getFullYear());
  const count = (s) => list.filter((l) => l.status === s).length;
  return {
    applied: list.filter((l) => l.status !== "CANCELLED").length,
    approved: count("APPROVED"), pending: count("PENDING"), rejected: count("REJECTED"), cancelled: count("CANCELLED"),
    daysTaken: list.filter((l) => l.status === "APPROVED" && String(l.startDate).startsWith(year)).reduce((n, l) => n + (Number(l.days) || 0), 0),
  };
}

const StatusPill = ({ status }) => {
  const [label, cls] = STATUS[status] || STATUS.PENDING;
  return <span className={`shrink-0 rounded-full px-3 py-1 text-[11px] font-semibold ring-1 ${cls}`}>{label}</span>;
};

const Stat = ({ label, value, tone = "bg-[#050505]", className = "" }) => (
  <div className={`min-w-0 rounded-[20px] border border-black/[0.08] bg-white p-5 shadow-[0_14px_36px_-26px_rgba(5,5,5,.3)] sm:p-6 ${className}`}>
    <p className="text-[28px] font-extrabold leading-none tabular-nums tracking-[-0.02em] text-[#050505] sm:text-[32px]">{value}</p>
    <p className="mt-2.5 text-xs font-medium text-black/50">{label}</p>
    <span className={`mt-4 block h-1 w-9 rounded-full ${tone}`} />
  </div>
);

const Modal = ({ onClose, children, wide }) => (
  <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-[3px] sm:items-center sm:p-6" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
    <div className={`flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-[28px] bg-white shadow-2xl sm:max-h-[90vh] sm:rounded-[28px] ${wide ? "sm:max-w-2xl" : "sm:max-w-lg"}`}>{children}</div>
  </div>
);

/* One leave request card — also used for the approval queue. */
function LeaveCard({ leave, showPerson, onPerson, canCancel, onCancel, canReview, onReview, busy }) {
  const [note, setNote] = useState("");
  return (
    <div className="min-w-0 rounded-[22px] border border-black/[0.08] bg-white p-5 shadow-[0_14px_36px_-26px_rgba(5,5,5,.3)] sm:p-6">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          {showPerson && (
            <button onClick={() => onPerson(leave.userId)} className="mb-4 flex items-center gap-3 text-left hover:opacity-80">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#050505] text-[11px] font-bold text-white">{initials(leave.userName)}</span>
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold text-[#050505] underline-offset-2 hover:underline">{leave.userName}</span>
                <span className="mt-0.5 block truncate text-[11px] text-black/45">{[leave.role, leave.department].filter(Boolean).join(" · ")}</span>
              </span>
            </button>
          )}
          <p className="flex flex-wrap items-center gap-x-2.5 gap-y-2 text-sm font-semibold text-[#050505]">
            <CalendarDays size={16} className="shrink-0 text-black/35" />
            <span>{fmt(leave.startDate)}{leave.endDate !== leave.startDate && ` → ${fmt(leave.endDate)}`}</span>
            <span className="rounded-lg bg-black/[0.05] px-2 py-1 text-[11px] font-medium text-black/60">{leave.days} day{leave.days > 1 ? "s" : ""} · {typeLabel(leave.type)}</span>
          </p>
        </div>
        <StatusPill status={leave.status} />
      </div>

      <p className="mt-4 whitespace-pre-wrap break-words text-sm leading-6 text-black/60">{leave.reason}</p>

      {leave.reviewedByName && (
        <p className="mt-4 rounded-xl bg-black/[0.03] px-3.5 py-2.5 text-xs leading-5 text-black/55">
          {leave.status === "APPROVED" ? "Approved" : "Rejected"} by {leave.reviewedByName}{leave.reviewNote ? ` — “${leave.reviewNote}”` : ""}
        </p>
      )}

      {canCancel && (
        <button disabled={busy} onClick={() => onCancel(leave)} className="mt-4 inline-flex h-10 items-center rounded-xl px-3 text-xs font-semibold text-black/50 transition hover:bg-red-50 hover:text-red-600 disabled:opacity-50">Cancel request</button>
      )}

      {canReview && (
        <div className="mt-5 border-t border-black/[0.06] pt-5">
          <input value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} placeholder="Note (required to reject)" className={noteField} />
          <div className="mt-3 grid grid-cols-2 gap-3">
            <button disabled={busy} onClick={() => onReview(leave, "REJECTED", note)}
              className="inline-flex h-11 items-center justify-center gap-1.5 rounded-[14px] border-2 border-red-200 text-sm font-semibold text-red-600 transition hover:bg-red-50 disabled:opacity-50">
              <XCircle size={16} /> Reject
            </button>
            <button disabled={busy} onClick={() => onReview(leave, "APPROVED", note)}
              className="inline-flex h-11 items-center justify-center gap-1.5 rounded-[14px] bg-emerald-600 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-50">
              <CheckCircle2 size={16} /> Approve
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function Leaves() {
  const { user, profile } = useAuth();
  const uid = user?.uid || "";
  const role = profile?.role || "";
  const isApprover = APPROVER_ROLES.includes(role);
  const canApply = !["CEO", "COO"].includes(role);

  const [leaves, setLeaves] = useState([]);
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState(isApprover ? "approvals" : "mine");
  const [applyOpen, setApplyOpen] = useState(false);
  const [form, setForm] = useState({ type: "CASUAL", startDate: "", endDate: "", reason: "" });
  const [personId, setPersonId] = useState(null);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => { setTab(isApprover ? "approvals" : "mine"); }, [isApprover]);

  // Approvers read every leave; everyone else only their own (the query must match the rule).
  useEffect(() => {
    if (!uid || !role) return undefined;
    setLoading(true);
    const q = isApprover ? collection(db, "leaves") : query(collection(db, "leaves"), where("userId", "==", uid));
    return onSnapshot(q, (snap) => {
      setLeaves(snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => millis(b.createdAt) - millis(a.createdAt) || String(b.startDate).localeCompare(a.startDate)));
      setLoading(false);
    }, (e) => { console.error("Leaves listener error:", e); setError(errorText(e, "Could not load leaves.")); setLoading(false); });
  }, [uid, role, isApprover]);

  useEffect(() => {
    if (!isApprover) return undefined;
    return onSnapshot(collection(db, "users"), (snap) => setUsers(snap.docs.map((d) => ({ id: d.id, ...d.data() }))), (e) => console.error("Users listener error:", e));
  }, [isApprover]);

  const mine = useMemo(() => leaves.filter((l) => l.userId === uid), [leaves, uid]);
  const myStats = summarize(mine);
  const pendingQueue = leaves.filter((l) => l.status === "PENDING" && l.userId !== uid);

  // One row per person: everyone in users (active) + anyone who has leave history.
  const people = useMemo(() => {
    if (!isApprover) return [];
    const map = new Map();
    users.filter((u) => u.isActive !== false).forEach((u) => map.set(u.id, { id: u.id, name: u.name || u.email || "Team member", role: u.role, department: u.department, list: [] }));
    leaves.forEach((l) => {
      if (!map.has(l.userId)) map.set(l.userId, { id: l.userId, name: l.userName, role: l.role, department: l.department, list: [] });
      map.get(l.userId).list.push(l);
    });
    const q = search.trim().toLowerCase();
    return [...map.values()]
      .map((p) => ({ ...p, stats: summarize(p.list) }))
      .filter((p) => !q || [p.name, p.role, p.department].some((v) => String(v || "").toLowerCase().includes(q)))
      .sort((a, b) => b.stats.pending - a.stats.pending || String(a.name).localeCompare(String(b.name)));
  }, [isApprover, users, leaves, search]);
  const person = personId ? people.find((p) => p.id === personId) || (() => {
    const list = leaves.filter((l) => l.userId === personId);
    return list[0] ? { id: personId, name: list[0].userName, role: list[0].role, department: list[0].department, list, stats: summarize(list) } : null;
  })() : null;

  /* ---------------- actions ---------------- */
  const formDays = daysBetween(form.startDate, form.endDate);

  async function apply(e) {
    e.preventDefault();
    if (!canApply) return setError("CEO and COO can only view and approve leave requests.");
    const clash = mine.find((l) => ["PENDING", "APPROVED"].includes(l.status) && l.startDate <= form.endDate && l.endDate >= form.startDate);
    const problem = !form.startDate || !form.endDate ? "Choose the start and end date."
      : form.endDate < form.startDate ? "End date can't be before the start date."
        : formDays > 60 ? "A single request can be at most 60 days."
          : form.reason.trim().length < 3 ? "Add a short reason."
            : clash ? `You already have a ${STATUS[clash.status][0].toLowerCase()} leave on ${fmt(clash.startDate)}.` : "";
    if (problem) return setError(problem);
    setBusy(true); setError("");
    try {
      await addDoc(collection(db, "leaves"), {
        userId: uid, userName: String(profile?.name || user?.email || "Team member").slice(0, 120), role,
        department: profile?.department || "", type: form.type, startDate: form.startDate, endDate: form.endDate,
        days: formDays, reason: form.reason.trim().slice(0, 1000), status: "PENDING",
        createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      });
      setApplyOpen(false);
      setForm({ type: "CASUAL", startDate: "", endDate: "", reason: "" });
      setTab("mine");
    } catch (err) {
      console.error("Leave apply error:", err);
      setError(errorText(err, "Could not submit your leave request."));
    } finally { setBusy(false); }
  }

  async function cancel(leave) {
    if (!window.confirm("Cancel this leave request?")) return;
    setBusy(true); setError("");
    try { await updateDoc(doc(db, "leaves", leave.id), { status: "CANCELLED", updatedAt: serverTimestamp() }); }
    catch (err) { setError(errorText(err, "Could not cancel the request.")); }
    finally { setBusy(false); }
  }

  async function review(leave, status, note) {
    if (status === "REJECTED" && !note.trim()) return setError("Add a note explaining why the leave is rejected.");
    setBusy(true); setError("");
    try {
      await updateDoc(doc(db, "leaves", leave.id), {
        status, reviewNote: note.trim().slice(0, 1000), reviewedBy: uid,
        reviewedByName: String(profile?.name || "Approver").slice(0, 120), reviewedAt: serverTimestamp(), updatedAt: serverTimestamp(),
      });
    } catch (err) {
      console.error("Leave review error:", err);
      setError(errorText(err, "Could not update the leave."));
    } finally { setBusy(false); }
  }

  const tabs = isApprover
    ? [["approvals", `Approvals${pendingQueue.length ? ` (${pendingQueue.length})` : ""}`], ["team", "Team overview"]]
    : [["mine", "My leaves"]];

  /* CEO / COO only review/team views; personal leave stats and apply action
     are intentionally hidden because these roles cannot create leave requests. */
  /* ---------------- render ---------------- */
  return (
    <div className="mx-auto w-full min-w-0 max-w-[1100px] space-y-8 px-4 pb-16 pt-6 sm:space-y-10 sm:px-6 sm:pb-20 sm:pt-8 lg:px-8">
      {/* HEADER */}
      <header className="relative overflow-hidden rounded-[26px] border border-black/[0.08] bg-white p-6 shadow-[0_24px_60px_-34px_rgba(5,5,5,.35)] sm:rounded-[30px] sm:p-9">
        <div className="pointer-events-none absolute -right-20 -top-24 h-72 w-72 rounded-full bg-red-500/[0.07] blur-[80px]" />
        <div className="pointer-events-none absolute inset-0 opacity-60" style={{
          backgroundImage: "radial-gradient(rgba(5,5,5,.08) 1px, transparent 1px)",
          backgroundSize: "20px 20px",
          maskImage: "linear-gradient(135deg, #000, transparent 55%)",
          WebkitMaskImage: "linear-gradient(135deg, #000, transparent 55%)",
        }} />
        <div className="relative flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between sm:gap-8">
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-red-600">{isApprover ? "People · approvals" : "My workspace"}</p>
            <h1 className="mt-2 text-[28px] font-extrabold leading-[1.1] tracking-[-0.025em] text-[#050505] sm:text-[36px]">Leaves</h1>
            <p className="mt-3 max-w-[520px] text-sm leading-6 text-black/55">
              {isApprover ? "Approve leave requests and see each person's leave history." : "Apply for leave and track your requests. HR, COO or CEO approves them."}
            </p>
          </div>
          {canApply && (
            <button onClick={() => { setError(""); setApplyOpen(true); }}
              className="inline-flex h-12 w-full shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-[16px] bg-[#050505] px-6 text-[13px] font-semibold text-white shadow-[0_14px_28px_-12px_rgba(5,5,5,.7)] transition hover:-translate-y-0.5 hover:bg-black focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-500 sm:w-auto">
              <Plus size={17} className="text-red-500" /> Apply for leave
            </button>
          )}
        </div>
      </header>

      {error && !applyOpen && (
        <div className="flex items-start justify-between gap-3 rounded-[18px] border border-red-100 bg-red-50 p-4 text-sm text-red-700">
          <span className="flex gap-2.5"><AlertCircle size={17} className="mt-0.5 shrink-0" />{error}</span>
          <button onClick={() => setError("")} aria-label="Dismiss error" className="shrink-0 rounded-lg p-1 hover:bg-red-100"><X size={16} /></button>
        </div>
      )}

      {!(role === "CEO" || role === "COO") && (
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-5">
          <Stat label="Applied" value={myStats.applied} />
          <Stat label="Approved" value={myStats.approved} tone="bg-emerald-500" />
          <Stat label="Pending" value={myStats.pending} tone="bg-amber-500" />
          <Stat label="Rejected" value={myStats.rejected} tone="bg-red-500" />
          <Stat label={`Days taken in ${new Date().getFullYear()}`} value={myStats.daysTaken} tone="bg-blue-500" className="col-span-2 sm:col-span-1" />
        </section>
      )}

      {tabs.length > 1 && (
        <div className="grid w-full grid-cols-2 gap-1 rounded-[16px] border border-black/[0.08] bg-[#f6f6f4] p-1 sm:inline-grid sm:w-auto">
          {tabs.map(([key, label]) => (
            <button key={key} onClick={() => setTab(key)}
              className={`h-11 rounded-[12px] px-5 text-sm font-semibold transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-500 ${tab === key ? "bg-white text-[#050505] shadow-[0_6px_14px_-6px_rgba(5,5,5,.35)]" : "text-black/50 hover:text-black"}`}>{label}</button>
          ))}
        </div>
      )}

      {loading ? (
        <p className="py-16 text-center text-sm text-black/40">Loading leaves…</p>
      ) : tab === "approvals" ? (
        pendingQueue.length ? (
          <div className="grid gap-4 sm:gap-5 lg:grid-cols-2">
            {pendingQueue.map((l) => (
              <LeaveCard key={l.id} leave={l} showPerson onPerson={setPersonId} canReview onReview={review} busy={busy} />
            ))}
          </div>
        ) : <Empty icon={CheckCircle2} text="No leave requests waiting for approval." />
      ) : tab === "team" ? (
        <section className="overflow-hidden rounded-[24px] border border-black/[0.08] bg-white shadow-[0_14px_36px_-26px_rgba(5,5,5,.3)] sm:rounded-[28px]">
          <div className="border-b border-black/[0.06] p-4 sm:p-6">
            <div className="relative">
              <Search size={16} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-black/35" />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search people, roles or departments…" className={`${field} pl-11`} />
            </div>
          </div>
          <div className="hidden grid-cols-[1fr_repeat(4,80px)_24px] gap-3 px-6 py-3 text-[11px] font-semibold uppercase tracking-wider text-black/35 sm:grid">
            <span>Person</span><span className="text-center">Applied</span><span className="text-center">Approved</span><span className="text-center">Pending</span><span className="text-center">Days</span><span />
          </div>
          <div className="divide-y divide-black/[0.06]">
            {people.map((p) => (
              <button key={p.id} onClick={() => setPersonId(p.id)}
                className="grid w-full grid-cols-1 items-center gap-2.5 px-5 py-4 text-left transition hover:bg-black/[0.02] sm:grid-cols-[1fr_repeat(4,80px)_24px] sm:gap-3 sm:px-6 sm:py-4">
                <span className="flex min-w-0 items-center gap-3.5">
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#050505] text-xs font-bold text-white">{initials(p.name)}</span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold text-[#050505]">{p.name}</span>
                    <span className="mt-0.5 block truncate text-xs text-black/45">{[p.role, p.department].filter(Boolean).join(" · ") || "—"}</span>
                  </span>
                </span>
                <span className="pl-[54px] text-xs text-black/50 sm:hidden">{p.stats.applied} applied · {p.stats.approved} approved{p.stats.pending ? ` · ${p.stats.pending} pending` : ""}</span>
                <span className="hidden text-center text-sm font-semibold text-[#050505] sm:block">{p.stats.applied}</span>
                <span className="hidden text-center text-sm font-semibold text-emerald-600 sm:block">{p.stats.approved}</span>
                <span className={`hidden text-center text-sm font-semibold sm:block ${p.stats.pending ? "text-amber-600" : "text-black/20"}`}>{p.stats.pending}</span>
                <span className="hidden text-center text-sm font-semibold text-[#050505] sm:block">{p.stats.daysTaken}</span>
                <ChevronRight size={16} className="hidden text-black/25 sm:block" />
              </button>
            ))}
            {!people.length && <p className="p-10 text-center text-sm text-black/40">No people found.</p>}
          </div>
        </section>
      ) : mine.length ? (
        <div className="grid gap-4 sm:gap-5 lg:grid-cols-2">
          {mine.map((l) => <LeaveCard key={l.id} leave={l} canCancel={l.status === "PENDING"} onCancel={cancel} busy={busy} />)}
        </div>
      ) : <Empty icon={CalendarOff} text="You haven't applied for any leave yet." />}

      {/* ---------------- apply modal ---------------- */}
      {applyOpen && (
        <Modal onClose={() => !busy && setApplyOpen(false)}>
          <form onSubmit={apply} className="flex min-h-0 flex-col">
            <div className="flex items-start justify-between gap-3 border-b border-black/[0.06] px-6 py-6 sm:px-8">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-red-600">Leave request</p>
                <h2 className="mt-1.5 text-xl font-extrabold tracking-[-0.015em] text-[#050505]">Apply for leave</h2>
                <p className="mt-1.5 text-sm text-black/50">HR, COO or CEO will approve it.</p>
              </div>
              <button type="button" onClick={() => setApplyOpen(false)} aria-label="Close" className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-black/40 transition hover:bg-black/[0.06] hover:text-black"><X size={20} /></button>
            </div>
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-6 sm:px-8">
              {error && <div className="rounded-xl border border-red-100 bg-red-50 p-3.5 text-sm text-red-700">{error}</div>}
              <label className="block">
                <span className="mb-2 block text-xs font-semibold text-black/60">Leave type *</span>
                <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })} className={field}>
                  {TYPES.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                </select>
              </label>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-2 block text-xs font-semibold text-black/60">From *</span>
                  <input required type="date" value={form.startDate}
                    onChange={(e) => setForm((f) => ({ ...f, startDate: e.target.value, endDate: f.endDate && f.endDate >= e.target.value ? f.endDate : e.target.value }))} className={field} />
                </label>
                <label className="block">
                  <span className="mb-2 block text-xs font-semibold text-black/60">To *</span>
                  <input required type="date" min={form.startDate || undefined} value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} className={field} />
                </label>
              </div>
              {formDays > 0 && (
                <p className="flex items-center gap-2 rounded-xl bg-black/[0.04] px-3.5 py-3 text-sm text-black/60">
                  <Clock3 size={15} /> {formDays} day{formDays > 1 ? "s" : ""}{form.startDate < todayKey() ? " · includes past dates" : ""}
                </p>
              )}
              <label className="block">
                <span className="mb-2 block text-xs font-semibold text-black/60">Reason *</span>
                <textarea required rows={4} maxLength={1000} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })}
                  placeholder="Why do you need this leave?" className="w-full resize-y rounded-[14px] border border-black/10 bg-[#fafaf9] p-4 text-base leading-6 text-[#050505] outline-none transition placeholder:text-black/30 focus:border-red-500/60 focus:bg-white focus:ring-4 focus:ring-red-500/10 sm:text-sm" />
              </label>
            </div>
            <div className="border-t border-black/[0.06] px-6 py-5 sm:px-8" style={{ paddingBottom: "max(1.25rem, env(safe-area-inset-bottom, 0px))" }}>
              <button disabled={busy} className="h-12 w-full rounded-[14px] bg-[#050505] text-sm font-semibold text-white shadow-[0_14px_28px_-12px_rgba(5,5,5,.7)] transition hover:bg-black disabled:opacity-50">
                {busy ? "Submitting…" : "Submit leave request"}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {/* ---------------- person overview (approvers) ---------------- */}
      {isApprover && person && (
        <Modal wide onClose={() => setPersonId(null)}>
          <div className="flex items-start justify-between gap-3 border-b border-black/[0.06] px-6 py-6 sm:px-8">
            <div className="flex min-w-0 items-center gap-4">
              <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-[#050505] text-sm font-bold text-white">{initials(person.name)}</span>
              <div className="min-w-0">
                <h2 className="truncate text-xl font-extrabold tracking-[-0.015em] text-[#050505]">{person.name}</h2>
                <p className="mt-0.5 truncate text-sm text-black/50">{[person.role, person.department].filter(Boolean).join(" · ") || "—"}</p>
              </div>
            </div>
            <button onClick={() => setPersonId(null)} aria-label="Close" className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-black/40 transition hover:bg-black/[0.06] hover:text-black"><X size={20} /></button>
          </div>
          <div className="min-h-0 flex-1 space-y-7 overflow-y-auto px-6 py-6 sm:px-8" style={{ paddingBottom: "max(1.5rem, env(safe-area-inset-bottom, 0px))" }}>
            {error && <div className="rounded-xl border border-red-100 bg-red-50 p-3.5 text-sm text-red-700">{error}</div>}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              {[["Applied", person.stats.applied, "text-[#050505]"], ["Approved", person.stats.approved, "text-emerald-600"], ["Pending", person.stats.pending, "text-amber-600"],
                ["Rejected", person.stats.rejected, "text-red-600"], [`Days in ${new Date().getFullYear()}`, person.stats.daysTaken, "text-blue-600"]].map(([label, value, cls], i) => (
                <div key={label} className={`rounded-[16px] border border-black/[0.06] bg-[#f6f6f4] p-4 ${i === 4 ? "col-span-2 sm:col-span-1" : ""}`}>
                  <p className={`text-2xl font-extrabold tabular-nums ${cls}`}>{value}</p>
                  <p className="mt-1 text-[11px] font-medium text-black/50">{label}</p>
                </div>
              ))}
            </div>
            <div>
              <p className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-black/40">Approved days by type</p>
              <div className="flex flex-wrap gap-2">
                {TYPES.map(([k, label]) => {
                  const n = person.list.filter((l) => l.status === "APPROVED" && l.type === k).reduce((s, l) => s + (Number(l.days) || 0), 0);
                  return <span key={k} className={`rounded-xl px-3 py-1.5 text-xs font-semibold ${n ? "bg-[#050505] text-white" : "bg-black/[0.05] text-black/35"}`}>{label} · {n}</span>;
                })}
              </div>
            </div>
            <div>
              <p className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-black/40">History</p>
              {person.list.length ? (
                <div className="space-y-3">
                  {person.list.map((l) => (
                    <LeaveCard key={l.id} leave={l} canReview={l.status === "PENDING" && l.userId !== uid} onReview={review} busy={busy} />
                  ))}
                </div>
              ) : <p className="rounded-xl bg-black/[0.04] p-5 text-sm text-black/45">No leave requests yet.</p>}
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Empty({ icon: Icon, text }) {
  return (
    <div className="grid place-items-center rounded-[24px] border border-dashed border-black/15 bg-white px-6 py-20 text-center sm:rounded-[28px] sm:py-24">
      <span className="grid h-14 w-14 place-items-center rounded-[18px] bg-black/[0.04] text-black/30">
        <Icon size={26} />
      </span>
      <p className="mt-4 text-sm text-black/50">{text}</p>
    </div>
  );
}