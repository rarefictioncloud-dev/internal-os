import {
  BarChart3, Bell, BookOpen, BriefcaseBusiness, CalendarDays, CalendarOff, CheckSquare, ClipboardCheck, Clock3, FileText, FolderKanban,
  Gamepad2, Home, ListChecks, LogOut, Megaphone, MessageSquare, NotebookPen, Receipt, TrendingUp, Users, X,
} from "lucide-react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { useEffect, useRef, useState } from "react";
import { collection, doc, limit, onSnapshot, orderBy, query, where } from "firebase/firestore";
import { auth, db } from "../../firebase/config";
import { useAuth } from "../../context/AuthContext";
import { useShift } from "../../hooks/useShift";
import { useScopedTasks } from "../../hooks/useScopedTasks";
import { signOut } from "firebase/auth";

const TOAST_DURATION = 3000;
const MESSAGE_LOOKBACK = 500;

const groups = (role, department) => {
  const normalizedRole = String(role || "").trim().toUpperCase();

  return [
    ["WORK", [["Home", "/", Home], ["Tasks", "/tasks", CheckSquare], ["Daily Tracker", "/tracker", ListChecks], ["Leaves", "/leaves", CalendarOff], ["Messages", "/messages", MessageSquare], ["Announcements", "/announcements", Megaphone], ["Notes", "/notes", NotebookPen], ["Stress Buster", "/games", Gamepad2]]],
    ["PRODUCTION", [
      ...(["CEO", "COO", "MANAGER", "HR", "LEAD"].includes(normalizedRole) ? [["Clients", "/clients", FolderKanban]] : []),
      ["Deliverables", "/deliverables", FileText],
      ["Calendar", "/calendar", CalendarDays],
    ]],
    ["LIBRARY", [
      ["Rare Fiction Documentation", "/library?section=RARE_FICTION", BookOpen],
      ["Client Documentation", "/library?section=CLIENT", BriefcaseBusiness],
    ]],
    ["BILLS", [
      ["Bills", "/bills", Receipt],
    ]],
  ];
};

const millis = (v) => {
  if (!v) return 0;
  if (typeof v?.toMillis === "function") return v.toMillis();
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? 0 : t;
};

// Unread = messages from other people after this user's Firestore read receipt.
// Falls back to lastSeenAt when the last-seen message is older than the query window.
function countUnread(messages, read, uid) {
  const fromOthers = (list) => list.filter((m) => m.senderId !== uid).length;
  if (!read?.lastSeenMessageId) return fromOthers(messages);
  const index = messages.findIndex((m) => m.id === read.lastSeenMessageId);
  if (index >= 0) return fromOthers(messages.slice(index + 1));
  const seenAt = millis(read.lastSeenAt);
  return seenAt ? fromOthers(messages.filter((m) => millis(m.createdAt) > seenAt)) : fromOthers(messages);
}

// A toast that always stays exactly TOAST_DURATION; every new toast restarts the timer.
function useTimedToast() {
  const [toast, setToast] = useState(null);
  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(() => setToast(null), TOAST_DURATION);
    return () => window.clearTimeout(timer);
  }, [toast]);
  return [toast, (t) => setToast({ ...t, key: `${Date.now()}-${Math.random()}` }), () => setToast(null)];
}

// One notification design for every role and page: white card, red accent rail, 3-second bar.
function Toast({ toast, icon: Icon, onOpen, onClose }) {
  return (
    <div role="status" aria-live="polite"
      className="pointer-events-auto relative w-[min(370px,calc(100vw-32px))] overflow-hidden rounded-[20px] border border-black/[0.07] bg-white text-[#050505] shadow-[0_28px_70px_-14px_rgba(5,5,5,.35),0_2px_8px_rgba(5,5,5,.06)]"
      style={{ animation: "rfmToastIn .35s cubic-bezier(.2,.9,.25,1.1)" }}>
      <span className="absolute inset-y-0 left-0 w-[5px] bg-gradient-to-b from-red-500 to-red-700" />
      <div className="flex items-start gap-3 py-3.5 pl-5 pr-3">
        <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-start gap-3 text-left focus-visible:outline-none">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-[14px] bg-[#050505] text-white shadow-[0_8px_18px_-6px_rgba(5,5,5,.6)]">
            <Icon size={18} strokeWidth={2} className="text-red-500" />
          </span>
          <span className="min-w-0 flex-1 pt-0.5">
            <span className="block text-[11px] font-semibold text-red-600">{toast.label}</span>
            <span className="mt-0.5 block truncate text-[13.5px] font-semibold text-[#050505]">{toast.title}</span>
            <span className="mt-0.5 block truncate text-xs text-black/55">{toast.text}</span>
          </span>
        </button>
        <button type="button" onClick={onClose} aria-label="Dismiss notification"
          className="grid h-7 w-7 shrink-0 place-items-center rounded-lg text-black/35 transition hover:bg-black/[0.06] hover:text-black focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-500">
          <X size={14} />
        </button>
      </div>
      <div className="h-[3px] origin-left bg-gradient-to-r from-red-600 to-red-400" style={{ animation: `rfmToastBar ${TOAST_DURATION}ms linear forwards` }} />
    </div>
  );
}

function Badge({ count, label }) {
  return count > 0 ? (
    <span aria-label={label} className="relative grid h-[21px] min-w-[21px] shrink-0 place-items-center">
      <span className="absolute inset-0 rounded-full bg-red-500/40" style={{ animation: "rfmPing 2.4s cubic-bezier(0,0,.2,1) infinite" }} />
      <span className="relative grid h-[21px] min-w-[21px] place-items-center rounded-full bg-gradient-to-b from-red-500 to-red-600 px-1.5 text-[10.5px] font-bold tabular-nums leading-none text-white shadow-[0_4px_10px_-2px_rgba(239,68,68,.6),inset_0_1px_0_rgba(255,255,255,.3)]">
        {count > 99 ? "99+" : count}
      </span>
    </span>
  ) : null;
}

// Section titles are stored in caps; show them in sentence case.
const sentenceCase = (s) => {
  const lower = String(s).toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
};

const shiftChip = (status) => {
  if (status === "working") return { text: "On shift", dot: "bg-emerald-500", live: true };
  if (status === "paused") return { text: "Shift paused", dot: "bg-amber-500", live: false };
  return { text: "Off shift", dot: "bg-black/25", live: false };
};

// Shared panel used by both the desktop sidebar and the mobile drawer (identical design).
function SidebarPanel({ sections, badges, onNavigate, onLogout, name, role, shiftStatus }) {
  const chip = shiftChip(shiftStatus);
  return (
    <div className="relative z-10 flex h-full min-h-0 flex-col">
      {/* BRAND — clean white card */}
      <div className="px-4 pt-4">
        <div className="relative flex h-[76px] items-center gap-3 overflow-hidden rounded-[22px] border border-black/[0.08] bg-white px-3.5 shadow-[0_14px_32px_-18px_rgba(5,5,5,.35),0_1px_0_rgba(255,255,255,1)_inset]">
          <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(135deg,rgba(5,5,5,.025),transparent_55%)]" />
          <div className="relative grid h-12 w-12 shrink-0 place-items-center overflow-hidden rounded-[15px] border border-black/10 bg-white shadow-[0_8px_20px_-8px_rgba(5,5,5,.35)]">
            <img src={`${import.meta.env.BASE_URL}models/logo.jpeg`} alt="Rare Fiction" className="h-full w-full object-cover" />
          </div>
          <div className="relative min-w-0 leading-none">
            <span className="block whitespace-nowrap text-[17px] font-extrabold tracking-[-0.02em] text-[#050505]">RFM</span>
            <span className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-black/[0.08] bg-[#f6f6f4] px-2.5 py-[3px] text-[10.5px] font-semibold text-black/60">
              <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
              WorkSpace OS
            </span>
          </div>
        </div>
      </div>

      {/* NAVIGATION */}
      <nav className="relative z-10 min-h-0 flex-1 overflow-y-auto px-3.5 pb-4 pt-6 [scrollbar-color:rgba(5,5,5,.15)_transparent] [scrollbar-width:thin]">
        {sections.map(([title, items]) => items.length ? (
          <div key={title} className="mb-6 last:mb-0">
            <div className="mb-2 flex items-center gap-2 px-3">
              <span className="h-1 w-3 rounded-full bg-red-500" />
              <p className="text-[11px] font-semibold tracking-[0.02em] text-black/40">{sentenceCase(title)}</p>
              <span className="h-px flex-1 bg-gradient-to-r from-black/10 to-transparent" />
            </div>
            <div className="space-y-[3px]">
              {items.map(([label, path, Icon]) => (
                <NavLink key={path} to={path} end={path === "/"} onClick={onNavigate}
                  className={({ isActive }) =>
                    `group relative flex h-[44px] items-center gap-3 overflow-hidden rounded-[14px] px-2.5 text-[13px] tracking-[-0.005em] transition-all duration-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-500 ${
                      isActive
                        ? "bg-gradient-to-r from-red-50 via-red-50/60 to-white font-semibold text-[#050505] shadow-[inset_0_0_0_1px_rgba(239,68,68,.28),0_10px_24px_-14px_rgba(239,68,68,.6)]"
                        : "font-medium text-black/55 hover:translate-x-[3px] hover:bg-black/[0.035] hover:text-[#050505]"
                    }`}>
                  {({ isActive }) => {
                    const [count = 0, aria] = badges[label] || [];
                    return (
                      <>
                        <span className={`absolute left-0 top-1/2 w-[3px] -translate-y-1/2 rounded-r-full bg-red-500 transition-all duration-300 ${isActive ? "h-6 opacity-100" : "h-2 opacity-0"}`} />
                        <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-[11px] transition-all duration-300 ${
                          isActive
                            ? "bg-[#050505] text-red-500 shadow-[0_8px_16px_-6px_rgba(5,5,5,.6)]"
                            : "bg-black/[0.04] text-black/55 group-hover:bg-red-50 group-hover:text-red-600"
                        }`}>
                          <Icon size={16} strokeWidth={isActive ? 2.1 : 1.8} />
                        </span>
                        <span className="min-w-0 flex-1 truncate">{label}</span>
                        <Badge count={count} label={aria} />
                      </>
                    );
                  }}
                </NavLink>
              ))}
            </div>
          </div>
        ) : null)}
      </nav>

      {/* SHIFT + USER + SIGN OUT */}
      <div className="relative z-10 space-y-2.5 border-t border-black/[0.07] bg-gradient-to-t from-black/[0.025] to-transparent p-3.5">
        <div className="flex items-center gap-2 px-1.5 text-[11px] font-medium text-black/50">
          <span className="relative grid h-2 w-2 place-items-center">
            {chip.live ? <span className="absolute inset-0 rounded-full bg-emerald-500/60" style={{ animation: "rfmPing 2s cubic-bezier(0,0,.2,1) infinite" }} /> : null}
            <span className={`relative h-2 w-2 rounded-full ${chip.dot}`} />
          </span>
          {chip.text}
        </div>
        <div className="flex items-center gap-3 rounded-[18px] border border-black/[0.08] bg-white py-2 pl-3.5 pr-1.5 shadow-[0_10px_24px_-14px_rgba(5,5,5,.3)]">
          <span className="min-w-0 flex-1 leading-tight">
            <span className="block truncate text-[13px] font-semibold text-[#050505]">{name || "Team member"}</span>
            <span className="mt-0.5 block truncate text-[11px] font-medium text-black/45">{sentenceCase(role || "Employee")}</span>
          </span>
          <button type="button" onClick={onLogout} aria-label="Sign out" title="Sign out"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-[12px] text-black/40 transition-all duration-200 hover:bg-red-50 hover:text-red-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-500">
            <LogOut size={16} strokeWidth={1.9} />
          </button>
        </div>
      </div>
    </div>
  );
}

// Light atmosphere shared by both panels: faint red washes, a faded dot grid and a hairline edge.
function PanelBackdrop() {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      <div className="absolute -left-24 -top-24 h-72 w-72 rounded-full bg-red-500/[0.04] blur-[80px]" />
      <div className="absolute -bottom-32 -right-28 h-72 w-72 rounded-full bg-red-500/[0.03] blur-[80px]" />
      <div className="absolute inset-0 opacity-70" style={{
        backgroundImage: "radial-gradient(rgba(5,5,5,.09) 1px, transparent 1px)",
        backgroundSize: "20px 20px",
        maskImage: "linear-gradient(180deg, #000, transparent 55%)",
        WebkitMaskImage: "linear-gradient(180deg, #000, transparent 55%)",
      }} />
      <div className="absolute right-0 top-0 h-full w-px bg-gradient-to-b from-transparent via-red-500/35 to-transparent" />
    </div>
  );
}

export default function Sidebar({ mobileMenuOpen = false, setMobileMenuOpen = () => {} }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { profile, user } = useAuth();
  const role = profile?.role;
  const uid = user?.uid || auth.currentUser?.uid || "";

  const [messageUnread, setMessageUnread] = useState(0);
  const [taskUnread, setTaskUnread] = useState(0);
  const [billUnread, setBillUnread] = useState(0);
  const [messageToast, showMessageToast, closeMessageToast] = useTimedToast();
  const [taskToast, showTaskToast, closeTaskToast] = useTimedToast();
  const [announcementToast, showAnnouncementToast, closeAnnouncementToast] = useTimedToast();
  const [announcements, setAnnouncements] = useState([]);
  const [announcementsSeenAt, setAnnouncementsSeenAt] = useState(null); // ms; null until loaded
  const taskStateRef = useRef(new Map());

  // Shift controller: auto-start at sign-in, auto-end at 5:30 PM.
  // Lives here because the sidebar is mounted on every authenticated page.
  const shift = useShift(uid, profile?.name || user?.displayName, { control: true, tick: false });

  /* ---------------- ROLE BASED NAVIGATION ---------------- */
  const can = (roles) => roles.includes(role);
  const isProductionHead = role === "MANAGER" && profile?.department === "Production";
  // Sales page: Sales team and CEO only.
  const canViewSales = role === "CEO" || profile?.department === "Sales";
  const sections = [
    ...groups(role, profile?.department),
    ["SALES", canViewSales ? [["Sales", "/sales", TrendingUp]] : []],
    ["MANAGEMENT", [
      ...(can(["CEO", "COO", "HR"]) ? [["Approvals", "/approvals", ClipboardCheck]] : []),
      ...(can(["CEO", "COO", "HR"]) ? [["Team", "/team", Users]] : []),
      ...(can(["CEO", "COO", "HR"]) ? [["Attendance", "/attendance", Clock3]] : []),
    ]],
    ["INSIGHTS", can(["CEO", "COO", "HR"]) ? [["Performance", "/performance", BarChart3]] : []],
  ];

  /* ---------------- MESSAGE NOTIFICATIONS ----------------
     Same for every role: general chat + every direct conversation the user belongs to.
     The Firestore read receipt is the only thing that lowers the count. */
  useEffect(() => {
    if (!uid) { setMessageUnread(0); return undefined; }

    const mountedAt = Date.now();
    const convs = new Map(); // id -> { messages, read, readReady, msgReady, unsubs }
    const logError = (label) => (e) => console.error(`${label} listener error:`, e);

    const recount = () => {
      let total = 0;
      convs.forEach((c) => { if (c.readReady && c.msgReady) total += countUnread(c.messages, c.read, uid); });
      setMessageUnread(total);
    };

    const watch = (id) => {
      if (convs.has(id)) return;
      const c = { messages: [], read: null, readReady: false, msgReady: false, unsubs: [] };
      convs.set(id, c);

      c.unsubs.push(onSnapshot(doc(db, "conversations", id, "reads", uid), (snap) => {
        c.read = snap.exists() ? snap.data() : null;
        c.readReady = true;
        recount();
      }, logError(`Read receipt (${id})`)));

      const messagesQuery = query(collection(db, "conversations", id, "messages"), orderBy("createdAt", "desc"), limit(MESSAGE_LOOKBACK));
      c.unsubs.push(onSnapshot(messagesQuery, (snap) => {
        const initial = !c.msgReady;
        const read = (d) => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) });
        c.messages = snap.docs.map(read).sort((a, b) => millis(a.createdAt) - millis(b.createdAt));
        c.msgReady = true;

        // Toast every new incoming message. On a conversation's first load (e.g. a brand-new
        // direct chat) only messages sent after this session started count as new.
        const incoming = snap.docChanges()
          .filter((ch) => ch.type === "added")
          .map((ch) => read(ch.doc))
          .filter((m) => m.senderId !== uid && (!initial || millis(m.createdAt) > mountedAt))
          .sort((a, b) => millis(a.createdAt) - millis(b.createdAt));

        if (incoming.length) {
          const latest = incoming[incoming.length - 1];
          showMessageToast({
            label: id === "general" ? "General chat" : "New message",
            title: String(latest.senderName || "Team member"),
            text: String(latest.text || "").trim() || "New message",
          });
        }
        recount();
      }, logError(`Messages (${id})`)));
    };

    const unwatch = (id) => {
      convs.get(id)?.unsubs.forEach((u) => u());
      convs.delete(id);
    };

    watch("general");

    // type == "DIRECT" must be in the query so Firestore can prove it matches the read rule.
    const directQuery = query(collection(db, "conversations"), where("type", "==", "DIRECT"), where("memberIds", "array-contains", uid));
    const unsubscribeDirect = onSnapshot(directQuery, (snap) => {
      const ids = new Set(snap.docs.map((d) => d.id));
      ids.forEach(watch);
      [...convs.keys()].forEach((id) => { if (id !== "general" && !ids.has(id)) unwatch(id); });
      recount();
    }, logError("Direct conversations"));

    return () => {
      unsubscribeDirect();
      [...convs.keys()].forEach(unwatch);
    };
  }, [uid]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------------- ANNOUNCEMENT NOTIFICATIONS ----------------
     Every active user gets the same toast as a new message when someone else posts an announcement.
     The first snapshot only loads what already exists, so only announcements posted afterwards pop up. */
  useEffect(() => {
    if (!uid) return undefined;
    let initialized = false;
    const announcementsQuery = query(collection(db, "announcements"), orderBy("createdAt", "desc"), limit(50));

    const unsubscribe = onSnapshot(announcementsQuery, (snap) => {
      setAnnouncements(snap.docs.map((d) => {
        const a = d.data({ serverTimestamps: "estimate" });
        return { id: d.id, createdBy: a.createdBy, createdAt: a.createdAt };
      }));
      if (initialized) {
        const fresh = snap.docChanges()
          .filter((ch) => ch.type === "added")
          .map((ch) => ({ id: ch.doc.id, ...ch.doc.data({ serverTimestamps: "estimate" }) }))
          .filter((a) => a.createdBy !== uid)
          .sort((a, b) => millis(a.createdAt) - millis(b.createdAt));

        if (fresh.length) {
          const latest = fresh[fresh.length - 1];
          const prefix = latest.priority === "URGENT" ? "Urgent announcement" : latest.priority === "IMPORTANT" ? "Important announcement" : "New announcement";
          showAnnouncementToast({
            label: prefix,
            title: String(latest.title || "New announcement"),
            text: `${latest.createdByName ? `${latest.createdByName}: ` : ""}${String(latest.message || "").trim() || "Open Announcements to read it"}`,
          });
        }
      }
      initialized = true;
    }, (error) => { if (error?.code !== "permission-denied") console.error("Announcement listener error:", error); });

    return unsubscribe;
  }, [uid]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------------- ANNOUNCEMENT UNREAD BADGE ----------------
     Unread = announcements from other people posted after the last time this user
     opened the Announcements page (remembered in this browser). A first visit on a
     browser starts from "now", so old announcements don't show up as unread. */
  const seenKey = `rfm:announcementsSeen:${uid}`;
  useEffect(() => {
    if (!uid) { setAnnouncementsSeenAt(null); return; }
    let seen = Date.now();
    try {
      const saved = Number(window.localStorage.getItem(seenKey));
      if (saved > 0) seen = saved;
      else window.localStorage.setItem(seenKey, String(seen));
    } catch { /* storage unavailable: unread resets on reload */ }
    setAnnouncementsSeenAt(seen);
  }, [uid]); // eslint-disable-line react-hooks/exhaustive-deps

  // While the Announcements page is open, everything on it counts as read.
  useEffect(() => {
    if (!uid || pathname !== "/announcements") return;
    const newest = announcements.reduce((max, a) => Math.max(max, millis(a.createdAt)), 0);
    const seen = Math.max(Date.now(), newest);
    setAnnouncementsSeenAt(seen);
    try { window.localStorage.setItem(seenKey, String(seen)); } catch { /* ignore */ }
  }, [uid, pathname, announcements]); // eslint-disable-line react-hooks/exhaustive-deps

  const announcementUnread = announcementsSeenAt == null ? 0
    : announcements.filter((a) => a.createdBy !== uid && millis(a.createdAt) > announcementsSeenAt).length;

  /* ---------------- BILL UPLOAD BADGE ----------------
     Only the badge count is added here.
     CEO sees all uploaded bills; bill uploaders see only their own uploads.
  */
  useEffect(() => {
    if (!uid) {
      setBillUnread(0);
      return undefined;
    }

    const normalizedRole = String(role || "").trim().toUpperCase();
    const canSeeAllBills = normalizedRole === "CEO";
    const canSeeOwnBills = ["EMPLOYEE", "MANAGER", "HR", "LEAD"].includes(normalizedRole);

    if (!canSeeAllBills && !canSeeOwnBills) {
      setBillUnread(0);
      return undefined;
    }

    const billsQuery = canSeeAllBills
      ? query(
          collection(db, "bills"),
          where("status", "==", "PENDING")
        )
      : query(
          collection(db, "bills"),
          where("uploadedBy", "==", uid),
          where("status", "==", "PENDING")
        );

    return onSnapshot(
      billsQuery,
      (snap) => setBillUnread(snap.size),
      (error) => {
        if (error?.code !== "permission-denied") {
          console.error("Bills badge listener error:", error);
        }
        setBillUnread(0);
      }
    );
  }, [uid, role]);

  /* ---------------- TASK NOTIFICATIONS (logic unchanged) ---------------- */
  useEffect(() => {
    if (!uid) { taskStateRef.current.clear(); setTaskUnread(0); return undefined; }
    let initialized = false;
    const tasksQuery = query(collection(db, "tasks"), where("assignedTo", "==", uid), where("archived", "==", false));

    const unsubscribe = onSnapshot(tasksQuery, (snapshot) => {
      const current = new Map(snapshot.docs.map((d) => [d.id, { id: d.id, ...d.data() }]));
      if (initialized) {
        const newTodo = [...current.values()].filter((t) => !taskStateRef.current.has(t.id) && t.status === "TODO");
        if (newTodo.length) {
          const latest = newTodo.sort((a, b) => millis(a.createdAt) - millis(b.createdAt))[newTodo.length - 1];
          showTaskToast({
            label: "New task assigned",
            title: String(latest.title || "New task assigned"),
            text: String(latest.createdByName ? `Assigned by ${latest.createdByName}` : "New task assigned to you"),
          });
        }
      }
      taskStateRef.current = current;
      setTaskUnread([...current.values()].filter((t) => t.status === "TODO").length);
      initialized = true;
    }, (error) => { if (error?.code !== "permission-denied") console.error("Task notification listener error:", error); });

    return () => { unsubscribe(); taskStateRef.current.clear(); };
  }, [uid]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sign out only; today's shift is left as it is.
  const logout = () => signOut(auth).catch((e) => console.error("Sign out error:", e));

  /* ---------------- REVIEW NOTIFICATIONS (reviewers only) ----------------
     Department managers (own department) and CEO / COO / HR (all) see how many
     submissions wait for them, and get a toast with the "where submitted" note. */
  const isReviewer = ["CEO", "COO", "HR"].includes(role) || (role === "MANAGER" && !!profile?.department);
  const { tasks: scopedTasks, loading: reviewLoading } = useScopedTasks(isReviewer ? uid : "", profile);
  const reviewable = scopedTasks.filter((t) => t.status === "AWAITING_APPROVAL" && t.assignedTo !== uid);
  const reviewSeenRef = useRef(null);
  useEffect(() => {
    if (!isReviewer || reviewLoading) return;
    const ids = new Set(reviewable.map((t) => t.id));
    if (reviewSeenRef.current) {
      const fresh = reviewable.filter((t) => !reviewSeenRef.current.has(t.id));
      if (fresh.length) {
        const t = fresh[fresh.length - 1];
        showTaskToast({
          label: "Submitted for your review",
          title: String(t.title || "Task"),
          text: `${t.submittedByName || t.assignedToName || "Team member"}: ${t.submissionNote || "Submitted for review"}`,
        });
      }
    }
    reviewSeenRef.current = ids;
  }, [isReviewer, reviewLoading, reviewable.map((t) => t.id).join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------------- LEAVE REQUESTS (CEO / COO / HR only) ---------------- */
  const isLeaveApprover = ["CEO", "COO", "HR"].includes(role);
  const [pendingLeaves, setPendingLeaves] = useState(0);
  useEffect(() => {
    if (!uid || !isLeaveApprover) { setPendingLeaves(0); return undefined; }
    return onSnapshot(query(collection(db, "leaves"), where("status", "==", "PENDING")),
      (snap) => setPendingLeaves(snap.docs.filter((d) => d.data().userId !== uid).length),
      (error) => { if (error?.code !== "permission-denied") console.error("Leave listener error:", error); });
  }, [uid, isLeaveApprover]);

  const taskBadge = taskUnread + reviewable.length;
  const badges = {
    Messages: [messageUnread, `${messageUnread} unread messages`],
    Announcements: [announcementUnread, `${announcementUnread} new announcements`],
    Leaves: [pendingLeaves, `${pendingLeaves} leave requests waiting for approval`],
    Tasks: [taskBadge, `${taskUnread} tasks to do, ${reviewable.length} waiting for your review`],
    Bills: [billUnread, `${billUnread} bills uploaded`],
  };

  const displayName = profile?.name || user?.displayName || "";

  return (
    <>
      <style>{`
        @keyframes rfmToastIn { from { opacity: 0; transform: translateY(-12px) scale(.96) } to { opacity: 1; transform: none } }
        @keyframes rfmToastBar { from { transform: scaleX(1) } to { transform: scaleX(0) } }
        @keyframes rfmDrawerIn { from { transform: translateX(-100%) } to { transform: none } }
        @keyframes rfmPing { 75%, 100% { transform: scale(1.9); opacity: 0 } }
        @media (prefers-reduced-motion: reduce) {
          [role="status"], aside, aside * { animation: none !important; }
        }
      `}</style>

      {/* ================= DESKTOP SIDEBAR ================= */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-[276px] flex-col overflow-hidden border-r border-black/[0.08] bg-white text-[#050505] shadow-[20px_0_60px_-34px_rgba(5,5,5,0.28)] md:flex">
        <PanelBackdrop />
        <SidebarPanel
          sections={sections}
          badges={badges}
          onNavigate={undefined}
          onLogout={logout}
          name={displayName}
          role={role}
          shiftStatus={shift.status}
        />
      </aside>

      {/* ================= MOBILE SIDEBAR — SAME DESIGN AS DESKTOP ================= */}
      {mobileMenuOpen ? (
        <>
          <button
            type="button"
            aria-label="Close navigation"
            onClick={() => setMobileMenuOpen(false)}
            className="fixed inset-0 z-40 bg-black/50 backdrop-blur-[3px] md:hidden"
          />

          <aside
            className="fixed inset-y-0 left-0 z-[60] flex w-[276px] flex-col overflow-hidden border-r border-black/[0.08] bg-white text-[#050505] shadow-[24px_0_70px_rgba(5,5,5,0.25)] md:hidden"
            style={{ animation: "rfmDrawerIn .28s cubic-bezier(.2,.8,.2,1)" }}
          >
            <PanelBackdrop />
            <SidebarPanel
              sections={sections}
              badges={badges}
              onNavigate={() => setMobileMenuOpen(false)}
              onLogout={() => {
                setMobileMenuOpen(false);
                logout();
              }}
              name={displayName}
              role={role}
              shiftStatus={shift.status}
            />
          </aside>
        </>
      ) : null}

      {/* ================= TOASTS (all pages, all roles, desktop + mobile) ================= */}
      <div className="pointer-events-none fixed right-4 top-4 z-[100] flex flex-col gap-2">
        {messageToast && (
          <Toast key={messageToast.key} toast={messageToast} icon={MessageSquare} onClose={closeMessageToast}
            onOpen={() => { closeMessageToast(); navigate("/messages"); }} />
        )}
        {announcementToast && (
          <Toast key={announcementToast.key} toast={announcementToast} icon={Megaphone} onClose={closeAnnouncementToast}
            onOpen={() => { closeAnnouncementToast(); navigate("/announcements"); }} />
        )}
        {taskToast && (
          <Toast key={taskToast.key} toast={taskToast} icon={Bell} onClose={closeTaskToast}
            onOpen={() => { closeTaskToast(); navigate("/tasks"); }} />
        )}
      </div>
    </>
  );
}