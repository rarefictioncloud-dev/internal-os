import { useEffect, useMemo, useState } from "react";
import { getAuth, onAuthStateChanged } from "firebase/auth";
import {
  getFirestore,
  collection,
  doc,
  onSnapshot,
  query,
  where,
  setDoc,
  updateDoc,
  serverTimestamp,
} from "firebase/firestore";

/*
 * DAILY TRACKER
 *
 * Collection : dailyTracker
 * Document ID: {uid}_{YYYY-MM-DD}   (one entry per person per day)
 *
 * Who sees what (also enforced in firestore.rules):
 *   - Everyone            : writes + reads their own entry
 *   - MANAGER             : also reads every entry of their own department
 *   - CEO / COO / HR      : read every entry in the company
 *
 * This file is self-contained: it uses the default Firebase app that your
 * project already initialises (getAuth / getFirestore), so no import path
 * needs changing.
 */

const db = getFirestore();
const auth = getAuth();

const MAX_LEN = 10000;
const ADMIN_ROLES = ["CEO", "COO", "HR"];

const pad = (n) => String(n).padStart(2, "0");
const toDateKey = (d) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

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
  ts && ts.toDate
    ? ts.toDate().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : "";

export default function Tracker() {
  const [uid, setUid] = useState(auth.currentUser?.uid || null);
  const [profile, setProfile] = useState(null);
  const [dateKey, setDateKey] = useState(toDateKey(new Date()));

  const [myDoc, setMyDoc] = useState(undefined); // undefined = loading, null = none
  const [text, setText] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const [entries, setEntries] = useState([]);
  const [members, setMembers] = useState([]);
  const [deptFilter, setDeptFilter] = useState("ALL");

  const todayKey = toDateKey(new Date());
  const isToday = dateKey === todayKey;

  /* ---------- auth + profile ---------- */
  useEffect(() => onAuthStateChanged(auth, (u) => setUid(u ? u.uid : null)), []);

  useEffect(() => {
    if (!uid) return;
    return onSnapshot(doc(db, "users", uid), (snap) =>
      setProfile(snap.exists() ? snap.data() : null)
    );
  }, [uid]);

  const role = profile?.role;
  const department = profile?.department || "";
  const isAdmin = ADMIN_ROLES.includes(role);
  const isManager = role === "MANAGER" && department.length > 0;
  const canSeeOthers = isAdmin || isManager;

  /* ---------- my own entry for the selected day ---------- */
  useEffect(() => {
    if (!uid) return;
    setMyDoc(undefined);
    setDirty(false);
    setError("");
    return onSnapshot(
      doc(db, "dailyTracker", `${uid}_${dateKey}`),
      (snap) => {
        if (snap.exists()) {
          setMyDoc(snap.data());
          setText((prev) => (dirty ? prev : snap.data().text || ""));
        } else {
          setMyDoc(null);
          setText("");
        }
      },
      (e) => setError(e.message)
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, dateKey]);

  /* ---------- team entries (manager = own dept, admins = everyone) ---------- */
  useEffect(() => {
    if (!uid || !profile || !canSeeOthers) {
      setEntries([]);
      return;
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
      (e) => setError(e.message)
    );
  }, [uid, profile, canSeeOthers, isAdmin, department, dateKey]);

  /* ---------- team members (to show who has not written yet) ---------- */
  useEffect(() => {
    if (!uid || !profile || !canSeeOthers) {
      setMembers([]);
      return;
    }
    const q = isAdmin
      ? collection(db, "users")
      : query(collection(db, "users"), where("department", "==", department));
    return onSnapshot(
      q,
      (snap) =>
        setMembers(
          snap.docs
            .map((d) => ({ id: d.id, ...d.data() }))
            .filter((u) => u.isActive === true && u.role !== "CEO")
        ),
      () => {}
    );
  }, [uid, profile, canSeeOthers, isAdmin, department]);

  /* ---------- save ---------- */
  const save = async () => {
    if (!uid || !profile || !isToday) return;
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
          userName: profile.name || "",
          role: profile.role,
          department: profile.department || "",
          date: dateKey,
          text: value,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      setDirty(false);
    } catch (e) {
      setError(e.message || "Could not save. Try again.");
    } finally {
      setSaving(false);
    }
  };

  /* ---------- derived lists for the team view ---------- */
  const departments = useMemo(
    () =>
      Array.from(
        new Set([...entries.map((e) => e.department), ...members.map((m) => m.department)])
      )
        .filter(Boolean)
        .sort(),
    [entries, members]
  );

  const visibleEntries = useMemo(
    () =>
      entries
        .filter((e) => e.userId !== uid)
        .filter((e) => deptFilter === "ALL" || e.department === deptFilter)
        .sort((a, b) => (a.userName || "").localeCompare(b.userName || "")),
    [entries, uid, deptFilter]
  );

  const notWritten = useMemo(() => {
    const done = new Set(entries.map((e) => e.userId));
    return members
      .filter((m) => m.id !== uid && !done.has(m.id))
      .filter((m) => deptFilter === "ALL" || m.department === deptFilter)
      .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  }, [entries, members, uid, deptFilter]);

  if (!uid || profile === null && !auth.currentUser) {
    return <div className="dt-wrap">Please sign in.</div>;
  }
  if (!profile) return <div className="dt-wrap">Loading…</div>;

  return (
    <div className="dt-wrap">
      <style>{css}</style>

      <div className="dt-head">
        <div>
          <div className="dt-eyebrow">RFM / DAILY TRACKER</div>
          <h1 className="dt-title">Daily Tracker</h1>
          <p className="dt-sub">{prettyDate(dateKey)}</p>
        </div>
        <input
          type="date"
          className="dt-date"
          value={dateKey}
          max={todayKey}
          onChange={(e) => e.target.value && setDateKey(e.target.value)}
        />
      </div>

      {/* ---------------- my box ---------------- */}
      <section className="dt-card">
        <div className="dt-card-top">
          <h2>My tasks {isToday ? "today" : `on ${dateKey}`}</h2>
          <span className="dt-meta">
            {myDoc?.updatedAt
              ? `Last saved ${timeOf(myDoc.updatedAt)}`
              : isToday
              ? "Not saved yet"
              : "No entry"}
          </span>
        </div>

        <textarea
          className="dt-text"
          value={text}
          disabled={!isToday || myDoc === undefined}
          maxLength={MAX_LEN}
          placeholder={
            isToday
              ? "Write everything you worked on today…\n• Edited reel for client A\n• Call with client B"
              : "Past entries are read-only."
          }
          onChange={(e) => {
            setText(e.target.value);
            setDirty(true);
          }}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") save();
          }}
        />

        <div className="dt-actions">
          <span className="dt-meta">
            {text.length}/{MAX_LEN}
            {dirty ? " · unsaved changes" : ""}
          </span>
          {isToday && (
            <button className="dt-btn" onClick={save} disabled={saving || !dirty}>
              {saving ? "Saving…" : myDoc ? "Update" : "Save"}
            </button>
          )}
        </div>
        {error && <div className="dt-error">{error}</div>}
      </section>

      {/* ---------------- team view (manager / CEO / COO / HR) ---------------- */}
      {canSeeOthers && (
        <section className="dt-team">
          <div className="dt-card-top">
            <h2>{isAdmin ? "Company tracker" : `${department} team`}</h2>
            {isAdmin && (
              <select
                className="dt-date"
                value={deptFilter}
                onChange={(e) => setDeptFilter(e.target.value)}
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

          {visibleEntries.length === 0 && (
            <div className="dt-empty">No one has written anything for this day yet.</div>
          )}

          <div className="dt-grid">
            {visibleEntries.map((e) => (
              <article key={e.id} className="dt-entry">
                <header>
                  <div className="dt-avatar">{(e.userName || "?").charAt(0)}</div>
                  <div>
                    <strong>{e.userName}</strong>
                    <div className="dt-meta">
                      {e.department} · {e.role}
                    </div>
                  </div>
                  <span className="dt-meta dt-right">{timeOf(e.updatedAt)}</span>
                </header>
                <p className="dt-body">{e.text}</p>
              </article>
            ))}
          </div>

          {notWritten.length > 0 && (
            <div className="dt-pending">
              <div className="dt-meta">NOT WRITTEN YET ({notWritten.length})</div>
              <div className="dt-chips">
                {notWritten.map((m) => (
                  <span key={m.id} className="dt-chip">
                    {m.name}
                    {isAdmin && m.department ? ` · ${m.department}` : ""}
                  </span>
                ))}
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

const css = `
.dt-wrap{max-width:980px;margin:0 auto;padding:28px 24px 60px;font-family:inherit;color:#0b0b14}
.dt-head{display:flex;justify-content:space-between;align-items:flex-end;gap:16px;flex-wrap:wrap;margin-bottom:20px}
.dt-eyebrow{font-size:10px;letter-spacing:.2em;color:#6b7280;font-weight:700}
.dt-title{font-size:34px;margin:4px 0 2px;font-weight:700}
.dt-sub{margin:0;color:#6b7280;font-size:14px}
.dt-date{border:1px solid #e5e7eb;background:#fff;border-radius:10px;padding:9px 12px;font:inherit;font-size:14px}
.dt-card,.dt-entry{background:#fff;border:1px solid #e9e9ef;border-radius:16px;box-shadow:0 1px 2px rgba(0,0,0,.03)}
.dt-card{padding:20px}
.dt-card-top{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px}
.dt-card-top h2{font-size:16px;margin:0;font-weight:700}
.dt-meta{font-size:12px;color:#6b7280}
.dt-text{width:100%;min-height:220px;resize:vertical;box-sizing:border-box;border:1px solid #e5e7eb;border-radius:12px;padding:14px;font:inherit;font-size:15px;line-height:1.55;background:#fafafa;outline:none}
.dt-text:focus{border-color:#e11d2e;background:#fff}
.dt-text:disabled{opacity:.75;cursor:not-allowed}
.dt-actions{display:flex;justify-content:space-between;align-items:center;margin-top:12px}
.dt-btn{background:#0b0b14;color:#fff;border:0;border-radius:10px;padding:10px 22px;font:inherit;font-weight:600;font-size:14px;cursor:pointer}
.dt-btn:disabled{opacity:.4;cursor:not-allowed}
.dt-error{margin-top:10px;color:#b91c1c;font-size:13px}
.dt-team{margin-top:36px}
.dt-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:14px}
.dt-entry{padding:16px}
.dt-entry header{display:flex;gap:10px;align-items:center;margin-bottom:10px}
.dt-avatar{width:34px;height:34px;border-radius:50%;background:#f3f4f6;display:grid;place-items:center;font-weight:700}
.dt-right{margin-left:auto}
.dt-body{margin:0;white-space:pre-wrap;word-break:break-word;font-size:14px;line-height:1.55}
.dt-empty{padding:28px;text-align:center;color:#6b7280;border:1px dashed #e5e7eb;border-radius:14px}
.dt-pending{margin-top:20px}
.dt-chips{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
.dt-chip{background:#fff;border:1px solid #e5e7eb;border-radius:999px;padding:5px 12px;font-size:12px}
`;