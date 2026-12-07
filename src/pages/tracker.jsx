import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, Check, Loader2, ListChecks, Users } from "lucide-react";
import {
  collection,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";
import { auth, db } from "../firebase/config";
import { useAuth } from "../context/AuthContext";

/*
 * DAILY TRACKER  (route: /tracker)
 *
 * Collection : dailyTracker
 * Document ID: {uid}_{YYYY-MM-DD}   (one entry per person per day)
 *
 *   Everyone          -> writes + reads their own entry
 *   MANAGER           -> also reads their own department's entries
 *   CEO / COO / HR    -> read every entry in the company
 *
 * Changing the date shows what everyone wrote on that day.
 *
 * Place this file at src/pages/Tracker.jsx. If your pages live somewhere
 * else, only the two import paths above need adjusting.
 */

const MAX_LEN = 10000;
const ADMIN_ROLES = ["CEO", "COO", "HR"];

const pad = (n) => String(n).padStart(2, "0");
const toDateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const prettyDate = (key) => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
};

const timeOf = (ts) =>
  ts && typeof ts.toDate === "function"
    ? ts.toDate().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : "";

const sentenceCase = (s) => {
  const lower = String(s || "").toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
};

const card =
  "rounded-[22px] border border-black/[0.08] bg-white shadow-[0_14px_32px_-22px_rgba(5,5,5,.35)]";

export default function Tracker() {
  const { profile, user } = useAuth();
  const uid = user?.uid || auth.currentUser?.uid || "";

  const role = String(profile?.role || "").trim().toUpperCase();
  const department = String(profile?.department || "").trim();
  const isAdmin = ADMIN_ROLES.includes(role);
  const isManager = role === "MANAGER" && department.length > 0;
  const canSeeOthers = isAdmin || isManager;

  const todayKey = toDateKey(new Date());
  const [dateKey, setDateKey] = useState(todayKey);
  const isToday = dateKey === todayKey;

  const [myDoc, setMyDoc] = useState(undefined); // undefined = loading, null = no entry yet
  const [text, setText] = useState("");
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [error, setError] = useState("");

  const [entries, setEntries] = useState([]);
  const [deptFilter, setDeptFilter] = useState("ALL");

  const markDirty = (v) => {
    dirtyRef.current = v;
    setDirty(v);
  };

  /* ---------- my own entry for the selected day ---------- */
  useEffect(() => {
    if (!uid) return undefined;
    setMyDoc(undefined);
    setError("");
    markDirty(false);
    return onSnapshot(
      doc(db, "dailyTracker", `${uid}_${dateKey}`),
      (snap) => {
        if (snap.exists()) {
          setMyDoc(snap.data());
          if (!dirtyRef.current) setText(snap.data().text || "");
        } else {
          setMyDoc(null);
          if (!dirtyRef.current) setText("");
        }
      },
      (e) => {
        if (e?.code !== "permission-denied") console.error("Tracker listener error:", e);
        setError("Could not load your entry.");
        setMyDoc(null);
      }
    );
  }, [uid, dateKey]);

  /* ---------- team entries: manager = own department, admins = everyone ---------- */
  useEffect(() => {
    if (!uid || !canSeeOthers) {
      setEntries([]);
      return undefined;
    }
    const q = isAdmin
      ? query(collection(db, "dailyTracker"), where("date", "==", dateKey))
      : query(
          collection(db, "dailyTracker"),
          where("department", "==", department),
          where("date", "==", dateKey)
        );
    return onSnapshot(
      q,
      (snap) => setEntries(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
      (e) => {
        if (e?.code !== "permission-denied") console.error("Tracker team listener error:", e);
        setEntries([]);
      }
    );
  }, [uid, canSeeOthers, isAdmin, department, dateKey]);

  /* ---------- save ---------- */
  const save = async () => {
    if (!uid || !profile || !isToday || saving) return;
    const value = text.trim();
    if (!value) {
      setError("Write something before saving.");
      return;
    }
    if (value.length > MAX_LEN) {
      setError(`Maximum ${MAX_LEN} characters.`);
      return;
    }
    setSaving(true);
    setError("");
    try {
      const ref = doc(db, "dailyTracker", `${uid}_${dateKey}`);
      if (myDoc) {
        await updateDoc(ref, { text: value, updatedAt: serverTimestamp() });
      } else {
        await setDoc(ref, {
          userId: uid,
          userName: profile.name || user?.displayName || "Team member",
          role: profile.role,
          department: profile.department || "",
          date: dateKey,
          text: value,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      markDirty(false);
      setJustSaved(true);
      window.setTimeout(() => setJustSaved(false), 2000);
    } catch (e) {
      console.error("Tracker save error:", e);
      setError("Could not save. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  /* ---------- derived lists ---------- */
  const departments = useMemo(
    () => Array.from(new Set(entries.map((e) => e.department))).filter(Boolean).sort(),
    [entries]
  );

  const visibleEntries = useMemo(
    () =>
      entries
        .filter((e) => e.userId !== uid)
        .filter((e) => deptFilter === "ALL" || e.department === deptFilter)
        .sort((a, b) => String(a.userName || "").localeCompare(String(b.userName || ""))),
    [entries, uid, deptFilter]
  );

  if (!profile) {
    return (
      <div className="grid min-h-[40vh] place-items-center text-sm text-black/50">
        <Loader2 className="animate-spin" size={20} />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-5xl px-4 pb-16 pt-6 sm:px-6">
      {/* HEADER */}
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-black/40">
            RFM / Daily tracker
          </p>
          <h1 className="mt-1 text-[30px] font-bold tracking-[-0.02em] text-[#050505]">
            Daily Tracker
          </h1>
          <p className="mt-0.5 text-sm text-black/50">{prettyDate(dateKey)}</p>
        </div>

        <label className="flex items-center gap-2 rounded-[14px] border border-black/[0.08] bg-white px-3 py-2 text-sm shadow-sm">
          <CalendarDays size={16} className="text-red-500" />
          <input
            type="date"
            value={dateKey}
            max={todayKey}
            onChange={(e) => e.target.value && setDateKey(e.target.value)}
            className="bg-transparent text-[13px] font-medium text-[#050505] outline-none"
          />
        </label>
      </div>

      {/* MY BOX */}
      <section className={`${card} p-5`}>
        <div className="mb-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="grid h-9 w-9 place-items-center rounded-[12px] bg-[#050505] text-red-500">
              <ListChecks size={17} />
            </span>
            <h2 className="text-[15px] font-semibold text-[#050505]">
              My tasks {isToday ? "today" : `on ${dateKey}`}
            </h2>
          </div>
          <span className="text-xs text-black/45">
            {myDoc?.updatedAt
              ? `Last saved ${timeOf(myDoc.updatedAt)}`
              : isToday
              ? "Not saved yet"
              : "No entry for this day"}
          </span>
        </div>

        <textarea
          value={text}
          disabled={!isToday || myDoc === undefined}
          maxLength={MAX_LEN}
          onChange={(e) => {
            setText(e.target.value);
            markDirty(true);
            setJustSaved(false);
          }}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") save();
          }}
          placeholder={
            isToday
              ? "Write everything you worked on today…\n• Edited reel for client A\n• Call with client B"
              : "Past entries are read-only."
          }
          className="min-h-[240px] w-full resize-y rounded-[16px] border border-black/[0.1] bg-[#fafaf8] p-4 text-[14.5px] leading-relaxed text-[#050505] outline-none transition placeholder:text-black/30 focus:border-red-500 focus:bg-white disabled:cursor-not-allowed disabled:opacity-70"
        />

        <div className="mt-3 flex items-center justify-between gap-3">
          <span className="text-xs text-black/45">
            {text.length}/{MAX_LEN}
            {dirty ? " · unsaved changes" : ""}
          </span>
          {isToday && (
            <button
              type="button"
              onClick={save}
              disabled={saving || !dirty}
              className="inline-flex h-10 items-center gap-2 rounded-[12px] bg-[#050505] px-5 text-[13px] font-semibold text-white shadow-[0_10px_20px_-10px_rgba(5,5,5,.6)] transition hover:bg-black/85 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {saving ? (
                <Loader2 size={15} className="animate-spin" />
              ) : justSaved ? (
                <Check size={15} />
              ) : null}
              {saving ? "Saving…" : justSaved ? "Saved" : myDoc ? "Update" : "Save"}
            </button>
          )}
        </div>
        {error && <p className="mt-3 text-[13px] text-red-600">{error}</p>}
      </section>

      {/* TEAM VIEW — manager / CEO / COO / HR */}
      {canSeeOthers && (
        <section className="mt-10">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="grid h-9 w-9 place-items-center rounded-[12px] bg-red-50 text-red-600">
                <Users size={17} />
              </span>
              <h2 className="text-[15px] font-semibold text-[#050505]">
                {isAdmin ? "Company tracker" : `${department} team`}
              </h2>
            </div>

            {isAdmin && (
              <select
                value={deptFilter}
                onChange={(e) => setDeptFilter(e.target.value)}
                className="rounded-[12px] border border-black/[0.08] bg-white px-3 py-2 text-[13px] font-medium text-[#050505] outline-none"
              >
                <option value="ALL">All departments</option>
                {departments.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            )}
          </div>

          {visibleEntries.length === 0 ? (
            <div className="rounded-[18px] border border-dashed border-black/15 p-8 text-center text-sm text-black/45">
              No one has written anything for this day yet.
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              {visibleEntries.map((e) => (
                <article key={e.id} className={`${card} p-4`}>
                  <header className="mb-3 flex items-center gap-3">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-black/[0.05] text-sm font-bold text-[#050505]">
                      {String(e.userName || "?").charAt(0).toUpperCase()}
                    </span>
                    <div className="min-w-0 flex-1 leading-tight">
                      <p className="truncate text-[13.5px] font-semibold text-[#050505]">
                        {e.userName}
                      </p>
                      <p className="truncate text-[11.5px] text-black/45">
                        {e.department} · {sentenceCase(e.role)}
                      </p>
                    </div>
                    <span className="text-[11px] text-black/40">{timeOf(e.updatedAt)}</span>
                  </header>
                  <p className="whitespace-pre-wrap break-words text-[13.5px] leading-relaxed text-black/80">
                    {e.text}
                  </p>
                </article>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}