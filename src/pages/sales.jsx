import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { getAuth, onAuthStateChanged } from "firebase/auth";
import {
  getFirestore, collection, doc, addDoc, updateDoc,
  onSnapshot, query, orderBy, serverTimestamp,
} from "firebase/firestore";

// Columns match the sales sheet, in the same order.
const FIELDS = [
  { key: "date", label: "Month", type: "date", required: true },
  { key: "account", label: "Account", required: true },
  { key: "lineOfBusiness", label: "Line of business" },
  { key: "pitch", label: "Pitch" },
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
// iOS system tint for each stage.
const TONES = {
  Qualifying: "gray", Prospecting: "blue", Discovery: "indigo", Proposal: "purple",
  Negotiation: "orange", "Closed won": "green", "Closed lost": "red",
};
const EMPTY = Object.fromEntries(FIELDS.map((f) => [f.key, ""]));

// Order of the fields below the account name and summary in the pop-up.
const GRID = [
  "date", "dealStage", "reschedule", "rescheduleDate", "name", "designation", "contactNumber", "email",
  "lineOfBusiness", "pitch", "website", "linkedin", "source",
];

const showDate = (d) => (d ? d.split("-").reverse().join("-") : "");

// Today as YYYY-MM-DD in local time.
const todayKey = () => new Date().toLocaleDateString("en-CA");
const reminderKey = (uid, r) => `sales-reminder-${uid}-${r.id}-${r.rescheduleDate}-${todayKey()}`;
const wasDismissed = (key) => {
  try {
    return window.localStorage.getItem(key) === "yes";
  } catch {
    return false;
  }
};

const css = `
.sales,.lead-overlay{--bg:#f2f2f7;--card:#fff;--text:#000;--muted:#6c6c70;--line:rgba(60,60,67,.14);--fill:rgba(118,118,128,.12);--blue:#007aff;color:var(--text);font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",sans-serif;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
.sales *,.lead-overlay *{box-sizing:border-box}
.sales{container-type:inline-size;width:100%;min-height:100%;background:var(--bg);padding:clamp(20px,3vw,36px) clamp(16px,3vw,32px) calc(48px + env(safe-area-inset-bottom))}
.sales-wrap{max-width:1680px;margin:0 auto}
.sales button,.lead-overlay button{font:inherit;cursor:pointer}
.sales button:focus-visible,.lead-overlay button:focus-visible{outline:2px solid var(--blue);outline-offset:2px}
.sales-head{display:flex;justify-content:space-between;align-items:flex-end;gap:16px;margin-bottom:20px}
.sales h1{margin:0;font-size:34px;font-weight:700;letter-spacing:-.022em;line-height:1.15}
.sales-count{margin:4px 0 0;font-size:15px;color:var(--muted)}
.sales-add{flex:none;height:44px;padding:0 20px;border:0;border-radius:999px;background:var(--blue);color:#fff;font-weight:600!important}
.sales-add:active,.sales-edit:active{opacity:.6}
.sales-filters{display:grid;grid-template-columns:minmax(0,2fr) repeat(3,minmax(0,1fr)) auto;gap:10px;align-items:end;margin-bottom:20px}
.sales-filters label{display:flex;flex-direction:column;gap:6px;min-width:0;font-size:13px;color:var(--muted)}
.sales-filters input,.sales-filters select{width:100%;min-width:0;height:40px;padding:0 12px;border:0;border-radius:11px;background:var(--fill);color:var(--text);font:inherit;font-size:16px;-webkit-appearance:none;appearance:none}
.sales-clear{height:40px;padding:0 10px;border:0;background:none;color:var(--blue)}
.sales .sales-clear:disabled{color:#aeaeb2;cursor:default}
.sales-card{background:var(--card);border-radius:14px;overflow:hidden}
.sales-scroll{overflow:auto;max-height:65vh}
.sales table{border-collapse:collapse;width:100%;font-size:15px}
.sales th,.sales td{padding:14px 16px;border-bottom:.5px solid var(--line);text-align:left;white-space:nowrap;vertical-align:middle}
.sales th{position:sticky;top:0;background:var(--card);font-size:13px;font-weight:500;color:var(--muted)}
.sales tbody tr:last-child td{border-bottom:0}
.sales tbody tr:hover td{background:#f9f9fb}
.sales td.account{font-weight:600}
.sales td.summary{white-space:normal;min-width:260px}
.sales td a{color:var(--blue);text-decoration:none}
.sales-chip{display:inline-block;padding:4px 10px;border-radius:999px;font-size:13px;font-weight:600;white-space:nowrap}
.tone-gray{background:#ececef;color:#55555a}
.tone-blue{background:#e5f1ff;color:#0062cc}
.tone-indigo{background:#ecebfc;color:#3f3dae}
.tone-purple{background:#f5e9fb;color:#8532ab}
.tone-orange{background:#fff1df;color:#a35200}
.tone-green{background:#e3f6e8;color:#1d7a36}
.tone-red{background:#ffe8e6;color:#c4261d}
.sales-edit{padding:6px 16px;border:0;border-radius:999px;background:var(--fill);color:var(--blue);font-weight:600!important}
.sales td.sales-empty{padding:56px 16px;text-align:center;white-space:normal;color:var(--muted)}
.sales-error{color:#d70015;font-size:14px}
@container (max-width:980px){
.sales-filters{grid-template-columns:repeat(2,minmax(0,1fr))}
.sales-filter-search,.sales-clear{grid-column:1/-1}
}
@container (max-width:820px){
.sales-card{background:none;border-radius:0;overflow:visible}
.sales-scroll{max-height:none;overflow:visible}
.sales table,.sales tbody{display:block}
.sales thead{display:none}
.sales tbody{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,320px),1fr));gap:16px}
.sales tr{display:flex;flex-direction:column;padding:0 0 0 16px;background:var(--card);border-radius:14px}
.sales td,.sales tbody tr:hover td{display:flex;justify-content:space-between;align-items:center;gap:16px;min-height:44px;padding:11px 16px 11px 0;background:none;white-space:normal;text-align:right;overflow-wrap:anywhere}
.sales td::before{content:attr(data-label);flex:none;color:var(--muted);text-align:left}
.sales td.blank{display:none!important}
.sales td.account{order:-1;justify-content:flex-start;font-size:20px;text-align:left}
.sales td.account::before,.sales td.actions::before,.sales td.sales-empty::before{display:none}
.sales td.summary{flex-direction:column;align-items:flex-start;gap:4px;min-width:0;text-align:left}
.sales td.actions{justify-content:center;padding-block:4px;border-bottom:0}
.sales-edit{width:100%;height:40px;background:none}
.sales tr.empty-row{grid-column:1/-1;padding:0}
.sales td.sales-empty{display:block;text-align:center;padding:44px 16px;border:0}
}
@container (max-width:460px){
.sales-head{flex-direction:column;align-items:stretch}
.sales-filters{grid-template-columns:minmax(0,1fr)}
}
.sales select,.lead-card select{-webkit-appearance:none;appearance:none;cursor:pointer;padding-right:38px!important;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' fill='none' stroke='%23007aff' stroke-width='2'%3E%3Cpath d='M1 1l5 5 5-5'/%3E%3C/svg%3E")!important;background-repeat:no-repeat!important;background-position:right 14px center!important;transition:box-shadow .15s,background-color .15s}
.sales select:hover,.lead-card select:hover{background-color:#e5f1ff}
.sales select:focus,.sales select.active,.lead-card select:focus{outline:0;background-color:#e5f1ff;box-shadow:inset 0 0 0 2px #007aff}
.sales option,.lead-card option{background:#fff;color:#000}
.lead-card input:disabled{background:#f1f5f9;color:#94a3b8}
.lead-actions{display:flex;gap:10px;margin-top:20px}
.lead-actions button{flex:1}
.lead-later{height:44px;border:1px solid #e2e8f0;border-radius:14px;background:#fff;color:#0b1220}
.lead-overlay{position:fixed;inset:0;z-index:80;display:flex;overflow-y:auto;padding:16px;background:rgba(15,23,42,.38);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px)}
.lead-card{margin:auto;width:100%;max-width:576px;padding:24px;background:#fff;color:#0b1220;border-radius:24px;box-shadow:0 30px 70px -20px rgba(0,0,0,.4)}
.lead-head{display:flex;justify-content:space-between;gap:12px;margin-bottom:24px}
.lead-kicker{margin:0;font-size:12px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#7b8cab}
.lead-card h2{margin:4px 0;font-size:20px;font-weight:700}
.lead-sub{margin:0;font-size:13px;color:#4a6085}
.lead-close{align-self:flex-start;width:36px;height:36px;border:0;border-radius:50%;background:none;color:#33496b;font-size:26px;line-height:1}
.lead-close:hover{background:#f1f5f9}
.lead-card input,.lead-card select,.lead-card textarea{width:100%;height:44px;padding:0 12px;border:1px solid #e2e8f0;border-radius:14px;background:#fff;color:#0b1220;font:inherit;font-size:14px;outline:none}
.lead-card textarea{height:auto;min-height:106px;padding:12px;resize:vertical}
.lead-card input:focus,.lead-card select:focus,.lead-card textarea:focus{border-color:#8a9bbd}
.lead-stack{display:flex;flex-direction:column;gap:16px}
.lead-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px 12px}
.lead-grid label{display:flex;flex-direction:column;gap:6px;font-size:12px;font-weight:600;color:#33496b}
.lead-req{color:#e5383b}
.lead-submit{height:44px;border:0;border-radius:14px;background:#02061a;color:#fff;font-size:14px!important;font-weight:600!important}
.lead-submit:disabled{opacity:.55;cursor:default}
.lead-card .sales-error{margin:0}
@media (max-width:520px){.lead-grid{grid-template-columns:minmax(0,1fr)}.lead-card{padding:18px}}
`;

export default function Sales() {
  const db = getFirestore();
  const [user, setUser] = useState(undefined);
  const [profile, setProfile] = useState(undefined);
  const [rows, setRows] = useState(null);
  const [form, setForm] = useState(null); // null = form closed
  const [editId, setEditId] = useState(null);
  const [search, setSearch] = useState("");
  const [stage, setStage] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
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

  const openForm = (row) => {
    if (!canEdit) return;
    setError("");
    setEditId(row?.id || null);
    const values = Object.fromEntries(
      FIELDS.map((f) => [f.key, row?.[f.key] || EMPTY[f.key]])
    );
    // An older value outside the list must be picked again.
    if (!STAGES.includes(values.dealStage)) values.dealStage = "";
    setForm(values);
  };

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

  const term = search.trim().toLowerCase();
  const visible = (rows || []).filter(
    (r) =>
      (!stage || r.dealStage === stage) &&
      (!from || r.date >= from) &&
      (!to || r.date <= to) &&
      (!term || FIELDS.some((f) => String(r[f.key] || "").toLowerCase().includes(term)))
  );
  const countFor = (s) => (rows || []).filter((r) => r.dealStage === s).length;

  const filtered = search || stage || from || to;
  const clearFilters = () => {
    setSearch("");
    setStage("");
    setFrom("");
    setTo("");
  };

  const cell = (row, key) => {
    const value = row[key] || "";
    if (key === "date" || key === "rescheduleDate") return showDate(value);
    if (key === "dealStage" && value)
      return <span className={`sales-chip tone-${TONES[value] || "gray"}`}>{value}</span>;
    if ((key === "website" || key === "linkedin") && /^https?:\/\//i.test(value))
      return <a href={value} target="_blank" rel="noreferrer">Open link</a>;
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
                            {(f.options || STAGES).map((s) => <option key={s} value={s}>{s}</option>)}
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

        {due && !form && createPortal(
          <div className="lead-overlay">
            <div className="lead-card" role="alertdialog" aria-modal="true" aria-labelledby="reminder-title">
              <p className="lead-kicker">Rescheduled for {showDate(due.rescheduleDate)}</p>
              <h2 id="reminder-title">{due.account}</h2>
              <p className="lead-sub">{[due.dealStage, due.name, due.contactNumber, due.email].filter(Boolean).join(", ")}</p>
              {due.summary && <p>{due.summary}</p>}
              <div className="lead-actions">
                <button type="button" className="lead-later" onClick={() => dismiss(due)}>Remind me tomorrow</button>
                <button type="button" className="lead-submit" onClick={() => { dismiss(due); openForm(due); }}>Update lead</button>
              </div>
            </div>
          </div>,
          document.body
        )}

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
            From date
            <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label>
            To date
            <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
          </label>
          <button type="button" className="sales-clear" disabled={!filtered} onClick={clearFilters}>
            Clear filters
          </button>
        </div>

        <div className="sales-card">
          <div className="sales-scroll">
            <table>
              <thead>
                <tr>
                  {FIELDS.map((f) => <th key={f.key}>{f.label}</th>)}
                  <th>Last updated by</th>
                  {canEdit && <th>Actions</th>}
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.id}>
                    {FIELDS.map((f) => (
                      <td key={f.key} data-label={f.label} className={`${f.key}${r[f.key] ? "" : " blank"}`}>
                        {cell(r, f.key)}
                      </td>
                    ))}
                    <td data-label="Last updated by">
                      <span>
                        {r.updatedByName}
                        {r.updatedAt && `, ${r.updatedAt.toDate().toLocaleDateString("en-IN")}`}
                      </span>
                    </td>
                    {canEdit && (
                      <td className="actions">
                        <button className="sales-edit" onClick={() => openForm(r)}>Edit</button>
                      </td>
                    )}
                  </tr>
                ))}
                {!visible.length && (
                  <tr className="empty-row">
                    <td className="sales-empty" colSpan={FIELDS.length + (canEdit ? 2 : 1)}>
                      {rows === null
                        ? loadError ? "Leads aren't available." : "Loading leads…"
                        : rows.length
                          ? "No leads match these filters."
                          : canEdit ? "No leads yet. Select Add lead to create the first one." : "No leads yet."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}