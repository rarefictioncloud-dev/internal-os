import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { getAuth, onAuthStateChanged } from "firebase/auth";
import {
  getFirestore, collection, doc, addDoc, updateDoc, deleteDoc,
  onSnapshot, query, orderBy, serverTimestamp,
} from "firebase/firestore";

const PITCHES = [
  "Media", "App dev", "Web dev", "Process automation", "Custom software", "SAP",
];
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
  { key: "summary", label: "Summary", type: "textarea" },
];

const STAGES = [
  "Qualifying", "Prospecting", "Discovery", "Proposal",
  "Negotiation", "Closed won", "Closed lost",
];
const TONES = {
  Qualifying: "gray", Prospecting: "blue", Discovery: "indigo", Proposal: "purple",
  Negotiation: "orange", "Closed won": "green", "Closed lost": "red",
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
.lrow{display:grid;grid-template-columns:44px minmax(0,1fr) 110px auto 14px;align-items:center;gap:14px;width:100%;min-height:68px;padding:12px 18px;border:0;border-bottom:.5px solid var(--line);background:none;color:inherit;text-align:left;transition:background .12s}
.lrow:last-child{border-bottom:0}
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
.ldate{display:none}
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
    values.pitch =
      PITCHES.find((p) => p.toLowerCase() === String(values.pitch).trim().toLowerCase()) ||
      values.pitch;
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
      (!pitch || r.pitch === pitch) &&
      (!day || r.date === day) &&
      (!term || FIELDS.some((f) => String(r[f.key] || "").toLowerCase().includes(term)))
  );
  const countFor = (s) => (rows || []).filter((r) => r.dealStage === s).length;
  const countPitch = (p) => (rows || []).filter((r) => r.pitch === p).length;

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
      <style>{css}</style>
      <div className="sales-wrap">
        <div className="sales-head">
          <div>
            <h1>Sales leads</h1>
            <p className="sales-count">
              {rows === null ? "Your sales pipeline" : `${visible.length} of ${rows.length} leads`}
            </p>
          </div>
          {canEdit && (
            <button className="sales-add" onClick={() => openForm(null)}>Add lead</button>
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
              <option value="">All stages ({(rows || []).length})</option>
              {STAGES.map((s) => (
                <option key={s} value={s}>{s} ({countFor(s)})</option>
              ))}
            </select>
          </label>
          <label>
            Pitch
            <select className={pitch ? "active" : ""} value={pitch} onChange={(e) => setPitch(e.target.value)}>
              <option value="">All pitches ({(rows || []).length})</option>
              {PITCHES.map((p) => (
                <option key={p} value={p}>{p} ({countPitch(p)})</option>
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
                <span className="lsub">{showDate(r.date)}</span>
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

        {due && !form && !openRow && createPortal(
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