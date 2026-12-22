import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { getAuth, onAuthStateChanged } from "firebase/auth";
import {
  getFirestore, collection, doc, addDoc, updateDoc, deleteDoc,
  onSnapshot, query, orderBy, serverTimestamp, setDoc, where,
} from "firebase/firestore";

const PITCHES = [
  "Media", "App dev", "Web dev", "Process automation", "Custom software", "SAP",
];
// Older leads have free-text pitches ("process automation", "Web development"...).
// This maps them to the nearest option in the list; "" when nothing matches.
const PITCH_WORDS = {
  Media: ["media"],
  "App dev": ["appdev", "appdevelopment", "mobileapp"],
  "Web dev": ["webdev", "webdevelopment", "website"],
  "Process automation": ["processautomation", "automation"],
  "Custom software": ["customsoftware", "custom"],
  SAP: ["sap"],
};
const pitchOf = (value) => {
  const v = String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!v) return "";
  return (
    PITCHES.find((p) => p.toLowerCase().replace(/[^a-z0-9]/g, "") === v) ||
    PITCHES.find((p) => PITCH_WORDS[p].some((w) => v.includes(w))) ||
    ""
  );
};

// Columns match the sales sheet, in the same order.
const FIELDS = [
  { key: "date", label: "Month", type: "date", required: true },
  { key: "account", label: "Account", required: true },
  { key: "lineOfBusiness", label: "Line of business" },
  { key: "pitch", label: "Pitch", type: "select", options: PITCHES, empty: "Select a pitch" },
  { key: "name", label: "Name" },
  { key: "designation", label: "Designation" },
  { key: "contactNumber", label: "Contact number", type: "tel" },
  { key: "email", label: "Email", type: "email" },
  { key: "website", label: "Website" },
  { key: "linkedin", label: "LinkedIn" },
  { key: "source", label: "Source" },
  { key: "dealStage", label: "Deal stage", type: "select", required: true, empty: "Select a stage" },
  { key: "reschedule", label: "Reschedule", type: "select", options: ["Yes"], empty: "No" },
  { key: "rescheduleDate", label: "Reschedule date", type: "date" },
  { key: "meetingType", label: "Meeting", type: "select", options: ["In person", "Online"], empty: "No meeting" },
  { key: "meetingDate", label: "Meeting date", type: "date" },
  { key: "meetingTime", label: "Meeting time", type: "time" },
  { key: "meetingLink", label: "Meeting link" },
  { key: "summary", label: "Summary", type: "textarea" },
];

const STAGES = [
  "Qualifying", "Prospecting", "Discovery", "Proposal",
  "Negotiation", "Closed won", "Closed lost",
];
const TONES = {
  Qualifying: "gray", Prospecting: "blue", Discovery: "indigo", Proposal: "purple",
  Negotiation: "green", "Closed won": "green", "Closed lost": "red",
};
const EMPTY = Object.fromEntries(FIELDS.map((f) => [f.key, ""]));

// Order of the fields below the account name and summary in the pop-up.
const GRID = [
  "date", "dealStage", "reschedule", "rescheduleDate", "name", "designation",
  "contactNumber", "email", "lineOfBusiness", "pitch", "website", "linkedin", "source",
];
// Order of the details shown when a lead is opened.
const DETAILS = [
  "name", "designation", "contactNumber", "email", "lineOfBusiness",
  "pitch", "source", "website", "linkedin",
];

const showDate = (d) => (d ? d.split("-").reverse().join("-") : "");
const todayKey = () => new Date().toLocaleDateString("en-CA");
const reminderKey = (uid, r) => `sales-reminder-${uid}-${r.id}-${r.rescheduleDate}-${todayKey()}`;
const wasDismissed = (key) => {
  try {
    return window.localStorage.getItem(key) === "yes";
  } catch {
    return false;
  }
};
const initial = (r) => (r.account || "?").trim().charAt(0).toUpperCase();
const withScheme = (u) => (/^https?:\/\//i.test(u) ? u : `https://${u}`);
const meetingText = (r) =>
  [r.meetingType, showDate(r.meetingDate), r.meetingTime].filter(Boolean).join(", ");

const css = `
.sales,.lead-overlay{--bg:#f2f2f7;--card:#fff;--text:#000;--muted:#6c6c70;--line:rgba(60,60,67,.14);--fill:rgba(118,118,128,.12);--blue:#007aff;color:var(--text);font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",sans-serif;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
.sales *,.lead-overlay *{box-sizing:border-box}
.sales{width:100%;min-height:100%;background:var(--bg);padding:clamp(20px,3vw,36px) clamp(16px,3vw,32px) calc(48px + env(safe-area-inset-bottom))}
.sales-wrap{max-width:980px;margin:0 auto}
.sales button,.lead-overlay button{font:inherit;cursor:pointer}
.sales button:focus-visible,.lead-overlay button:focus-visible{outline:2px solid var(--blue);outline-offset:2px}
.sales-head{display:flex;justify-content:space-between;align-items:flex-end;gap:16px;margin-bottom:20px}
.sales h1{margin:0;font-size:34px;font-weight:700;letter-spacing:-.022em;line-height:1.15}
.sales-count{margin:4px 0 0;font-size:15px;color:var(--muted)}
.sales-add{flex:none;height:44px;padding:0 22px;border:0;border-radius:999px;background:var(--blue);color:#fff;font-weight:600!important;box-shadow:0 8px 20px -8px rgba(0,122,255,.6)}
.sales-add:active{opacity:.7}
.sales-btns{display:flex;flex-wrap:wrap;gap:10px}
.sales .sales-meet{background:#fff;color:var(--blue);box-shadow:inset 0 0 0 1px #cfe0fb}
.lead-grid .lead-wide{grid-column:1/-1}
.sales-filters{display:grid;grid-template-columns:minmax(0,2fr) repeat(3,minmax(0,1fr)) auto;gap:10px;align-items:end;margin-bottom:18px;padding:14px;background:var(--card);border-radius:18px}
.sales-filters label{display:flex;flex-direction:column;gap:6px;min-width:0;font-size:12px;color:var(--muted)}
.sales-filters input,.sales-filters select{width:100%;min-width:0;height:40px;padding:0 12px;border:0;border-radius:11px;background:var(--fill);color:var(--text);font:inherit;font-size:16px}
.sales-clear{height:40px;padding:0 10px;border:0;background:none;color:var(--blue)}
.sales .sales-clear:disabled{color:#aeaeb2;cursor:default}
.sales select,.lead-card select{-webkit-appearance:none;appearance:none;cursor:pointer;padding-right:38px!important;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' fill='none' stroke='%23007aff' stroke-width='2'%3E%3Cpath d='M1 1l5 5 5-5'/%3E%3C/svg%3E")!important;background-repeat:no-repeat!important;background-position:right 14px center!important;transition:box-shadow .15s,background-color .15s}
.sales select:hover,.lead-card select:hover{background-color:#e5f1ff}
.sales select:focus,.sales select.active,.lead-card select:focus{outline:0;background-color:#e5f1ff;box-shadow:inset 0 0 0 2px #007aff}
.sales option,.lead-card option{background:#fff;color:#000}
.sales-list{display:flex;flex-direction:column;background:var(--card);border-radius:18px;overflow:hidden;box-shadow:0 10px 30px -22px rgba(0,0,0,.3)}
.lrow{display:grid;grid-template-columns:44px minmax(0,1fr) 150px 110px 110px 14px;align-items:center;gap:14px;width:100%;min-height:68px;padding:12px 18px;border:0;border-bottom:.5px solid var(--line);background:none;color:inherit;text-align:left;transition:background .12s}
.lrow:last-child{border-bottom:0}
.lrow.lhead{min-height:38px;padding-top:8px;padding-bottom:8px;font-size:12px;color:var(--muted)}
.lrow.lhead:hover,.lrow.lhead:active{background:none}
.lmeet{font-size:14px;color:var(--muted)}
.lmeet b,.lmeet small{display:block}
.lmeet b{color:var(--text);font-weight:600}
.lmeet small{font-size:12px}
.lrow:hover{background:#f7f9fc}
.lrow:active{background:#eef3fb}
.lavatar{display:grid;place-items:center;width:44px;height:44px;border-radius:50%;font-size:18px;font-weight:700}
.lname{overflow:hidden;font-size:16px;font-weight:600;text-overflow:ellipsis;white-space:nowrap}
.lsub{display:none;margin-top:2px;font-size:13px;color:var(--muted)}
.ldate{font-size:14px;color:var(--muted)}
.lresched{margin-left:8px;padding:2px 8px;border-radius:999px;background:#fff1df;color:#a35200;font-size:11px;font-weight:600;vertical-align:2px}
.lchev{color:#c4c4c8;font-size:20px}
.sales-chip{display:inline-block;padding:4px 11px;border-radius:999px;font-size:13px;font-weight:600;white-space:nowrap}
.tone-gray{background:#ececef;color:#55555a}
.tone-blue{background:#e5f1ff;color:#0062cc}
.tone-indigo{background:#ecebfc;color:#3f3dae}
.tone-purple{background:#f5e9fb;color:#8532ab}
.tone-orange{background:#fff1df;color:#a35200}
.tone-green{background:#e3f6e8;color:#1d7a36}
.tone-red{background:#ffe8e6;color:#c4261d}
.sales-empty{padding:56px 16px;text-align:center;color:var(--muted)}
.sales-error{color:#d70015;font-size:14px}
@media (max-width:760px){
.sales-filters{grid-template-columns:repeat(2,minmax(0,1fr))}
.sales-filter-search,.sales-clear{grid-column:1/-1}
.lrow{grid-template-columns:44px minmax(0,1fr) auto 12px;gap:12px;padding:12px 14px}
.ldate,.lmeet,.lhead{display:none!important}
.lsub{display:block}
}
@media (max-width:460px){.sales-head{flex-direction:column;align-items:stretch}.sales-filters{grid-template-columns:minmax(0,1fr)}}
.lead-overlay{position:fixed;inset:0;z-index:80;display:flex;overflow-y:auto;padding:16px;background:rgba(15,23,42,.38);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px)}
.lead-card{margin:auto;width:100%;max-width:576px;padding:24px;background:#fff;color:#0b1220;border-radius:24px;box-shadow:0 30px 70px -20px rgba(0,0,0,.4)}
.lead-head{display:flex;justify-content:space-between;gap:12px;margin-bottom:24px}
.lead-kicker{margin:0;font-size:12px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#7b8cab}
.lead-card h2{margin:4px 0;font-size:20px;font-weight:700}
.lead-sub{margin:0;font-size:13px;color:#4a6085}
.lead-close{flex:none;align-self:flex-start;width:36px;height:36px;border:0;border-radius:50%;background:none;color:#33496b;font-size:26px;line-height:1}
.lead-close:hover{background:#f1f5f9}
.lead-card input,.lead-card select,.lead-card textarea{width:100%;height:44px;padding:0 12px;border:1px solid #e2e8f0;border-radius:14px;background:#fff;color:#0b1220;font:inherit;font-size:14px;outline:none}
.lead-card textarea{height:auto;min-height:106px;padding:12px;resize:vertical}
.lead-card input:focus,.lead-card select:focus,.lead-card textarea:focus{border-color:#8a9bbd}
.lead-card input:disabled{background:#f1f5f9;color:#94a3b8}
.lead-stack{display:flex;flex-direction:column;gap:16px}
.lead-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px 12px}
.lead-grid label{display:flex;flex-direction:column;gap:6px;font-size:12px;font-weight:600;color:#33496b}
.lead-req{color:#e5383b}
.lead-submit{height:44px;border:0;border-radius:14px;background:#02061a;color:#fff;font-size:14px!important;font-weight:600!important}
.lead-submit:disabled{opacity:.55;cursor:default}
.lead-card .sales-error{margin:0}
.lead-actions{display:flex;gap:10px;margin-top:20px}
.lead-actions button{flex:1;padding:0 12px}
.lead-later{height:44px;border:1px solid #e2e8f0;border-radius:14px;background:#fff;color:#0b1220;font-weight:600!important;font-size:14px!important}
.lead-danger{background:#fff;color:#d70015;border:1px solid #ffd3d0}
.lead-danger-solid{background:#d70015}
.dhead{display:flex;align-items:center;gap:14px;margin-bottom:18px}
.dhead .lavatar{flex:none;width:52px;height:52px;font-size:22px}
.dhead h2{margin:0;overflow-wrap:anywhere}
.dlist{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 20px;margin:0;padding:6px 16px;background:#f6f7fb;border-radius:16px}
.dlist div{padding:11px 0;border-bottom:.5px solid #e3e7ef;min-width:0}
.dlist div:nth-last-child(-n+2){border-bottom:0}
.dlist dt{font-size:12px;color:#6b7a99}
.dlist dd{margin:3px 0 0;font-size:14px;font-weight:600;overflow-wrap:anywhere}
.dlist a{color:#007aff;text-decoration:none}
.dsum{margin:14px 0 0;padding:14px 16px;background:#f6f7fb;border-radius:16px;font-size:14px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere}
.dfoot{margin:14px 0 0;font-size:12px;color:#7b8cab}
.dnote{margin:16px 0 0;font-size:14px;color:#d70015}
@media (max-width:520px){.lead-grid,.dlist{grid-template-columns:minmax(0,1fr)}.dlist div:nth-last-child(-n+2){border-bottom:.5px solid #e3e7ef}.dlist div:last-child{border-bottom:0}.lead-card{padding:18px}}
`;

/* ---------------- TARGETS + DASHBOARD ----------------
   salesTargets/{YYYY-MM}_{uid} = number of leads to generate per pitch.
   Achieved = leads that person created, dated in that month, with that pitch. */
const thisMonth = () => todayKey().slice(0, 7);
const prevMonth = (m) => {
  const [y, mo] = m.split("-").map(Number);
  return new Date(y, mo - 2, 1).toLocaleDateString("en-CA").slice(0, 7);
};
const inMonth = (r, m) => String(r.date || "").startsWith(m);
const isOpen = (r) => !String(r.dealStage).startsWith("Closed");
const pct = (done, goal) => (goal ? Math.round((done / goal) * 100) : 0);

// Overall % caps each pitch at its target, so extra leads in one pitch don't hide a gap in another.
function progress(targets, rows, uid, month) {
  const mine = rows.filter((r) => r.createdBy === uid && inMonth(r, month));
  const list = PITCHES.map((p) => ({
    pitch: p,
    goal: Number(targets?.[p]) || 0,
    done: mine.filter((r) => pitchOf(r.pitch) === p).length,
  }));
  const goal = list.reduce((n, x) => n + x.goal, 0);
  const done = list.reduce((n, x) => n + Math.min(x.done, x.goal), 0);
  return { list, goal, done, percent: pct(done, goal) };
}

function Bar({ value }) {
  return (
    <span className="d-bar">
      <span style={{ width: `${Math.min(value, 100)}%`, background: value >= 100 ? "#34c759" : "#007aff" }} />
    </span>
  );
}

function PitchLines({ list }) {
  return list.map((x) => (
    <div className="d-line" key={x.pitch}>
      <span>{x.pitch}</span>
      <Bar value={pct(x.done, x.goal)} />
      <b>{x.done} / {x.goal}</b>
      <em>{x.goal ? `${pct(x.done, x.goal)}%` : "No target"}</em>
    </div>
  ));
}

function MonthInput({ value, onChange }) {
  return (
    <input className="d-month" type="month" aria-label="Target month" value={value}
      onChange={(e) => e.target.value && onChange(e.target.value)} />
  );
}

function MyTargets({ db, uid, rows }) {
  const [month, setMonth] = useState(thisMonth);
  const [targets, setTargets] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    setTargets(null);
    setError("");
    return onSnapshot(
      doc(db, "salesTargets", `${month}_${uid}`),
      (snap) => setTargets(snap.data()?.targets || {}),
      (e) => setError(`Couldn't load your targets (${e.code}).`)
    );
  }, [db, uid, month]);

  const p = progress(targets, rows, uid, month);
  const loading = !error && targets === null;
  const assigned = !error && p.goal > 0;
  const complete = assigned && p.done >= p.goal;
  const left = p.goal - p.done;
  const percent = assigned ? p.percent : 0;
  const ring = 2 * Math.PI * 52;
  const status = error ? "Unavailable" : loading ? "Loading" : !assigned ? "Not assigned" : complete ? "Completed" : "In progress";

  return (
    <section className="my-card" aria-label="My lead targets">
      <div className="my-head">
        <div className="my-name">
          <i />
          <h3>My target</h3>
          <span className="my-badge">{status}</span>
        </div>
        <MonthInput value={month} onChange={setMonth} />
      </div>

      {error && <p className="my-note" role="alert">{error}</p>}
      {loading && <p className="my-note">Loading your targets…</p>}
      {!error && targets && !p.goal && <p className="my-note">No targets assigned for this month yet.</p>}

      {assigned && (
        <>
          <div className="my-body">
            <div className="my-ring">
              <svg viewBox="0 0 120 120" aria-hidden="true">
                <circle cx="60" cy="60" r="52" />
                {percent > 0 && (
                  <circle className="my-arc" cx="60" cy="60" r="52"
                    strokeDasharray={`${(Math.min(percent, 100) / 100) * ring} ${ring}`} />
                )}
              </svg>
              <div><b>{percent}%</b><span>Complete</span></div>
            </div>

            <div className="my-total">
              <span className="my-label">Leads completed</span>
              <p><b>{p.done}</b> / {p.goal} target</p>
              <span className="my-track"><span style={{ width: `${Math.min(percent, 100)}%` }} /></span>
              <div className="my-foot">
                <span>{complete ? "✓ Target completed" : `${left} ${left === 1 ? "lead" : "leads"} to go`}</span>
                <span>Given by CEO: {p.goal}</span>
              </div>
            </div>
          </div>

          <div className="my-pitches">
            {p.list.map((x) => (
              <div className={x.goal ? "my-pitch" : "my-pitch off"} key={x.pitch}>
                <span className="my-label">{x.pitch}</span>
                <p><b>{x.done}</b> / {x.goal}</p>
                <span className="my-track"><span style={{ width: `${Math.min(pct(x.done, x.goal), 100)}%` }} /></span>
                <small>{x.goal ? `${pct(x.done, x.goal)}%` : "No target"}</small>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

const dayKey = (d) => d.toLocaleDateString("en-CA");
const parseDay = (key) => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
};
const monthGrid = (month) => {
  const [y, mo] = month.split("-").map(Number);
  const first = new Date(y, mo - 1, 1).getDay();
  const cells = Math.ceil((first + new Date(y, mo, 0).getDate()) / 7) * 7;
  return Array.from({ length: cells }, (_, i) => dayKey(new Date(y, mo - 1, i - first + 1)));
};
const clock = (time) => {
  const [h, m] = time.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};
const WEEK = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const KINDS = ["In person", "Online"];
const kindClass = (kind) => (kind === "Online" ? "online" : "person");

function MeetingCalendar({ rows, month, onMonth, onOpen }) {
  const [picked, setPicked] = useState(null);
  const [hidden, setHidden] = useState([]);
  const [find, setFind] = useState("");

  const today = todayKey();
  const selected = picked && picked.startsWith(month) ? picked : null;
  const select = (key) => {
    setPicked(key);
    if (!key.startsWith(month)) onMonth(key.slice(0, 7));
  };
  const shiftMonth = (n) => {
    const [y, mo] = month.split("-").map(Number);
    setPicked(null);
    onMonth(dayKey(new Date(y, mo - 1 + n, 1)).slice(0, 7));
  };

  const term = find.trim().toLowerCase();
  const meetings = rows
    .filter((r) => r.meetingType && r.meetingDate && !hidden.includes(r.meetingType)
      && (!term || `${r.account} ${r.name || ""} ${r.createdByName || ""}`.toLowerCase().includes(term)))
    .sort((a, b) => String(a.meetingTime || "").localeCompare(String(b.meetingTime || "")));
  const on = (key) => meetings.filter((r) => r.meetingDate === key);

  // Only the times that have a meeting on the picked date.
  const dayList = selected ? on(selected) : [];
  const slots = [...new Set(dayList.map((r) => r.meetingTime || ""))];

  const card = (r) => (
    <button type="button" className={`mc-card ${kindClass(r.meetingType)}`} key={r.id} onClick={() => onOpen(r.id)}>
      <span className="mc-top">
        <span className="mc-tag"><i />{r.meetingType}</span>
        <small>{r.meetingTime ? clock(r.meetingTime) : "No time"}</small>
      </span>
      <span className="mc-body">
        <b>{r.account}</b>
        <span className="mc-text">{r.summary || r.name || "No notes added."}</span>
        <span className="mc-team">
          <span>{r.createdByName || "Unknown"}</span>
          <em>{(r.createdByName || "?").charAt(0).toUpperCase()}</em>
        </span>
      </span>
    </button>
  );

  return (
    <section className="mc d-gap">
      <aside className="mc-side">
        <div className="mc-nav">
          <button type="button" aria-label="Previous month" onClick={() => shiftMonth(-1)}>‹</button>
          <b>{parseDay(`${month}-01`).toLocaleDateString("en-IN", { month: "long", year: "numeric" })}</b>
          <button type="button" aria-label="Next month" onClick={() => shiftMonth(1)}>›</button>
        </div>
        <div className="mc-mini">
          {WEEK.map((d) => <span key={d}>{d}</span>)}
          {monthGrid(month).map((key) => (
            <button type="button" key={key} aria-label={showDate(key)} onClick={() => select(key)}
              className={[key === selected && "sel", !key.startsWith(month) && "out", on(key).length && "has"].filter(Boolean).join(" ")}>
              {Number(key.slice(8))}
            </button>
          ))}
        </div>
        <h4>Meeting type</h4>
        {KINDS.map((k) => (
          <label className={`mc-check ${kindClass(k)}`} key={k}>
            <input type="checkbox" checked={!hidden.includes(k)}
              onChange={() => setHidden(hidden.includes(k) ? hidden.filter((x) => x !== k) : [...hidden, k])} />
            <i />{k}
          </label>
        ))}
      </aside>

      <div className="mc-main">
        <div className="mc-bar">
          {selected ? (
            <div className="mc-title">
              <button type="button" className="d-set" onClick={() => setPicked(null)}>‹ Back to calendar</button>
              <b>{parseDay(selected).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</b>
            </div>
          ) : (
            <b>Select a date to see its meetings</b>
          )}
          <input type="search" placeholder="Search meetings" aria-label="Search meetings" value={find} onChange={(e) => setFind(e.target.value)} />
        </div>

        {selected ? (
          <div className="mc-slots">
            {slots.map((time) => (
              <div className="mc-slot" key={time}>
                <span className="mc-when">{time ? clock(time) : "No time"}</span>
                <div>{dayList.filter((r) => (r.meetingTime || "") === time).map(card)}</div>
              </div>
            ))}
            {!slots.length && <p className="sales-empty">No meetings on this date.</p>}
          </div>
        ) : (
          <div className="mc-scroll">
            <div className="cal">
              {WEEK.map((d) => <div className="cal-week" key={d}>{d}</div>)}
              {monthGrid(month).map((key) => (
                <button type="button" key={key} onClick={() => select(key)}
                  className={key.startsWith(month) ? "cal-day" : "cal-day out"}>
                  <span className={key === today ? "cal-num today" : "cal-num"}>{Number(key.slice(8))}</span>
                  {on(key).map((r) => (
                    <span className={`cal-item ${kindClass(r.meetingType)}`} key={r.id}>
                      <small>{r.meetingTime ? clock(r.meetingTime) : r.meetingType}</small>
                      <b>{r.account}</b>
                    </span>
                  ))}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function CeoDashboard({ db, uid, rows, onOpen }) {
  const [month, setMonth] = useState(thisMonth);
  const [team, setTeam] = useState([]);
  const [targets, setTargets] = useState({});
  const [edit, setEdit] = useState(null); // { member, values }
  const [showCalendar, setShowCalendar] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => onSnapshot(
    query(collection(db, "users"), where("department", "==", "Sales")),
    (snap) => setTeam(
      snap.docs.map((d) => ({ id: d.id, ...d.data() }))
        .filter((u) => u.isActive === true && u.role !== "CEO")
        .sort((a, b) => String(a.name).localeCompare(String(b.name)))
    ),
    (e) => setError(`Couldn't load the sales team (${e.code}).`)
  ), [db]);

  useEffect(() => {
    setTargets({});
    return onSnapshot(
      query(collection(db, "salesTargets"), where("month", "==", month)),
      (snap) => setTargets(Object.fromEntries(snap.docs.map((d) => [d.data().userId, d.data().targets]))),
      (e) => setError(`Couldn't load targets (${e.code}). Check that the salesTargets rule is published.`)
    );
  }, [db, month]);

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      await setDoc(doc(db, "salesTargets", `${month}_${edit.member.id}`), {
        userId: edit.member.id,
        userName: edit.member.name || "Team member",
        month,
        targets: Object.fromEntries(PITCHES.map((p) => [p, Math.max(0, Math.floor(Number(edit.values[p]) || 0))])),
        updatedBy: uid,
        updatedAt: serverTimestamp(),
      });
      setEdit(null);
    } catch (err) {
      setError(`Couldn't save the target (${err.code || err.message}).`);
    } finally {
      setSaving(false);
    }
  };

  const members = team.map((m) => ({ ...m, p: progress(targets[m.id], rows, m.id, month) }));
  const pitches = PITCHES.map((pitch, i) => ({
    pitch,
    goal: members.reduce((n, m) => n + m.p.list[i].goal, 0),
    done: members.reduce((n, m) => n + m.p.list[i].done, 0),
  }));

  const added = rows.filter((r) => inMonth(r, month));
  const before = rows.filter((r) => inMonth(r, prevMonth(month)));
  const won = rows.filter((r) => r.dealStage === "Closed won").length;
  const stats = [
    ["Leads this month", added.length, `${added.length - before.length >= 0 ? "+" : ""}${added.length - before.length} vs last month`],
    ["Open deals", rows.filter(isOpen).length, "All open leads"],
    ["Closed won", won, "All time"],
    ["Conversion rate", `${pct(won, rows.length)}%`, "Won out of all leads"],
  ];

  // Cumulative leads by day of the selected month.
  const [y, mo] = month.split("-").map(Number);
  const days = new Date(y, mo, 0).getDate();
  const series = Array.from({ length: days }, (_, i) =>
    added.filter((r) => Number(String(r.date).slice(8)) <= i + 1).length);
  const peak = Math.max(1, ...series);
  const points = series.map((v, i) => `${(i / (days - 1)) * 300},${110 - (v / peak) * 100}`).join(" ");

  const activity = [...rows]
    .sort((a, b) => (b.updatedAt?.toMillis?.() || 0) - (a.updatedAt?.toMillis?.() || 0))
    .slice(0, 5);
  const followUps = rows
    .filter((r) => r.reschedule === "Yes" && r.rescheduleDate >= todayKey() && isOpen(r))
    .sort((a, b) => a.rescheduleDate.localeCompare(b.rescheduleDate))
    .slice(0, 5);

  const item = (r, sub) => (
    <button type="button" className="d-item" key={r.id} onClick={() => onOpen(r.id)}>
      <span className={`lavatar tone-${TONES[r.dealStage] || "gray"}`}>{initial(r)}</span>
      <span><b>{r.account}</b><small>{sub}</small></span>
    </button>
  );

  return (
    <div className="d-gap">
      <div className="d-title">
        <h1>Sales dashboard</h1>
        <div className="d-actions">
          <MonthInput value={month} onChange={setMonth} />
          <button type="button" className="d-set" aria-expanded={showCalendar}
            onClick={() => setShowCalendar((v) => !v)}>
            {showCalendar ? "Hide meetings calendar" : "Meetings calendar"}
          </button>
        </div>
      </div>
      {error && !edit && <p className="sales-error" role="alert">{error}</p>}

      {showCalendar && <MeetingCalendar rows={rows} month={month} onMonth={setMonth} onOpen={onOpen} />}

      <div className="d-grid d-4">
        {stats.map(([label, value, note]) => (
          <section className="d-card" key={label}>
            <span className="d-muted">{label}</span>
            <p className="d-big">{value}</p>
            <span className="d-muted">{note}</span>
          </section>
        ))}
      </div>

      <div className="d-grid d-2">
        <section className="d-card">
          <div className="d-title"><h3>Sales pipeline</h3></div>
          <div className="d-pipe">
            {STAGES.slice(0, 6).map((s, i) => (
              <div key={s}>
                <i style={{ background: ["#0a66e8", "#06a6d6", "#4edbc4", "#ffcc57", "#c9aefc", "#34c759"][i] }} />
                <span>{s}</span>
                <b>{rows.filter((r) => r.dealStage === s).length}</b>
              </div>
            ))}
          </div>
        </section>
        <section className="d-card">
          <div className="d-title"><h3>Recent activity</h3></div>
          {activity.map((r) => item(r, `${r.dealStage || "No stage"}, by ${r.updatedByName || "unknown"}`))}
          {!activity.length && <p className="d-muted">No activity yet.</p>}
        </section>
      </div>

      <section className="d-card d-gap">
        <div className="d-title"><h3>Lead targets by pitch</h3></div>
        <PitchLines list={pitches} />
      </section>

      <section className="d-card d-gap">
        <div className="d-title"><h3>Team performance</h3></div>
        {members.map((m) => (
          <details className="d-member" key={m.id}>
            <summary>
              <span>{m.name}</span>
              <Bar value={m.p.percent} />
              <b>{m.p.done} / {m.p.goal}</b>
              <em>{m.p.goal ? `${m.p.percent}%` : "No target"}</em>
              <button type="button" className="d-set" onClick={(e) => {
                e.preventDefault();
                setError("");
                setEdit({ member: m, values: { ...targets[m.id] } });
              }}>Set target</button>
            </summary>
            <PitchLines list={m.p.list} />
          </details>
        ))}
        {!members.length && <p className="d-muted">No active Sales employees found.</p>}
      </section>

      <div className="d-grid d-2">
        <section className="d-card">
          <div className="d-title"><h3>Leads over the month</h3><span className="d-muted">{added.length} total</span></div>
          <svg viewBox="0 0 300 115" preserveAspectRatio="none" className="d-chart" role="img" aria-label={`${added.length} leads this month`}>
            <polygon points={`0,110 ${points} 300,110`} fill="rgba(0,122,255,.12)" />
            <polyline points={points} fill="none" stroke="#007aff" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          </svg>
        </section>
        <section className="d-card">
          <div className="d-title"><h3>Upcoming follow-ups</h3></div>
          {followUps.map((r) => item(r, showDate(r.rescheduleDate)))}
          {!followUps.length && <p className="d-muted">Nothing scheduled.</p>}
        </section>
      </div>

      {edit && createPortal(
        <div className="lead-overlay">
          <form className="lead-card" onSubmit={save} role="dialog" aria-modal="true">
            <div className="lead-head">
              <div>
                <h2>Target for {edit.member.name}</h2>
                <p className="lead-sub">Number of leads to generate in {month}, per pitch.</p>
              </div>
              <button type="button" className="lead-close" aria-label="Close" onClick={() => setEdit(null)}>×</button>
            </div>
            <div className="lead-grid">
              {PITCHES.map((p) => (
                <label key={p}>{p}
                  <input type="number" min="0" max="10000" step="1" value={edit.values[p] ?? ""}
                    onChange={(e) => setEdit({ ...edit, values: { ...edit.values, [p]: e.target.value } })} />
                </label>
              ))}
            </div>
            {error && <p className="sales-error" role="alert">{error}</p>}
            <div className="lead-actions"><button className="lead-submit" disabled={saving}>{saving ? "Saving…" : "Save target"}</button></div>
          </form>
        </div>,
        document.body
      )}
    </div>
  );
}

const dashCss = `
.sales-wrap.wide{max-width:1200px}
.d-gap{margin-bottom:16px}
.d-grid{display:grid;gap:16px;margin-bottom:16px}
.d-4{grid-template-columns:repeat(4,minmax(0,1fr))}
.d-2{grid-template-columns:minmax(0,3fr) minmax(0,2fr)}
.d-card{min-width:0;padding:18px;background:var(--card);border-radius:18px;box-shadow:0 10px 30px -22px rgba(0,0,0,.3)}
.d-title{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px}
.d-title h3{margin:0;font-size:17px}
.d-month{height:36px;padding:0 10px;border:0;border-radius:10px;background:var(--fill);font:inherit}
.d-muted{color:var(--muted);font-size:13px}
.d-big{margin:6px 0;font-size:30px;font-weight:700}
.d-big small{font-size:14px;font-weight:500;color:var(--muted)}
.d-pipe{display:grid;grid-template-columns:repeat(6,minmax(70px,1fr));overflow-x:auto}
.d-pipe div{display:flex;flex-direction:column;gap:6px;font-size:12px;color:var(--muted)}
.d-pipe i{height:28px;margin-right:-6px;clip-path:polygon(0 0,86% 0,100% 50%,86% 100%,0 100%,12% 50%)}
.d-pipe b{font-size:22px;color:var(--text)}
.d-line,.d-member summary{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(40px,2fr) 70px 76px;align-items:center;gap:12px;padding:8px 0;font-size:14px}
.d-line em,.d-member em{font-style:normal;color:var(--muted);text-align:right}
.d-member{border-bottom:.5px solid var(--line)}
.d-member summary{grid-template-columns:minmax(0,1.4fr) minmax(40px,2fr) 70px 76px auto;cursor:pointer;font-weight:600}
.d-member .d-line{padding-left:16px;font-size:13px}
.d-bar{display:block;height:8px;border-radius:9px;background:var(--fill);overflow:hidden}
.d-bar span{display:block;height:100%}
.d-set{height:32px;padding:0 12px;border:0;border-radius:999px;background:#e5f1ff;color:#0062cc;font-weight:600!important}
.d-item{display:flex;align-items:center;gap:10px;width:100%;padding:7px 0;border:0;background:none;text-align:left;color:inherit}
.d-item .lavatar{flex:none;width:34px;height:34px;font-size:14px}
.d-item b,.d-item small{display:block;font-size:13px}
.d-item small{color:var(--muted)}
.d-chart{width:100%;height:160px}
@media (max-width:860px){.d-4{grid-template-columns:repeat(2,minmax(0,1fr))}.d-2{grid-template-columns:minmax(0,1fr)}}
@media (max-width:560px){.d-line,.d-member summary{grid-template-columns:minmax(0,1fr) auto auto;gap:8px}.d-line .d-bar,.d-member summary .d-bar{display:none}.d-set{grid-column:1/-1}}
.my-card{margin-bottom:24px;padding:22px 24px;border:1px solid #e8ecf4;border-radius:18px;background:#fff;color:#0b1220;color-scheme:light;box-shadow:0 10px 30px -22px rgba(15,40,90,.35)}
.my-head,.my-name,.my-foot{display:flex;align-items:center;gap:10px}
.my-head,.my-foot{flex-wrap:wrap;justify-content:space-between}
.my-name i{width:7px;height:7px;border-radius:50%;background:#0a66e8}
.my-name h3{margin:0;font-size:15px}
.my-badge{padding:3px 10px;border-radius:999px;background:#e5f0ff;color:#0a66e8;font-size:12px;font-weight:600}
.my-card .d-month{background:#f3f6fb;color:#0b1220}
.my-note{margin:18px 0 4px;font-size:14px;color:#5b6785}
.my-body{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;gap:28px;margin-top:20px}
.my-ring{position:relative;width:126px;height:126px;display:grid;place-items:center;text-align:center}
.my-ring svg{position:absolute;inset:0;width:100%;height:100%;transform:rotate(-90deg)}
.my-ring circle{fill:none;stroke:#e9edf5;stroke-width:10}
.my-ring .my-arc{stroke:#0a66e8;stroke-linecap:round}
.my-ring div{position:relative}
.my-ring b{display:block;font-size:24px}
.my-ring div span,.my-label{font-size:12px;color:#6b7690}
.my-total{min-width:0;padding-left:28px;border-left:1px solid #e8ecf4}
.my-total p{margin:6px 0 16px;font-size:14px;color:#6b7690}
.my-total p b{font-size:28px;color:#0b1220}
.my-track{display:block;height:6px;border-radius:9px;background:#e9edf5;overflow:hidden}
.my-track span{display:block;height:100%;border-radius:9px;background:var(--c,#0a66e8)}
.my-foot{margin-top:14px;font-size:13px;color:#3b4663}
.my-pitches{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-top:22px}
.my-pitch{min-width:0;padding:12px 14px;border:1px solid #e8ecf4;border-top:3px solid var(--c);border-radius:14px;background:#fff}
.my-pitch p{margin:4px 0 8px;font-size:13px;color:#6b7690}
.my-pitch p b{font-size:20px;color:#0b1220}
.my-pitch small{display:block;margin-top:6px;font-size:12px;color:#6b7690}
.my-pitch:nth-child(1){--c:#0a66e8}
.my-pitch:nth-child(2){--c:#06a6d6}
.my-pitch:nth-child(3){--c:#2fc9ac}
.my-pitch:nth-child(4){--c:#f5b52e}
.my-pitch:nth-child(5){--c:#a47cf3}
.my-pitch:nth-child(6){--c:#34c759}
.my-pitch.off{opacity:.6}
@media (max-width:600px){.my-card{padding:18px}.my-body{grid-template-columns:minmax(0,1fr);justify-items:center;gap:18px}.my-total{width:100%;padding:16px 0 0;border-left:0;border-top:1px solid #e8ecf4}.my-pitches{grid-template-columns:repeat(2,minmax(0,1fr))}}
.d-actions{display:flex;flex-direction:column;align-items:flex-end;gap:8px}
.mc{display:grid;grid-template-columns:250px minmax(0,1fr);overflow:hidden;background:#fff;border:1px solid #ececef;border-radius:20px}
.mc-side{padding:16px;border-right:1px solid #ececef;background:#fafafa}
.mc-side h4{margin:20px 0 8px;font-size:13px}
.mc-nav{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;font-size:14px}
.mc-nav button{width:30px;height:30px;border:1px solid #e6e6ea;border-radius:9px;background:#fff}
.mc-mini{display:grid;grid-template-columns:repeat(7,1fr);justify-items:center;gap:4px 0;font-size:11px;color:var(--muted)}
.mc-mini button{position:relative;width:30px;height:30px;padding:0;border:0;border-radius:50%;background:none;font-size:12px!important;color:#111}
.mc-mini button.out{color:#c3c3c8}
.mc-mini button.has::after{content:"";position:absolute;bottom:3px;left:13px;width:4px;height:4px;border-radius:50%;background:#0a66e8}
.mc-mini button.sel{background:#111;color:#fff}
.mc-check{display:flex;align-items:center;gap:8px;margin-bottom:6px;padding:9px 10px;border-radius:10px;background:#fff;font-size:13px}
.mc i{width:8px;height:8px;border-radius:50%}
.mc .online i{background:#1f9d57}
.mc .person i{background:#8b5cf6}
.mc-main{min-width:0}
.mc-bar{display:flex;align-items:center;flex-wrap:wrap;justify-content:space-between;gap:10px;padding:12px;border-bottom:1px solid #ececef}
.mc-tabs{display:flex;padding:3px;border-radius:12px;background:#f5f5f7}
.mc-tabs button{min-width:76px;height:32px;border:0;border-radius:10px;background:none;font-size:13px!important;color:#111}
.mc-tabs button.on{background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.12);font-weight:600!important}
.mc-bar input{height:38px;padding:0 12px;border:1px solid #e6e6ea;border-radius:12px;font:inherit;font-size:14px}
.mc-title{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
.mc-scroll{overflow-x:auto}
.mc-slots{padding:6px 16px 16px}
.mc-slot{display:grid;grid-template-columns:80px minmax(0,1fr);gap:12px;padding:12px 0;border-bottom:1px solid #ececef}
.mc-slot:last-child{border-bottom:0}
.mc-slot>div{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px}
.mc-when{padding-top:8px;font-size:13px;font-weight:600}
.mc-card{display:flex;flex-direction:column;width:100%;padding:0;overflow:hidden;border:1px solid;border-radius:14px;text-align:left;color:#111}
.mc-card.online{border-color:#d5ecde;background:#eef8f2}
.mc-card.person{border-color:#e5d9f8;background:#f3eefd}
.mc-top{display:flex;justify-content:space-between;align-items:center;gap:6px;padding:7px 8px}
.online .mc-top{background:#d3eddd}
.person .mc-top{background:#dfd0f7}
.mc-top small{font-size:11px;font-weight:600}
.mc-tag{display:flex;align-items:center;gap:5px;padding:2px 8px;border-radius:8px;background:#fff;font-size:12px;font-weight:600}
.mc-body{display:flex;flex-direction:column;gap:4px;min-height:0;padding:8px 10px}
.mc-body b{overflow:hidden;font-size:13px;text-overflow:ellipsis;white-space:nowrap}
.mc-text{display:-webkit-box;overflow:hidden;font-size:12px;font-weight:400;line-height:1.4;color:#63636b;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.mc-team{display:flex;justify-content:space-between;align-items:center;gap:6px;margin-top:4px;padding-top:6px;border-top:1px solid rgba(0,0,0,.07);font-size:12px}
.mc-team em{display:grid;place-items:center;flex:none;width:24px;height:24px;border-radius:50%;background:#fff;font-style:normal;font-weight:700}
.cal{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));min-width:660px}
.cal-week,.cal-day{border-right:1px solid #ececef;border-bottom:1px solid #ececef}
.cal-week{padding:8px;font-size:12px;color:var(--muted)}
.cal-day{display:flex;flex-direction:column;align-items:stretch;min-width:0;min-height:108px;padding:6px;border-width:0 1px 1px 0;background:#fff;color:#111;text-align:left}
.cal-day:hover{background:#f7f9fc}
.cal-num{flex:none}
.cal-day.out{background:#fafafa;color:#b9bfcc}
.cal-num{display:grid;place-items:center;width:26px;height:26px;margin-bottom:4px;border-radius:50%;font-size:13px;font-weight:700}
.cal-num.today{background:#111;color:#fff}
.cal-item{display:block;margin-bottom:4px;padding:5px 7px;border:0;border-radius:9px;text-align:left;color:#111}
.cal-item.online{background:#dcf1e4}
.cal-item.person{background:#e8dcfa}
.cal-item b,.cal-item small{display:block;overflow:hidden;font-size:11px;text-overflow:ellipsis;white-space:nowrap}
@media (max-width:860px){.mc{grid-template-columns:minmax(0,1fr)}.mc-side{border-right:0;border-bottom:1px solid #ececef}}
`;

export default function Sales() {
  const db = getFirestore();
  const [user, setUser] = useState(undefined);
  const [profile, setProfile] = useState(undefined);
  const [rows, setRows] = useState(null);
  const [form, setForm] = useState(null); // null = form closed
  const [editId, setEditId] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [search, setSearch] = useState("");
  const [stage, setStage] = useState("");
  const [pitch, setPitch] = useState("");
  const [day, setDay] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [dismissed, setDismissed] = useState([]);
  const [meet, setMeet] = useState(null); // null = meeting form closed
  const [, setClock] = useState(0);

  useEffect(() => onAuthStateChanged(getAuth(), setUser), []);

  // Re-check every minute so reminders appear if the page stays open overnight.
  useEffect(() => {
    const timer = window.setInterval(() => setClock((n) => n + 1), 60000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (user === undefined) return;
    if (!user) return setProfile(null);
    return onSnapshot(
      doc(db, "users", user.uid),
      (snap) => setProfile(snap.data() || null),
      () => setProfile(null)
    );
  }, [db, user]);

  const isSales = profile?.department === "Sales";
  const isCEO = profile?.role === "CEO";
  const canView = profile?.isActive === true && (isSales || isCEO);
  // The CEO is view-only, even if listed in the Sales department.
  const canEdit = canView && isSales && !isCEO;

  useEffect(() => {
    if (!canView) return;
    return onSnapshot(
      query(collection(db, "salesLeads"), orderBy("date", "desc")),
      (snap) => {
        setLoadError("");
        setRows(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
      },
      (e) => {
        console.error("Sales leads load error:", e);
        setLoadError(`Couldn't load leads (${e.code}). Check that the new rules are published.`);
      }
    );
  }, [db, canView]);

  if (profile === undefined) return <p style={{ padding: 24 }}>Loading…</p>;
  if (!canView)
    return <p style={{ padding: 24 }}>Only the Sales team and the CEO can open this page.</p>;

  const openRow = (rows || []).find((r) => r.id === openId) || null;

  const closeDetails = () => {
    setOpenId(null);
    setConfirming(false);
    setError("");
  };

  const openForm = (row) => {
    if (!canEdit) return;
    setError("");
    setEditId(row?.id || null);
    const values = Object.fromEntries(
      FIELDS.map((f) => [f.key, row?.[f.key] || EMPTY[f.key]])
    );
    // An older value outside the list must be picked again.
    if (!STAGES.includes(values.dealStage)) values.dealStage = "";
    // Older free-text pitches are matched to the list where possible, else kept as they are.
    values.pitch = pitchOf(values.pitch) || values.pitch;
    setOpenId(null);
    setConfirming(false);
    setForm(values);
  };

  const save = async (e) => {
    e.preventDefault();
    if (!canEdit) return;
    if (!form.account.trim()) return setError("Enter an account name.");
    setSaving(true);
    setError("");
    const data = {
      ...Object.fromEntries(FIELDS.map((f) => [f.key, form[f.key].trim()])),
      rescheduleDate: form.reschedule === "Yes" ? form.rescheduleDate : "",
      meetingDate: form.meetingType ? form.meetingDate : "",
      meetingTime: form.meetingType ? form.meetingTime : "",
      meetingLink: form.meetingType === "Online" ? form.meetingLink.trim() : "",
      updatedBy: user.uid,
      updatedByName: profile.name,
      updatedAt: serverTimestamp(),
    };
    try {
      if (editId) {
        await updateDoc(doc(db, "salesLeads", editId), data);
      } else {
        await addDoc(collection(db, "salesLeads"), {
          ...data,
          createdBy: user.uid,
          createdByName: profile.name,
          createdAt: serverTimestamp(),
        });
      }
      setForm(null);
    } catch (e) {
      console.error("Sales lead save error:", e);
      setError(`Couldn't save (${e.code || e.message}). Check your access and connection, then try again.`);
    } finally {
      setSaving(false);
    }
  };

  const meetingValues = (row) => ({
    leadId: row?.id || "",
    meetingType: row?.meetingType || "In person",
    meetingDate: row?.meetingDate || "",
    meetingTime: row?.meetingTime || "",
    meetingLink: row?.meetingLink || "",
  });

  const openMeeting = (row) => {
    if (!canEdit) return;
    setError("");
    setOpenId(null);
    setConfirming(false);
    setMeet(meetingValues(row));
  };

  const writeMeeting = async (values) => {
    if (!canEdit || !meet?.leadId) return;
    setSaving(true);
    setError("");
    try {
      await updateDoc(doc(db, "salesLeads", meet.leadId), {
        ...values,
        updatedBy: user.uid,
        updatedByName: profile.name,
        updatedAt: serverTimestamp(),
      });
      setMeet(null);
    } catch (e) {
      console.error("Meeting save error:", e);
      setError(`Couldn't save the meeting (${e.code || e.message}). For an older lead, edit and save the lead once, then try again.`);
    } finally {
      setSaving(false);
    }
  };

  const saveMeeting = (e) => {
    e.preventDefault();
    writeMeeting({
      meetingType: meet.meetingType,
      meetingDate: meet.meetingDate,
      meetingTime: meet.meetingTime,
      meetingLink: meet.meetingType === "Online" ? meet.meetingLink.trim() : "",
    });
  };

  const meetLead = meet && (rows || []).find((r) => r.id === meet.leadId);
  const meetInput = (key) => ({
    value: meet[key],
    required: true,
    onChange: (e) => setMeet({ ...meet, [key]: e.target.value }),
  });

  const remove = async () => {
    if (!canEdit || !openRow) return;
    setDeleting(true);
    setError("");
    try {
      await deleteDoc(doc(db, "salesLeads", openRow.id));
      closeDetails();
    } catch (e) {
      console.error("Sales lead delete error:", e);
      setError(`Couldn't delete (${e.code || e.message}). Check that the delete rule is published.`);
      setConfirming(false);
    } finally {
      setDeleting(false);
    }
  };

  // Shared settings for every input in the pop-up.
  const inputProps = (key) => ({
    value: form[key],
    required:
      FIELDS.find((f) => f.key === key).required ||
      (key === "rescheduleDate" && form.reschedule === "Yes"),
    disabled: key === "rescheduleDate" && form.reschedule !== "Yes",
    maxLength: key === "summary" ? 3000 : 200,
    onChange: (e) => setForm({ ...form, [key]: e.target.value }),
  });

  // First open lead whose reschedule date has arrived (Sales team only).
  const due = canEdit && (rows || []).find(
    (r) =>
      r.reschedule === "Yes" &&
      r.rescheduleDate &&
      r.rescheduleDate <= todayKey() &&
      !String(r.dealStage).startsWith("Closed") &&
      !dismissed.includes(reminderKey(user.uid, r)) &&
      !wasDismissed(reminderKey(user.uid, r))
  );

  // Hides a reminder until tomorrow.
  const dismiss = (row) => {
    const key = reminderKey(user.uid, row);
    try {
      window.localStorage.setItem(key, "yes");
    } catch (e) {
      console.error("Unable to save reminder state:", e);
    }
    setDismissed((list) => [...list, key]);
  };

  const term = search.trim().toLowerCase();
  const visible = (rows || []).filter(
    (r) =>
      (!stage || r.dealStage === stage) &&
      (!pitch || pitchOf(r.pitch) === pitch) &&
      (!day || r.date === day) &&
      (!term || FIELDS.some((f) => String(r[f.key] || "").toLowerCase().includes(term)))
  );

  const filtered = search || stage || pitch || day;
  const clearFilters = () => {
    setSearch("");
    setStage("");
    setPitch("");
    setDay("");
  };

  const chip = (r) => (
    <span className={`sales-chip tone-${TONES[r.dealStage] || "gray"}`}>{r.dealStage || "No stage"}</span>
  );

  const detailValue = (key, value) => {
    if (key === "email") return <a href={`mailto:${value}`}>{value}</a>;
    if (key === "contactNumber") return <a href={`tel:${value}`}>{value}</a>;
    if (key === "website" || key === "linkedin")
      return <a href={withScheme(value)} target="_blank" rel="noreferrer">{value}</a>;
    return value;
  };

  return (
    <div className="sales">
      <style>{css + dashCss}</style>
      <div className={`sales-wrap${isCEO ? " wide" : ""}`}>
        {isCEO && <CeoDashboard db={db} uid={user.uid} rows={rows || []} onOpen={setOpenId} />}
        {canEdit && <MyTargets db={db} uid={user.uid} rows={rows || []} />}
        <div className="sales-head">
          <div>
            <h1>Sales leads</h1>
            <p className="sales-count">
              {rows === null ? "Your sales pipeline" : `${visible.length} of ${rows.length} leads`}
            </p>
          </div>
          {canEdit && (
            <div className="sales-btns">
              <button className="sales-add sales-meet" onClick={() => openMeeting(null)}>Add meeting</button>
              <button className="sales-add" onClick={() => openForm(null)}>Add lead</button>
            </div>
          )}
        </div>

        {loadError && <p className="sales-error" role="alert">{loadError}</p>}

        <div className="sales-filters">
          <label className="sales-filter-search">
            Search
            <input type="search" placeholder="Search leads" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <label>
            Deal stage
            <select className={stage ? "active" : ""} value={stage} onChange={(e) => setStage(e.target.value)}>
              <option value="">All stages</option>
              {STAGES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </label>
          <label>
            Pitch
            <select className={pitch ? "active" : ""} value={pitch} onChange={(e) => setPitch(e.target.value)}>
              <option value="">All pitches</option>
              {PITCHES.map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          </label>
          <label>
            Date
            <input type="date" value={day} onChange={(e) => setDay(e.target.value)} />
          </label>
          <button type="button" className="sales-clear" disabled={!filtered} onClick={clearFilters}>
            Clear filters
          </button>
        </div>

        <div className="sales-list">
          {visible.length > 0 && (
            <div className="lrow lhead" aria-hidden="true">
              <span />
              <span>Lead</span>
              <span className="lmeet">Meeting</span>
              <span className="ldate">Date</span>
              <span>Stage</span>
              <span />
            </div>
          )}
          {visible.map((r) => (
            <button key={r.id} type="button" className="lrow" onClick={() => setOpenId(r.id)}>
              <span className={`lavatar tone-${TONES[r.dealStage] || "gray"}`}>{initial(r)}</span>
              <span style={{ minWidth: 0 }}>
                <span className="lname">
                  {r.account}
                  {r.reschedule === "Yes" && r.rescheduleDate && (
                    <span className="lresched">Reschedule {showDate(r.rescheduleDate)}</span>
                  )}
                </span>
                <span className="lsub">{showDate(r.date)}{r.meetingType && ` · ${meetingText(r)}`}</span>
              </span>
              <span className="lmeet">
                {r.meetingType ? (
                  <><b>{r.meetingType}</b><small>{[showDate(r.meetingDate), r.meetingTime].filter(Boolean).join(", ")}</small></>
                ) : "—"}
              </span>
              <span className="ldate">{showDate(r.date)}</span>
              {chip(r)}
              <span className="lchev" aria-hidden="true">›</span>
            </button>
          ))}
          {!visible.length && (
            <p className="sales-empty">
              {rows === null
                ? loadError ? "Leads aren't available." : "Loading leads…"
                : rows.length
                  ? "No leads match these filters."
                  : canEdit ? "No leads yet. Select Add lead to create the first one." : "No leads yet."}
            </p>
          )}
        </div>

        {openRow && !form && createPortal(
          <div className="lead-overlay" onClick={closeDetails} onKeyDown={(e) => e.key === "Escape" && closeDetails()}>
            <div className="lead-card" role="dialog" aria-modal="true" aria-labelledby="detail-title" onClick={(e) => e.stopPropagation()}>
              <div className="lead-head" style={{ marginBottom: 18 }}>
                <div className="dhead" style={{ marginBottom: 0 }}>
                  <span className={`lavatar tone-${TONES[openRow.dealStage] || "gray"}`}>{initial(openRow)}</span>
                  <div style={{ minWidth: 0 }}>
                    <h2 id="detail-title">{openRow.account}</h2>
                    <p className="lead-sub">{showDate(openRow.date)} · {chip(openRow)}</p>
                  </div>
                </div>
                <button type="button" className="lead-close" aria-label="Close" onClick={closeDetails}>×</button>
              </div>

              <dl className="dlist">
                {openRow.reschedule === "Yes" && openRow.rescheduleDate && (
                  <div><dt>Reschedule date</dt><dd>{showDate(openRow.rescheduleDate)}</dd></div>
                )}
                {openRow.meetingType && (
                  <div><dt>Meeting</dt><dd>{meetingText(openRow)}</dd></div>
                )}
                {openRow.meetingType === "Online" && openRow.meetingLink && (
                  <div>
                    <dt>Meeting link</dt>
                    <dd><a href={withScheme(openRow.meetingLink)} target="_blank" rel="noreferrer">{openRow.meetingLink}</a></dd>
                  </div>
                )}
                {DETAILS.filter((k) => openRow[k]).map((k) => (
                  <div key={k}>
                    <dt>{FIELDS.find((f) => f.key === k).label}</dt>
                    <dd>{detailValue(k, openRow[k])}</dd>
                  </div>
                ))}
              </dl>
              {openRow.summary && <p className="dsum">{openRow.summary}</p>}
              <p className="dfoot">
                Last updated by {openRow.updatedByName || "unknown"}
                {openRow.updatedAt && `, ${openRow.updatedAt.toDate().toLocaleDateString("en-IN")}`}
              </p>

              {error && <p className="dnote" role="alert">{error}</p>}

              {canEdit && !confirming && (
                <div className="lead-actions">
                  <button type="button" className="lead-later" onClick={() => openMeeting(openRow)}>
                    {openRow.meetingType ? "Update meeting" : "Add meeting"}
                  </button>
                  <button type="button" className="lead-later lead-danger" onClick={() => setConfirming(true)}>Delete</button>
                  <button type="button" className="lead-submit" onClick={() => openForm(openRow)}>Edit lead</button>
                </div>
              )}
              {canEdit && confirming && (
                <>
                  <p className="dnote">Delete this lead permanently? This can't be undone.</p>
                  <div className="lead-actions" style={{ marginTop: 12 }}>
                    <button type="button" className="lead-later" onClick={() => setConfirming(false)}>Cancel</button>
                    <button type="button" className="lead-submit lead-danger-solid" disabled={deleting} onClick={remove}>
                      {deleting ? "Deleting…" : "Yes, delete"}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>,
          document.body
        )}

        {form && canEdit && createPortal(
          <div className="lead-overlay" onKeyDown={(e) => e.key === "Escape" && setForm(null)}>
            <div className="lead-card" role="dialog" aria-modal="true" aria-labelledby="lead-title">
              <div className="lead-head">
                <div>
                  <p className="lead-kicker">Sales pipeline</p>
                  <h2 id="lead-title">{editId ? "Edit lead" : "Add a lead"}</h2>
                  <p className="lead-sub">Account, contact, deal stage and next steps.</p>
                </div>
                <button type="button" className="lead-close" aria-label="Close" onClick={() => setForm(null)}>×</button>
              </div>

              <form className="lead-stack" onSubmit={save}>
                <input autoFocus placeholder="Account name" aria-label="Account" {...inputProps("account")} />
                <textarea placeholder="What was discussed and what happens next?" aria-label="Summary" {...inputProps("summary")} />

                <div className="lead-grid">
                  {GRID.map((key) => {
                    const f = FIELDS.find((x) => x.key === key);
                    return (
                      <label key={key}>
                        <span>{f.label} {f.required && <span className="lead-req">*</span>}</span>
                        {f.type === "select" ? (
                          <select {...inputProps(key)}>
                            <option value="">{f.empty}</option>
                            {[
                              ...(f.options || STAGES),
                              ...(form[key] && !(f.options || STAGES).includes(form[key]) ? [form[key]] : []),
                            ].map((s) => <option key={s} value={s}>{s}</option>)}
                          </select>
                        ) : (
                          <input type={f.type || "text"} {...inputProps(key)} />
                        )}
                      </label>
                    );
                  })}
                </div>

                {error && <p className="sales-error" role="alert">{error}</p>}
                <button className="lead-submit" disabled={saving}>
                  {saving ? "Saving…" : editId ? "Save changes" : "Save lead"}
                </button>
              </form>
            </div>
          </div>,
          document.body
        )}

        {meet && canEdit && createPortal(
          <div className="lead-overlay" onKeyDown={(e) => e.key === "Escape" && setMeet(null)}>
            <form className="lead-card" onSubmit={saveMeeting} role="dialog" aria-modal="true" aria-labelledby="meet-title">
              <div className="lead-head">
                <div>
                  <h2 id="meet-title">{meetLead?.meetingType ? "Update meeting" : "Add meeting"}</h2>
                  <p className="lead-sub">Choose the lead, then when and how you're meeting.</p>
                </div>
                <button type="button" className="lead-close" aria-label="Close" onClick={() => setMeet(null)}>×</button>
              </div>
              <div className="lead-grid">
                <label className="lead-wide">Lead
                  <select autoFocus required value={meet.leadId}
                    onChange={(e) => setMeet(meetingValues((rows || []).find((r) => r.id === e.target.value)))}>
                    <option value="">Select a lead</option>
                    {[...(rows || [])].sort((a, b) => String(a.account).localeCompare(String(b.account)))
                      .map((r) => <option key={r.id} value={r.id}>{r.account}</option>)}
                  </select>
                </label>
                <label className="lead-wide">Meeting type
                  <select {...meetInput("meetingType")}>
                    <option value="In person">In person</option>
                    <option value="Online">Online</option>
                  </select>
                </label>
                <label>Date<input type="date" {...meetInput("meetingDate")} /></label>
                <label>Time<input type="time" {...meetInput("meetingTime")} /></label>
                {meet.meetingType === "Online" && (
                  <label className="lead-wide">Meeting link<input maxLength={1000} {...meetInput("meetingLink")} /></label>
                )}
              </div>
              {error && <p className="sales-error" role="alert">{error}</p>}
              <div className="lead-actions">
                {meetLead?.meetingType && (
                  <button type="button" className="lead-later lead-danger" disabled={saving}
                    onClick={() => writeMeeting({ meetingType: "", meetingDate: "", meetingTime: "", meetingLink: "" })}>
                    Remove meeting
                  </button>
                )}
                <button className="lead-submit" disabled={saving}>{saving ? "Saving…" : "Save meeting"}</button>
              </div>
            </form>
          </div>,
          document.body
        )}

        {due && !form && !openRow && !meet && createPortal(
          <div className="lead-overlay">
            <div className="lead-card" role="alertdialog" aria-modal="true" aria-labelledby="reminder-title">
              <p className="lead-kicker">Rescheduled for {showDate(due.rescheduleDate)}</p>
              <h2 id="reminder-title">{due.account}</h2>
              <p className="lead-sub">{[due.dealStage, due.name, due.contactNumber, due.email].filter(Boolean).join(", ")}</p>
              {due.summary && <p className="dsum">{due.summary}</p>}
              <div className="lead-actions">
                <button type="button" className="lead-later" onClick={() => dismiss(due)}>Remind me tomorrow</button>
                <button type="button" className="lead-submit" onClick={() => { dismiss(due); openForm(due); }}>Update lead</button>
              </div>
            </div>
          </div>,
          document.body
        )}
      </div>
    </div>
  );
}