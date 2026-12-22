import { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  Clock,
  FolderKanban,
  ListChecks,
  Megaphone,
  Plus,
  Send,
  X,
} from "lucide-react";
import {
  Timestamp,
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
} from "firebase/firestore";
import { getAuth, signOut } from "firebase/auth";
import { useNavigate } from "react-router-dom";
import { db } from "../firebase/config";
import { useAuth } from "../context/AuthContext";
import { useShift } from "../hooks/useShift";

const formatTime = (value) => {
  const total = Math.max(0, Math.floor(value / 1000));
  return [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
};

// Visual reference only — used to draw the day-progress ring/bar in the hero.
// Company timing is 8:30 AM – 5:30 PM (9 hours). Employees log in from 8:30 AM
// and can log off whenever they want; the exact logout time is recorded.
// Does not affect shift timing or attendance records.
const STANDARD_DAY_MS = 9 * 60 * 60 * 1000;

// How many previous days are checked for a shift that was never closed
// (for example the browser was shut before midnight).
const STALE_SHIFT_LOOKBACK_DAYS = 3;

// Roles that get the manager layout. Everyone else gets the employee layout.
const MANAGER_ROLES = ["CEO", "COO", "MANAGER", "ADMIN", "CO-FOUNDER", "TEAM LEAD"];

// Route of the page rendered by Announcements.jsx. Change if your route differs.
const ANNOUNCEMENTS_PATH = "/announcements";

const DONE_STATUSES = ["APPROVED", "DONE", "COMPLETED"];

const normStatus = (s) => String(s || "").toUpperCase().trim().replace(/[\s-]+/g, "_");

const dateKeyOf = (date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

// Firestore Timestamp / Date / string / number -> milliseconds (0 if missing).
const toMs = (value) => {
  if (!value) return 0;
  if (typeof value === "number") return value;
  if (typeof value?.toMillis === "function") return value.toMillis();
  const parsed = new Date(value).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
};

/**
 * Ends an attendance record at a given moment (endMs).
 * - active / paused are switched off
 * - logoutAt is the given moment
 * - a pause that was still running is counted up to that same moment
 * After the shift's midnight cutoff this is exactly the write the
 * Firestore rules still allow (active false, paused false).
 */
const closeAttendance = (ref, data, endMs) => {
  const pausedAt = toMs(data?.pausedAt);
  const extraPause =
    data?.paused === true && pausedAt ? Math.max(0, endMs - pausedAt) : 0;

  return updateDoc(ref, {
    active: false,
    paused: false,
    pausedAt: null,
    logoutAt: Timestamp.fromMillis(endMs),
    totalPausedMs: Number(data?.totalPausedMs || 0) + extraPause,
    updatedAt: serverTimestamp(),
  });
};

// Presentation helper: turn a task's dueDate (string or Firestore Timestamp) into a Date.
const getDueDate = (task) => {
  const v = task?.dueDate;
  if (!v) return null;
  if (typeof v?.toDate === "function") return v.toDate();
  if (typeof v === "string") {
    const d = v.length <= 10 ? new Date(`${v}T00:00:00`) : new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
};

const hasTimeOfDay = (task) => {
  const v = task?.dueDate;
  if (typeof v?.toDate === "function") return true;
  return typeof v === "string" && v.length > 10;
};

const formatDue = (task) => {
  const d = getDueDate(task);
  if (!d) return "No date";
  const now = new Date();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const key = dateKeyOf(d);
  const time = hasTimeOfDay(task)
    ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : "";
  if (key === dateKeyOf(now)) return time ? `Today, ${time}` : "Today";
  if (key === dateKeyOf(tomorrow)) return time ? `Tomorrow, ${time}` : "Tomorrow";
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
};

const statusLabel = (s) => {
  const n = normStatus(s);
  if (!n) return "Open";
  return n
    .toLowerCase()
    .split("_")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
};

const statusTone = (s) => {
  const n = normStatus(s);
  if (n === "IN_PROGRESS") return "bg-blue-50 text-blue-600";
  if (n === "AWAITING_APPROVAL") return "bg-amber-50 text-amber-600";
  if (DONE_STATUSES.includes(n) || n === "POSTED") return "bg-emerald-50 text-emerald-600";
  return "bg-emerald-50 text-emerald-600";
};

const priorityTone = (p) => {
  const n = String(p || "").toUpperCase();
  if (n === "HIGH" || n === "URGENT") return "bg-red-50 text-red-600";
  if (n === "MEDIUM") return "bg-orange-50 text-orange-600";
  if (n === "LOW") return "bg-slate-100 text-slate-500";
  return "";
};

const greeting = () => {
  const h = new Date().getHours();
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
};

// Shared card: small type, roomy spacing, red accent bar.
function DashCard({ title, action, onAction, children, className = "" }) {
  return (
    <section
      className={`rounded-2xl border border-slate-200/70 bg-white p-5 shadow-[0_10px_34px_rgba(15,23,42,.05)] sm:p-7 ${className}`}
    >
      <header className="mb-5 flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2.5 text-[13px] font-semibold tracking-tight text-slate-950 sm:text-sm">
          <span className="h-3.5 w-[3px] rounded-full bg-red-600" />
          {title}
        </h2>
        {action && (
          <button
            type="button"
            onClick={onAction}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-700 transition hover:text-red-600"
          >
            {action}
            <ArrowRight size={12} />
          </button>
        )}
      </header>
      {children}
    </section>
  );
}

// Shared stat tile: small type, roomy padding, red / black accents.
function StatTile({ icon: Icon, label, value, note, noteTone = "text-slate-400", accent, onClick, className = "" }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`group flex min-w-0 items-center gap-3 rounded-2xl border border-slate-200/70 bg-white p-4 text-left shadow-[0_10px_34px_rgba(15,23,42,.05)] transition-all duration-300 hover:-translate-y-0.5 hover:border-red-200 hover:shadow-[0_16px_38px_rgba(220,38,38,.12)] sm:gap-4 sm:p-6 ${className}`}
    >
      <span
        className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl sm:h-12 sm:w-12 ${
          accent
            ? "bg-red-50 text-red-600 ring-1 ring-inset ring-red-100"
            : "bg-slate-950 text-white"
        }`}
      >
        <Icon size={18} strokeWidth={1.9} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[11px] font-medium text-slate-500 sm:text-xs">{label}</span>
        <span className="mt-1 block font-mono text-xl font-bold tabular-nums leading-none text-slate-950 sm:text-2xl">
          {value}
        </span>
        <span className={`mt-1.5 block truncate text-[10px] font-medium sm:text-[11px] ${noteTone}`}>{note}</span>
      </span>
      <ArrowRight
        size={14}
        className="hidden shrink-0 text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-red-500 sm:block"
      />
    </button>
  );
}

function ActionRow({ icon: Icon, title, note, onClick, primary }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`group flex w-full items-center gap-3.5 rounded-xl border px-4 py-3.5 text-left transition active:scale-[.99] ${
        primary
          ? "border-red-100 bg-red-50/60 hover:border-red-300"
          : "border-slate-200 bg-white hover:border-red-200"
      }`}
    >
      <span
        className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${
          primary ? "bg-red-600 text-white shadow-[0_8px_18px_rgba(220,38,38,.28)]" : "bg-slate-950 text-white"
        }`}
      >
        <Icon size={17} strokeWidth={1.9} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-semibold text-slate-950 sm:text-[13px]">{title}</span>
        <span className="mt-0.5 block truncate text-[11px] text-slate-500">{note}</span>
      </span>
      <ArrowRight size={14} className="shrink-0 text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-red-500" />
    </button>
  );
}

function Ring({ pct, size = 112, stroke = 8, track = "#e2e8f0", color = "#dc2626", children }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track} strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c - (c * Math.min(100, Math.max(0, pct))) / 100}
          className="transition-[stroke-dashoffset] duration-700 ease-out"
        />
      </svg>
      <div className="absolute inset-0 grid place-items-center text-center">{children}</div>
    </div>
  );
}

function Pill({ className = "", children }) {
  return (
    <span className={`inline-flex shrink-0 items-center rounded-md px-2 py-0.5 text-[10px] font-semibold sm:text-[11px] ${className}`}>
      {children}
    </span>
  );
}

function EmptyNote({ children }) {
  return <p className="py-6 text-center text-[11px] text-slate-400">{children}</p>;
}

export default function Dashboard() {
  const navigate = useNavigate();
  const { user, profile } = useAuth();
  const uid = user?.uid;

  const isManager = MANAGER_ROLES.includes(String(profile?.role || "").toUpperCase().trim());

  // Shift starts automatically as soon as the authenticated user reaches the dashboard.
  // The hook remains the single source of truth for today's attendance and timer.
  const sessionKey = `${uid}_${dateKeyOf(new Date())}`;
  const [pressedKey, setPressedKey] = useState("");
  // Only a press of the Login button counts; it is remembered for today on this browser.
  let saved = false;
  try {
    saved = window.localStorage.getItem(`rfm-login-${sessionKey}`) === "yes";
  } catch (storageError) {
    console.error("Unable to load login state:", storageError);
  }
  // Read-only check, so a finished shift shows as completed without pressing Login.
  const [completedKey, setCompletedKey] = useState("");
  useEffect(() => {
    if (!uid) return undefined;
    return onSnapshot(
      doc(db, "attendance", sessionKey),
      (snap) => setCompletedKey(snap.data()?.active === false ? sessionKey : ""),
      (err) => console.error("Attendance check:", err)
    );
  }, [uid, sessionKey]);
  const started = Boolean(uid) && (saved || pressedKey === sessionKey || completedKey === sessionKey);
  const pressLogin = () => {
    try {
      window.localStorage.setItem(`rfm-login-${sessionKey}`, "yes");
    } catch (storageError) {
      console.error("Unable to save login state:", storageError);
    }
    setPressedKey(sessionKey);
  };

  // The hook gets no uid until Login is pressed, so it cannot start the clock.
  const shift = useShift(started ? uid : undefined, profile?.name || user?.displayName, { control: true, tick: true });
  const status = started ? shift.status : "idle";
  const worked = started ? shift.worked || 0 : 0;
  const onShift = status === "working" || status === "paused";

  const [tasks, setTasks] = useState([]);
  const [deliverables, setDeliverables] = useState([]);
  const [activeToday, setActiveToday] = useState(0);
  const [deadlineWarningDismissed, setDeadlineWarningDismissed] = useState(false);
  // End shift closes today's attendance but keeps the person signed in.
  const [endingShift, setEndingShift] = useState(false);
  const endShift = async () => {
    if (!shift.data || !window.confirm("End today's shift? You can't restart it today.")) return;
    setEndingShift(true);
    try {
      await closeAttendance(doc(db, "attendance", sessionKey), shift.data, Date.now());
    } catch (err) {
      console.error("End shift:", err);
      window.alert("Could not end your shift. Please try again.");
    } finally {
      setEndingShift(false);
    }
  };

  /*
   * Shift rules:
   * - Company timing starts at 8:30 AM; the employee logs in from then.
   * - End shift records logoutAt and keeps the person signed in.
   * - Every day has its own attendance document, so attendance resets at
   *   midnight (12:00 AM) every day.
   * - AUTO LOGOUT AT 12:00 AM: any shift still active/paused at midnight is
   *   closed automatically (logoutAt = 11:59:59 PM of that day, a running
   *   pause is counted up to that moment) and the person is signed out.
   * - If the portal was not open at midnight (browser closed, laptop asleep
   *   or off), the unclosed shift is closed the next time the dashboard
   *   opens (see the catch-up effect below).
   * - The timer cannot continue beyond the stored logout time or midnight.
   */
  useEffect(() => {
    if (!uid || !onShift) return undefined;

    const now = new Date();
    // Next local midnight (12:00 AM) = end of today's shift day.
    const shiftEnd = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + 1,
      0,
      0,
      0,
      0
    );
    const today = dateKeyOf(now);
    const attendanceRef = doc(db, "attendance", `${uid}_${today}`);

    const closeShift = async () => {
      // 1) End the shift at 11:59:59 PM of its own day.
      try {
        await closeAttendance(attendanceRef, shift.data || {}, shiftEnd.getTime() - 1000);
      } catch (err) {
        if (err?.code !== "not-found") {
          console.error("Midnight shift close:", err);
        }
      }

      // 2) Best effort: show the person as offline.
      try {
        await updateDoc(doc(db, "users", uid), {
          presenceStatus: "offline",
          presenceUpdatedAt: serverTimestamp(),
        });
      } catch (err) {
        console.error("Midnight presence update:", err);
      }

      // 3) Sign out. Any shift that could not be closed above is closed by
      //    the catch-up effect the next time this person opens the portal.
      try {
        await signOut(getAuth());
      } catch (err) {
        console.error("Midnight sign-out:", err);
      }
    };

    const delay = Math.max(0, shiftEnd.getTime() - Date.now());

    if (delay === 0) {
      closeShift();
      return undefined;
    }

    const timer = window.setTimeout(closeShift, delay + 250);
    return () => window.clearTimeout(timer);
  }, [uid, onShift, status, shift.data]);

  /*
   * Catch-up: close shifts of previous days that were never closed.
   * Happens when the portal was not open at midnight. The logout time is set
   * to 11:59:59 PM of that day, so the sheet shows the correct date and the
   * worked time stops at midnight. Runs once when the dashboard opens.
   */
  useEffect(() => {
    if (!uid) return undefined;

    let cancelled = false;

    const closeStaleShifts = async () => {
      for (let back = 1; back <= STALE_SHIFT_LOOKBACK_DAYS; back += 1) {
        if (cancelled) return;

        const day = new Date();
        day.setHours(0, 0, 0, 0);
        day.setDate(day.getDate() - back);

        const key = dateKeyOf(day);
        const dayEnd = new Date(
          day.getFullYear(),
          day.getMonth(),
          day.getDate() + 1,
          0,
          0,
          0,
          0
        ).getTime();

        try {
          const ref = doc(db, "attendance", `${uid}_${key}`);
          const snap = await getDoc(ref);
          if (!snap.exists()) continue;

          const data = snap.data() || {};
          if (data.active !== true && data.paused !== true) continue;

          await closeAttendance(ref, data, dayEnd - 1000);
        } catch (err) {
          if (err?.code !== "not-found") {
            console.error(`Stale shift close (${key}):`, err);
          }
        }
      }
    };

    closeStaleShifts();

    return () => {
      cancelled = true;
    };
  }, [uid]);

  useEffect(() => {
    if (!uid) return;

    return onSnapshot(
      query(collection(db, "tasks"), where("assignedTo", "==", uid)),
      (snap) =>
        setTasks(
          snap.docs
            .map((d) => ({ id: d.id, ...d.data() }))
            .filter((d) => !d.archived)
        ),
      console.error
    );
  }, [uid]);

  // Dismiss the dashboard deadline warning only for the current day.
  // This is presentation-only and does not change task data or permissions.
  useEffect(() => {
    if (!uid) return;

    const today =
      `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}-` +
      `${String(new Date().getDate()).padStart(2, "0")}`;

    try {
      setDeadlineWarningDismissed(
        window.localStorage.getItem(
          `rfm-dashboard-deadline-warning-${uid}-${today}`
        ) === "dismissed"
      );
    } catch (storageError) {
      console.error("Unable to load deadline warning state:", storageError);
      setDeadlineWarningDismissed(false);
    }
  }, [uid]);

  useEffect(() => {
    return onSnapshot(
      query(collection(db, "deliverables"), limit(40)),
      (snap) =>
        setDeliverables(
          snap.docs
            .map((d) => ({ id: d.id, ...d.data() }))
            .filter((d) => !d.archived)
        ),
      console.error
    );
  }, []);

  // Manager-only dashboard metric: members with an attendance record for today.
  // This is display data only and does not alter shift/attendance behavior.
  useEffect(() => {
    if (!uid || !isManager) {
      setActiveToday(0);
      return undefined;
    }

    const now = new Date();
    const today =
      `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-` +
      `${String(now.getDate()).padStart(2, "0")}`;

    return onSnapshot(
      query(collection(db, "attendance"), where("date", "==", today)),
      (snap) => {
        setActiveToday(
          snap.docs.filter((d) => {
            const data = d.data() || {};
            return Boolean(data.loginAt && data.userId);
          }).length
        );
      },
      (err) => {
        console.error("Active today count:", err);
        setActiveToday(0);
      }
    );
  }, [uid, isManager]);

  const pendingTasks = tasks.filter(
    (t) => !DONE_STATUSES.includes(normStatus(t.status))
  );

  const awaiting = tasks.filter(
    (t) => normStatus(t.status) === "AWAITING_APPROVAL"
  );

  const inProgress = tasks.filter((t) => normStatus(t.status) === "IN_PROGRESS");

  const production = deliverables.filter(
    (d) => !["POSTED", "DONE", "COMPLETED"].includes(normStatus(d.status))
  );

  const todayDateKey = dateKeyOf(new Date());

  const todayDeadlineTasks = tasks.filter((task) => {
    if (task.archived) return false;

    const taskStatus = String(task.status || "").toUpperCase();
    if (["APPROVED", "DONE", "COMPLETED"].includes(taskStatus)) {
      return false;
    }

    if (!task.dueDate) return false;

    const dueDateKey =
      typeof task.dueDate === "string"
        ? task.dueDate.slice(0, 10)
        : typeof task.dueDate?.toDate === "function"
          ? (() => {
              const date = task.dueDate.toDate();
              return (
                `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-` +
                `${String(date.getDate()).padStart(2, "0")}`
              );
            })()
          : "";

    return dueDateKey === todayDateKey;
  });

  const hasTodayDeadlineWarning =
    todayDeadlineTasks.length > 0 && !deadlineWarningDismissed;

  function dismissDeadlineWarning() {
    setDeadlineWarningDismissed(true);

    if (!uid) return;

    try {
      window.localStorage.setItem(
        `rfm-dashboard-deadline-warning-${uid}-${todayDateKey}`,
        "dismissed"
      );
    } catch (storageError) {
      console.error("Unable to save deadline warning state:", storageError);
    }
  }

  const focusNote = {
    working: "Working now ",
    paused: "Resuming shift…",
    completed: "Shift completed",
    closed: "Shift resets at midnight",
  }[status] || (started ? "Starting shift…" : "Press Login to start");

  const displayName =
    profile?.name ||
    user?.displayName ||
    user?.email?.split("@")[0] ||
    "there";

  const firstName =
    String(displayName).trim().split(/\s+/)[0] || "there";

  // Presentational only — how far today's worked time fills the focus ring.
  const dayProgressPct = Math.min(100, (worked / STANDARD_DAY_MS) * 100);

  // ---- Presentation-only derived lists ----
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const sortedPending = [...pendingTasks].sort((a, b) => {
    const da = getDueDate(a)?.getTime() ?? Infinity;
    const db_ = getDueDate(b)?.getTime() ?? Infinity;
    return da - db_;
  });

  const overdueCount = pendingTasks.filter((t) => {
    const d = getDueDate(t);
    return d && d < startOfToday;
  }).length;

  const upcomingTasks = sortedPending
    .filter((t) => {
      const d = getDueDate(t);
      return d && d >= startOfToday;
    })
    .slice(0, 4);

  const completedCount = tasks.length - pendingTasks.length;
  const completionPct = tasks.length ? Math.round((completedCount / tasks.length) * 100) : 0;

  const workedHours = Math.floor(worked / 3600000);
  const workedMins = Math.floor((worked % 3600000) / 60000);

  // Presentation-only values for the hero.
  const todayLabel = new Date().toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const taskSummary =
    pendingTasks.length === 0
      ? "You're all caught up — nothing pending."
      : `${pendingTasks.length} task${pendingTasks.length === 1 ? "" : "s"} pending${
          overdueCount ? ` · ${overdueCount} overdue` : ""
        }`;
  const managerSummary = `${production.length} deliverable${
    production.length === 1 ? "" : "s"
  } in production`;

  // Presentation-only: tasks due on each day of the current week (Mon–Sun), for the mini bar chart.
  const weekStart = new Date(startOfToday);
  weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
  const weekDays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((label, i) => {
    const day = new Date(weekStart);
    day.setDate(weekStart.getDate() + i);
    const key = dateKeyOf(day);
    const dayTasks = tasks.filter((t) => {
      const d = getDueDate(t);
      return d && dateKeyOf(d) === key;
    });
    const done = dayTasks.filter((t) => DONE_STATUSES.includes(normStatus(t.status))).length;
    return { label, total: dayTasks.length, done, isToday: key === todayDateKey };
  });
  const weekMax = Math.max(1, ...weekDays.map((d) => d.total));

  // ---- Reusable blocks ----

  // Employee: their own pending tasks.
  const taskList = (
    <DashCard
      title="Today's Tasks"
      action="View all"
      onAction={() => navigate("/tasks")}
      className="min-w-0"
    >
      {sortedPending.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 py-10 text-center">
          <span className="grid h-12 w-12 place-items-center rounded-2xl bg-red-50 text-red-600 ring-8 ring-red-50/60">
            <CheckCircle2 size={22} strokeWidth={1.7} />
          </span>
          <div>
            <p className="text-[13px] font-semibold text-slate-900">You're all caught up</p>
            <p className="mt-0.5 text-[11px] text-slate-400">No pending tasks right now.</p>
          </div>
        </div>
      ) : (
        <ul className="divide-y divide-slate-100">
          {sortedPending.slice(0, 5).map((t) => {
            const d = getDueDate(t);
            const isOverdue = Boolean(d && d < startOfToday);
            return (
              <li key={t.id}>
                <button
                  type="button"
                  onClick={() => navigate("/tasks")}
                  className="group flex w-full items-center gap-3.5 py-3.5 text-left transition"
                >
                  <span
                    className={`h-4 w-4 shrink-0 rounded-full border-[1.5px] transition ${
                      isOverdue
                        ? "border-red-500"
                        : "border-slate-300 group-hover:border-red-500"
                    }`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium text-slate-900 sm:text-[13px]">
                      {t.title || "Untitled task"}
                    </span>
                    <span
                      className={`mt-1 block text-[11px] sm:hidden ${
                        isOverdue ? "font-medium text-red-500" : "text-slate-400"
                      }`}
                    >
                      {formatDue(t)}
                    </span>
                  </span>
                  {priorityTone(t.priority) && (
                    <Pill className={priorityTone(t.priority)}>
                      {String(t.priority).charAt(0).toUpperCase() + String(t.priority).slice(1).toLowerCase()}
                    </Pill>
                  )}
                  <span
                    className={`hidden w-[112px] shrink-0 text-[11px] sm:block ${
                      isOverdue ? "font-medium text-red-500" : "text-slate-500"
                    }`}
                  >
                    {formatDue(t)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </DashCard>
  );

  // CEO / COO / Manager: assign or view tasks (the only place tasks appear for managers).
  const assignViewCard = (
    <DashCard
      title="Assign / View Tasks"
      action="View all"
      onAction={() => navigate("/tasks")}
      className="min-w-0"
    >
      <div className="grid gap-3.5">
        <ActionRow
          primary
          icon={Plus}
          title="Assign a task"
          note="Create a task and assign it to a team member"
          onClick={() => navigate("/tasks")}
        />
        <ActionRow
          icon={ListChecks}
          title="View tasks"
          note="Track progress and approvals across the team"
          onClick={() => navigate("/tasks")}
        />
      </div>
    </DashCard>
  );

  // Upcoming section: roomy grid of date tiles (shared by both layouts).
  const upcomingCard = (
    <DashCard title="Upcoming" action="View calendar" onAction={() => navigate("/calendar")} className="min-w-0">
      {upcomingTasks.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-6 text-center">
          <span className="grid h-10 w-10 place-items-center rounded-2xl bg-slate-100 text-slate-400">
            <CalendarDays size={18} strokeWidth={1.7} />
          </span>
          <p className="text-[11px] text-slate-400">Nothing due soon.</p>
        </div>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {upcomingTasks.map((t) => {
            const d = getDueDate(t);
            return (
              <li key={t.id} className="min-w-0">
                <button
                  type="button"
                  onClick={() => navigate("/calendar")}
                  className="group flex h-full w-full items-center gap-3 rounded-xl border border-slate-100 bg-slate-50/60 p-3 text-left transition hover:border-red-200 hover:bg-white"
                >
                  <span className="flex h-11 w-11 shrink-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white text-center leading-none shadow-sm">
                    <span className="bg-red-600 py-[3px] text-[8px] font-bold uppercase tracking-wider text-white">
                      {d.toLocaleDateString(undefined, { month: "short" })}
                    </span>
                    <span className="grid flex-1 place-items-center text-sm font-bold text-slate-950">
                      {d.getDate()}
                    </span>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium text-slate-900">
                      {t.title || "Untitled task"}
                    </span>
                    <span className="mt-0.5 flex items-center gap-1 text-[10px] text-slate-400">
                      <Clock size={10} />
                      {formatDue(t)}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </DashCard>
  );

  const productionCard = (
    <DashCard title="Production overview" action="View all" onAction={() => navigate("/deliverables")} className="min-w-0">
      {production.length === 0 ? (
        <EmptyNote>No deliverables in production.</EmptyNote>
      ) : (
        <ul className="divide-y divide-slate-100">
          {production.slice(0, 4).map((d) => (
            <li key={d.id}>
              <button
                type="button"
                onClick={() => navigate("/deliverables")}
                className="group flex w-full items-center gap-3.5 py-3.5 text-left"
              >
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-red-50 text-red-600">
                  <FolderKanban size={15} strokeWidth={1.8} />
                </span>
                <span className="min-w-0 flex-1 truncate text-xs font-medium text-slate-900 sm:text-[13px]">
                  {d.title || d.name || "Untitled deliverable"}
                </span>
                <Pill className={statusTone(d.status)}>{statusLabel(d.status)}</Pill>
              </button>
            </li>
          ))}
        </ul>
      )}
    </DashCard>
  );

  // Employee: completion ring + weekly mini bar chart (tasks due per day).
  const progressCard = (
    <DashCard title="My Progress" action="View tasks" onAction={() => navigate("/tasks")} className="min-w-0">
      <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:gap-7">
        <div className="flex items-center gap-4 sm:flex-col sm:gap-3">
          <Ring pct={completionPct} size={104} stroke={9}>
            <p className="font-mono text-lg font-bold tabular-nums text-slate-950">{completionPct}%</p>
          </Ring>
          <div className="sm:text-center">
            <p className="text-[11px] font-semibold text-slate-900">Task completion</p>
            <p className="mt-0.5 text-[10px] text-slate-400">
              {completedCount} of {tasks.length} done · {awaiting.length} awaiting
            </p>
          </div>
        </div>

        <div className="min-w-0 flex-1 sm:border-l sm:border-slate-100 sm:pl-7">
          <p className="mb-3 text-[10px] font-semibold uppercase tracking-[.12em] text-slate-400">Tasks due this week</p>
          <div className="flex h-24 items-end gap-2 sm:gap-3">
            {weekDays.map((d) => {
              const heightPct = d.total ? Math.max(14, (d.total / weekMax) * 100) : 6;
              const pendingPct = d.total ? ((d.total - d.done) / d.total) * 100 : 0;
              return (
                <div key={d.label} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1.5">
                  <div className="flex w-full flex-1 items-end">
                    <div
                      className={`relative w-full overflow-hidden rounded-md ${
                        d.total ? "bg-red-100" : "bg-slate-100"
                      }`}
                      style={{ height: `${heightPct}%` }}
                      title={`${d.label}: ${d.total} due, ${d.done} done`}
                    >
                      <div
                        className="absolute inset-x-0 bottom-0 bg-red-600"
                        style={{ height: `${pendingPct}%` }}
                      />
                    </div>
                  </div>
                  <span
                    className={`text-[9px] sm:text-[10px] ${
                      d.isToday ? "font-bold text-red-600" : "font-medium text-slate-400"
                    }`}
                  >
                    {d.label}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </DashCard>
  );

  // Hero (employee + manager): dark banner with red accents, greeting and live shift panel.
  const hero = (
    <section className="rfm-rise relative mb-5 overflow-hidden rounded-3xl bg-[#0b0b0c] p-6 text-white shadow-[0_24px_60px_rgba(0,0,0,.3)] sm:mb-6 sm:p-10">
      {/* red accents */}
      <div className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rotate-12 rounded-[2.5rem] bg-gradient-to-br from-red-500 to-red-800 opacity-90 sm:h-96 sm:w-96" />
      <div className="pointer-events-none absolute -bottom-32 -right-16 h-64 w-64 rounded-full bg-red-600/30 blur-3xl" />
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_left,rgba(255,255,255,.06),transparent_60%)]" />
      <div
        className="pointer-events-none absolute inset-0 opacity-[.07]"
        style={{
          backgroundImage: "radial-gradient(circle at 1px 1px, #ffffff 1px, transparent 0)",
          backgroundSize: "22px 22px",
        }}
      />

      <div className="relative grid gap-8 lg:grid-cols-[1.1fr_1fr] lg:items-center lg:gap-12">
        {/* Left: greeting */}
        <div className="min-w-0">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-3 py-1.5 text-[10px] font-medium text-white/80 sm:text-[11px]">
            <CalendarDays size={12} />
            {todayLabel}
          </span>
          <h1 className="mt-6 text-[26px] font-bold leading-[1.12] tracking-[-.03em] sm:text-4xl">
            {greeting()},
            <br />
            <span className="text-red-500">{firstName}!</span>
          </h1>
          <p className="mt-4 text-xs text-white/65 sm:text-[13px]">
            {isManager
              ? "Here's what's happening across your workspace today"
              : "Here's your day at a glance"}
          </p>
          <p className="mt-2 inline-flex items-center gap-2 text-[11px] font-medium text-white/85 sm:text-xs">
            <span className="h-1.5 w-1.5 rounded-full bg-red-500 motion-safe:animate-pulse" />
            {isManager ? managerSummary : taskSummary}
          </p>

          <div className="mt-7 flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={started}
              onClick={pressLogin}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-red-600 px-6 text-xs font-semibold text-white transition hover:bg-red-500 disabled:bg-white/15 disabled:text-white/60"
            >
              <Clock size={14} />
              {status === "completed"
                ? "Shift completed"
                : status === "working" || status === "paused"
                  ? "Logged in"
                  : started
                    ? "Starting…"
                    : "Login"}
            </button>
            {onShift && (
              <button
                type="button"
                onClick={endShift}
                disabled={endingShift}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-red-500/50 bg-red-500/10 px-5 text-xs font-semibold text-red-300 transition hover:border-red-500 hover:bg-red-600 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-500 active:scale-[.98] disabled:opacity-50"
              >
                <Clock size={14} />
                {endingShift ? "Ending…" : "End shift"}
              </button>
            )}
            {isManager && (
              <button
                type="button"
                onClick={() => navigate(ANNOUNCEMENTS_PATH)}
                className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-red-600 px-5 text-xs font-semibold text-white shadow-[0_10px_24px_rgba(220,38,38,.4)] transition hover:bg-red-500 active:scale-[.98]"
              >
                <Megaphone size={14} strokeWidth={2} />
                Add announcement
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate("/messages")}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-white px-5 text-xs font-semibold text-slate-950 shadow-[0_10px_24px_rgba(0,0,0,.35)] transition hover:bg-red-50 hover:text-red-600 active:scale-[.98]"
            >
              <Send size={14} strokeWidth={1.9} />
              {isManager ? "Send a message" : "Messages"}
              {!isManager && <ArrowRight size={13} />}
            </button>
          </div>
        </div>

        {/* Right: today's focus */}
        <div className="rounded-2xl border border-white/15 bg-black/55 p-5 shadow-[0_20px_50px_rgba(0,0,0,.35)] backdrop-blur-md sm:p-7">
          <div className="mb-5 flex items-center gap-2">
            <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
            <span className="text-xs font-semibold text-white">Today's Focus</span>
            <span
              className={`ml-2 inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                status === "paused"
                  ? "bg-white text-slate-950"
                  : onShift
                    ? "bg-red-500/20 text-red-300"
                    : "bg-white/10 text-white/60"
              }`}
            >
              {status === "paused"
                ? "Paused"
                : onShift
                  ? "Working"
                  : status === "completed"
                    ? "Completed"
                    : status === "closed"
                      ? "Closed"
                      : started ? "Starting…" : "Not logged in"}
            </span>
          </div>

          <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:gap-7">
            <Ring pct={dayProgressPct} size={116} stroke={9} track="rgba(255,255,255,.14)" color="#ef4444">
              <div>
                <p className="text-xl font-bold tabular-nums text-white">{Math.round(dayProgressPct)}%</p>
                <p className="text-[10px] text-white/50">Complete</p>
              </div>
            </Ring>

            <div className="min-w-0 flex-1 sm:border-l sm:border-white/15 sm:pl-7">
              <p className="text-[11px] text-white/55">Working Hours</p>
              <p className="mt-1 text-lg font-bold tracking-tight text-white sm:text-xl">
                {workedHours}h {String(workedMins).padStart(2, "0")}m
                <span className="text-xs font-medium text-white/45"> / 9h 00m</span>
              </p>
              <div className="mt-3.5 h-1.5 overflow-hidden rounded-full bg-white/15">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-red-600 to-red-400 transition-[width] duration-700 ease-out"
                  style={{ width: `${dayProgressPct}%` }}
                />
              </div>
              <div className="mt-3.5 flex items-center justify-between gap-3">
                <p className="inline-flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-white/80">
                  <CheckCircle2 size={13} className="shrink-0 text-red-400" />
                  <span className="truncate">{focusNote}</span>
                </p>
                <span className="font-mono text-[11px] tabular-nums text-white/45">
                  {shift.data ? formatTime(worked) : "00:00:00"}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );

  return (
    <main className="relative min-h-full bg-[#f7f7f5] text-slate-900">
      <div className="mx-auto w-full max-w-[1280px] px-4 pb-10 pt-4 sm:px-6 sm:pt-6 lg:px-8">
        {/* Hero */}
        {hero}

        {/* Today's deadline warning */}
        {hasTodayDeadlineWarning && (
          <div className="relative mb-5 overflow-hidden rounded-2xl border border-amber-200 bg-white shadow-[0_10px_30px_rgba(15,23,42,.08)]">
            <div className="absolute inset-y-0 left-0 w-1 bg-amber-400" />
            <div className="flex items-start gap-3 py-3.5 pl-5 pr-10">
              <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-amber-50 text-amber-600">
                <AlertTriangle size={17} />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-[10px] font-bold uppercase tracking-[.14em] text-amber-600">Deadline today</p>
                <p className="mt-0.5 truncate text-[13px] font-bold text-slate-950">
                  {todayDeadlineTasks.length === 1
                    ? todayDeadlineTasks[0].title || "Task deadline"
                    : `${todayDeadlineTasks.length} tasks are due today`}
                </p>
                {todayDeadlineTasks.length > 1 && (
                  <p className="mt-0.5 truncate text-[11px] text-slate-500">
                    {todayDeadlineTasks
                      .slice(0, 2)
                      .map((task) => task.title || "Untitled task")
                      .join(" · ")}
                    {todayDeadlineTasks.length > 2 ? " · …" : ""}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => navigate("/tasks")}
                  className="mt-1.5 text-[11px] font-bold text-slate-900 transition hover:text-red-600"
                >
                  View tasks →
                </button>
              </div>
              <button
                type="button"
                onClick={dismissDeadlineWarning}
                aria-label="Dismiss deadline warning"
                className="absolute right-2.5 top-2.5 grid h-7 w-7 place-items-center rounded-full text-slate-400 transition hover:bg-slate-100 hover:text-slate-900"
              >
                <X size={15} />
              </button>
            </div>
          </div>
        )}

        {/* Stats */}
        <section
          className="rfm-rise mb-5 grid grid-cols-1 gap-4 sm:mb-6 sm:grid-cols-2 lg:gap-5"
          style={{ animationDelay: ".08s" }}
        >
          {isManager ? (
            <>
              <StatTile
                icon={Clock}
                label="In Progress"
                value={inProgress.length}
                note={`${awaiting.length} awaiting approval`}
                onClick={() => navigate("/tasks")}
              />
              <StatTile
                icon={FolderKanban}
                accent
                label="Deliverables"
                value={production.length}
                note="In production"
                onClick={() => navigate("/deliverables")}
              />
            </>
          ) : (
            <>
              <StatTile
                icon={CheckCircle2}
                accent
                label="My Tasks"
                value={pendingTasks.length}
                note={overdueCount ? `${overdueCount} overdue` : "None overdue"}
                noteTone={overdueCount ? "text-red-500" : "text-slate-400"}
                onClick={() => navigate("/tasks")}
              />
              <StatTile
                icon={CalendarDays}
                label="Calendar"
                value={new Date().getDate()}
                note={new Date().toLocaleDateString(undefined, { month: "short", year: "numeric" })}
                onClick={() => navigate("/calendar")}
              />
            </>
          )}
        </section>

        {/* Body */}
        <div className="rfm-rise space-y-5 lg:space-y-6" style={{ animationDelay: ".16s" }}>
          {isManager ? (
            <div className="grid gap-5 lg:grid-cols-2 lg:gap-6">
              {assignViewCard}
              {productionCard}
            </div>
          ) : (
            <div className="grid gap-5 lg:grid-cols-2 lg:gap-6">
              {taskList}
              {progressCard}
            </div>
          )}
          {upcomingCard}
        </div>
      </div>

      <style>{`
        @keyframes rfmRise {
          from { opacity: 0; transform: translateY(10px); }
          to { opacity: 1; transform: none; }
        }

        .rfm-rise {
          animation: rfmRise .55s cubic-bezier(.2,.7,.2,1) both;
        }

        @media (max-width: 767px) {
          button {
            -webkit-tap-highlight-color: transparent;
          }
        }

        @media (prefers-reduced-motion: reduce) {
          *, *::before, *::after {
            animation-duration: .01ms !important;
            transition-duration: .01ms !important;
          }
        }
      `}</style>
    </main>
  );
}