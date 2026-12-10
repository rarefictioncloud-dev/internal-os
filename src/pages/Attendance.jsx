import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  CalendarDays,
  ChevronDown,
  Clock3,
  Download,
  LogIn,
  RefreshCw,
  Search,
  Users,
  UserCheck,
  UserX,
  Timer,
  Wifi,
} from "lucide-react";
import {
  collection,
  getDocs,
  onSnapshot,
  query,
  where,
} from "firebase/firestore";
import { useAuth } from "../context/AuthContext";
import { db } from "../firebase/config";

/* ------------------------------------------------------------------ */
/* Company attendance rules (change here if the policy changes)        */
/*   P = Present   L = Late   H = Half day   A = Absent                */
/* ------------------------------------------------------------------ */
const MANAGEMENT_ROLES = ["CEO", "COO", "MANAGER", "HR"];

// Company timing starts 8:30 AM, with a grace period up to 10:00 AM.
// A login AFTER this time is marked Late (L).
const LATE_AFTER_HOUR = 10;
const LATE_AFTER_MINUTE = 0;

// A full day needs 8 hours of working time.
// A finished day with less working time than this is marked Half day (H).
const FULL_DAY_HOURS = 8;
const HALF_DAY_MAX_MS = FULL_DAY_HOURS * 60 * 60 * 1000;

const WEEKDAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

const CODE_LABEL = { P: "Present", L: "Late", H: "Half day", A: "Absent" };

const CODE_CLASS = {
  P: "bg-emerald-100 text-emerald-700",
  L: "bg-amber-100 text-amber-700",
  H: "bg-blue-100 text-blue-700",
  A: "bg-red-100 text-red-700",
};

// Excel colours (ARGB)
const CODE_XL = {
  P: { bg: "FFD1FAE5", fg: "FF047857" },
  L: { bg: "FFFEF3C7", fg: "FFB45309" },
  H: { bg: "FFDBEAFE", fg: "FF1D4ED8" },
  A: { bg: "FFFEE2E2", fg: "FFB91C1C" },
};

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function localDayKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function keyToDate(key) {
  const [y, m, d] = String(key).split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function dayEndMs(key) {
  const d = keyToDate(key);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
}

function toMillis(value) {
  if (!value) return null;
  if (typeof value === "number") return value;
  if (typeof value?.toMillis === "function") return value.toMillis();
  if (typeof value?.seconds === "number") return value.seconds * 1000;

  const parsed = new Date(value).getTime();
  return Number.isNaN(parsed) ? null : parsed;
}

function initials(name = "") {
  const letters = name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || "")
    .join("");

  return letters || "U";
}

function formatClock(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return [hours, minutes, seconds]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
}

function formatTime(value) {
  const ms = toMillis(value);
  if (!ms) return "—";

  return new Intl.DateTimeFormat("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(ms));
}

// 10 Dec 2026
function formatShortDate(keyOrMs) {
  const date = typeof keyOrMs === "number" ? new Date(keyOrMs) : keyToDate(keyOrMs);
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

// Thursday, 10 December 2026
function formatLongDate(key) {
  return new Intl.DateTimeFormat("en-IN", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(keyToDate(key));
}

/**
 * Worked time for one attendance record.
 * - Never counts past midnight of the record's own date (daily reset).
 * - A record that is still active counts up to "now".
 * - A finished record counts up to the recorded logout time.
 */
function getWorkedMs(attendance, now) {
  const start = toMillis(attendance?.loginAt);
  if (!start) return 0;

  const dateKey = attendance?.date || localDayKey(new Date(start));
  const dayEnd = dayEndMs(dateKey);

  const isActive = attendance?.active === true;
  const isPaused = attendance?.paused === true;
  const loggedOutAt = toMillis(attendance?.logoutAt);

  const end = Math.min(isActive ? now : loggedOutAt || dayEnd, now, dayEnd);

  const totalPaused = Number(attendance?.totalPausedMs || 0);

  const pausedAt = toMillis(attendance?.pausedAt);
  const currentPause =
    isActive && isPaused && pausedAt
      ? Math.max(0, Math.min(now, dayEnd) - pausedAt)
      : 0;

  return Math.max(0, end - start - totalPaused - currentPause);
}

/** P / L / H for a record that has a login. */
function getStatusCode(attendance, now, todayKey) {
  const login = toMillis(attendance?.loginAt);
  if (!login) return null;

  const dateKey = attendance?.date || localDayKey(new Date(login));
  const d = keyToDate(dateKey);
  const lateAt = new Date(
    d.getFullYear(),
    d.getMonth(),
    d.getDate(),
    LATE_AFTER_HOUR,
    LATE_AFTER_MINUTE,
    0,
    0
  ).getTime();

  const stillWorking = dateKey === todayKey && attendance?.active === true;

  // Less than a full 8-hour day (once the day is finished) = Half day.
  if (!stillWorking && getWorkedMs(attendance, now) < HALF_DAY_MAX_MS) {
    return "H";
  }

  return login > lateAt ? "L" : "P";
}

function buildDays(startKey, endKey, holidayMap) {
  const days = [];
  const cursor = keyToDate(startKey);
  const end = keyToDate(endKey);

  while (cursor <= end) {
    const key = localDayKey(cursor);
    days.push({
      key,
      day: cursor.getDate(),
      weekday: WEEKDAYS[cursor.getDay()],
      isSunday: cursor.getDay() === 0,
      holiday: holidayMap[key] || "",
    });
    cursor.setDate(cursor.getDate() + 1);
  }

  return days;
}

/**
 * One row per employee, one cell per day (P / L / H / A or blank).
 * Used by both the on-screen monthly sheet and the Excel export.
 */
function buildMatrix({ people, records, holidayMap, startKey, endKey, todayKey, now }) {
  const days = buildDays(startKey, endKey, holidayMap);

  const roster = new Map();
  people.forEach((person) => roster.set(person.id, person));

  // Anyone with a record who is no longer in the active team still appears.
  records.forEach((record) => {
    if (record?.userId && !roster.has(record.userId)) {
      roster.set(record.userId, {
        id: record.userId,
        name: record.name || record.userName || record.userId,
        department: "—",
        inactive: true,
      });
    }
  });

  const byUserDay = new Map();
  records.forEach((record) => {
    if (record?.userId && record?.date) {
      byUserDay.set(`${record.userId}|${record.date}`, record);
    }
  });

  const rows = [...roster.values()]
    .sort((a, b) =>
      String(a.name || a.email || "").localeCompare(String(b.name || b.email || ""))
    )
    .map((person, index) => {
      const joinedMs = toMillis(person.createdAt);
      const counts = { P: 0, L: 0, H: 0, A: 0 };
      const cells = {};

      days.forEach((day) => {
        const record = byUserDay.get(`${person.id}|${day.key}`) || null;
        let code = "";

        if (record?.loginAt) {
          code = getStatusCode(record, now, todayKey) || "";
        } else if (
          day.key < todayKey &&
          !day.isSunday &&
          !day.holiday &&
          !(joinedMs && dayEndMs(day.key) <= joinedMs)
        ) {
          code = "A";
        }

        if (code) counts[code] += 1;
        cells[day.key] = { code, record };
      });

      return {
        no: index + 1,
        person,
        name: person.name || person.email || "Team member",
        department: person.department || "—",
        cells,
        counts,
        daysWorked: counts.P + counts.L + counts.H * 0.5,
      };
    });

  return { days, rows };
}

/* ------------------------------------------------------------------ */
/* Excel export                                                        */
/* ------------------------------------------------------------------ */

async function downloadWorkbook({ filename, title, subtitle, matrix, now, todayKey }) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "RFM OS";
  wb.created = new Date();

  const thin = { style: "thin", color: { argb: "FFE2E8F0" } };
  const border = { top: thin, left: thin, bottom: thin, right: thin };
  const dark = "FF0F172A";
  const mid = "FF64748B";

  /* ---------- Sheet 1: matrix like the Google Sheet ---------- */
  const { days, rows } = matrix;
  const ws = wb.addWorksheet("Attendance", {
    views: [{ state: "frozen", xSplit: 3, ySplit: 5 }],
  });

  const dayStartCol = 4;
  const sumStartCol = dayStartCol + days.length;
  const totalCols = sumStartCol + 5;

  const mergeRow = (rowNo, value, font, height) => {
    ws.mergeCells(rowNo, 1, rowNo, totalCols);
    const cell = ws.getCell(rowNo, 1);
    cell.value = value;
    cell.font = font;
    cell.alignment = { vertical: "middle", horizontal: "left" };
    ws.getRow(rowNo).height = height;
  };

  mergeRow(1, title, { bold: true, size: 16, color: { argb: dark } }, 28);
  mergeRow(2, subtitle, { size: 11, color: { argb: mid } }, 20);
  mergeRow(
    3,
    `P = Present   |   L = Late (login after ${LATE_AFTER_HOUR}:${String(
      LATE_AFTER_MINUTE
    ).padStart(2, "0")} AM)   |   H = Half day (under ${FULL_DAY_HOURS}h worked)   |   A = Absent   |   HOL = Holiday`,
    { size: 10, color: { argb: mid } },
    18
  );

  const headerStyle = (cell, fill = dark) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fill } };
    cell.font = { bold: true, size: 10, color: { argb: "FFFFFFFF" } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = border;
  };

  ["#", "Employee", "Department"].forEach((label, i) => {
    ws.mergeCells(4, i + 1, 5, i + 1);
    const cell = ws.getCell(4, i + 1);
    cell.value = label;
    headerStyle(cell);
    ws.getCell(5, i + 1).border = border;
  });

  days.forEach((day, i) => {
    const col = dayStartCol + i;
    const fill = day.isSunday || day.holiday ? mid : dark;
    const top = ws.getCell(4, col);
    const bottom = ws.getCell(5, col);
    top.value = day.weekday;
    bottom.value = day.day;
    headerStyle(top, fill);
    headerStyle(bottom, fill);
    ws.getColumn(col).width = 5.5;
  });

  ["P", "L", "H", "A", "Days"].forEach((label, i) => {
    const col = sumStartCol + i;
    ws.mergeCells(4, col, 5, col);
    const cell = ws.getCell(4, col);
    cell.value = label === "Days" ? "Days worked" : label;
    headerStyle(cell);
    ws.getCell(5, col).border = border;
    ws.getColumn(col).width = label === "Days" ? 11 : 6;
  });

  ws.getColumn(1).width = 5;
  ws.getColumn(2).width = 28;
  ws.getColumn(3).width = 18;
  ws.getRow(4).height = 18;
  ws.getRow(5).height = 20;

  rows.forEach((row, rIndex) => {
    const r = 6 + rIndex;

    const noCell = ws.getCell(r, 1);
    noCell.value = row.no;
    noCell.alignment = { horizontal: "center", vertical: "middle" };
    noCell.font = { size: 10, color: { argb: mid } };
    noCell.border = border;

    const nameCell = ws.getCell(r, 2);
    nameCell.value = row.name;
    nameCell.font = { bold: true, size: 11, color: { argb: dark } };
    nameCell.alignment = { vertical: "middle" };
    nameCell.border = border;

    const deptCell = ws.getCell(r, 3);
    deptCell.value = row.department;
    deptCell.font = { size: 10, color: { argb: mid } };
    deptCell.alignment = { vertical: "middle" };
    deptCell.border = border;

    days.forEach((day, i) => {
      const cell = ws.getCell(r, dayStartCol + i);
      const code = row.cells[day.key]?.code;
      cell.border = border;
      cell.alignment = { horizontal: "center", vertical: "middle" };

      if (code) {
        cell.value = code;
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: CODE_XL[code].bg } };
        cell.font = { bold: true, size: 10, color: { argb: CODE_XL[code].fg } };
      } else if (day.holiday) {
        cell.value = "HOL";
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2E8F0" } };
        cell.font = { bold: true, size: 8, color: { argb: mid } };
      } else if (day.isSunday) {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F5F9" } };
      }
    });

    [row.counts.P, row.counts.L, row.counts.H, row.counts.A, row.daysWorked].forEach(
      (value, i) => {
        const cell = ws.getCell(r, sumStartCol + i);
        cell.value = value;
        cell.alignment = { horizontal: "center", vertical: "middle" };
        cell.font = { bold: i === 4, size: 10, color: { argb: dark } };
        cell.border = border;
      }
    );

    ws.getRow(r).height = 20;
  });

  // Footer: how many people attended each day
  const footerRow = 6 + rows.length;
  ws.mergeCells(footerRow, 1, footerRow, 3);
  const footerLabel = ws.getCell(footerRow, 1);
  footerLabel.value = "Attended (P + L + H)";
  footerLabel.font = { bold: true, size: 10, color: { argb: "FFFFFFFF" } };
  footerLabel.fill = { type: "pattern", pattern: "solid", fgColor: { argb: dark } };
  footerLabel.alignment = { horizontal: "right", vertical: "middle" };

  days.forEach((day, i) => {
    const attended = rows.filter((row) =>
      ["P", "L", "H"].includes(row.cells[day.key]?.code)
    ).length;
    const cell = ws.getCell(footerRow, dayStartCol + i);
    cell.value = attended || "";
    cell.font = { bold: true, size: 10, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: dark } };
    cell.alignment = { horizontal: "center", vertical: "middle" };
  });

  /* ---------- Sheet 2: login / logout log with clear dates ---------- */
  const log = wb.addWorksheet("Login Log", { views: [{ state: "frozen", ySplit: 1 }] });

  const logHeader = [
    "Date",
    "Day",
    "Employee",
    "Department",
    "Login Time",
    "Logout Time",
    "Time Logged",
    "Status",
  ];
  const logWidths = [15, 8, 28, 18, 13, 15, 13, 11];

  logHeader.forEach((label, i) => {
    const cell = log.getCell(1, i + 1);
    cell.value = label;
    headerStyle(cell);
    log.getColumn(i + 1).width = logWidths[i];
  });
  log.getRow(1).height = 22;

  const logEntries = [];
  rows.forEach((row) => {
    days.forEach((day) => {
      const cell = row.cells[day.key];
      if (cell?.record?.loginAt) {
        logEntries.push({ day, row, record: cell.record, code: cell.code });
      }
    });
  });

  logEntries.sort(
    (a, b) => a.day.key.localeCompare(b.day.key) || a.row.name.localeCompare(b.row.name)
  );

  logEntries.forEach(({ day, row, record, code }, i) => {
    const r = i + 2;
    const [y, m, d] = day.key.split("-").map(Number);

    const stillWorking = day.key === todayKey && record.active === true;

    const values = [
      new Date(Date.UTC(y, m - 1, d)),
      day.weekday,
      row.name,
      row.department,
      formatTime(record.loginAt),
      record.logoutAt ? formatTime(record.logoutAt) : stillWorking ? "Working" : "Not recorded",
      formatClock(getWorkedMs(record, now)),
      code,
    ];

    values.forEach((value, c) => {
      const cell = log.getCell(r, c + 1);
      cell.value = value;
      cell.border = border;
      cell.alignment = {
        vertical: "middle",
        horizontal: c === 2 || c === 3 ? "left" : "center",
      };
      cell.font = { size: 10, color: { argb: dark } };
    });

    log.getCell(r, 1).numFmt = "dd-mmm-yyyy";
    log.getCell(r, 3).font = { bold: true, size: 10, color: { argb: dark } };

    const statusCell = log.getCell(r, 8);
    if (CODE_XL[code]) {
      statusCell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: CODE_XL[code].bg } };
      statusCell.font = { bold: true, size: 10, color: { argb: CODE_XL[code].fg } };
    }
  });

  log.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: logHeader.length } };

  /* ---------- Save ---------- */
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });

  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/* ------------------------------------------------------------------ */
/* UI pieces                                                           */
/* ------------------------------------------------------------------ */

function StatCard({
  icon: Icon,
  label,
  value,
  detail,
  tag,
  tone = "neutral",
  active = false,
  onClick,
}) {
  const tones = {
    neutral: "bg-slate-100 text-slate-700",
    green: "bg-emerald-50 text-emerald-700",
    blue: "bg-blue-50 text-blue-700",
    amber: "bg-amber-50 text-amber-700",
    red: "bg-red-50 text-red-700",
  };

  return (
    <button
      type="button"
      onClick={onClick}
      className={`w-full rounded-2xl border bg-white p-5 text-left shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition ${
        active
          ? "border-slate-950 ring-2 ring-slate-950/10"
          : "border-slate-200/80 hover:border-slate-300 hover:shadow-sm"
      }`}
    >
      <div className="flex items-start justify-between">
        <div
          className={`flex h-10 w-10 items-center justify-center rounded-xl ${tones[tone]}`}
        >
          <Icon size={18} strokeWidth={1.9} />
        </div>

        <div className="rounded-full bg-slate-50 px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">
          {tag}
        </div>
      </div>

      <p className="mt-5 text-xs font-semibold uppercase tracking-[0.14em] text-slate-400">
        {label}
      </p>

      <p className="mt-1 text-3xl font-semibold tracking-tight text-slate-950">
        {value}
      </p>

      <p className="mt-1 text-xs text-slate-500">{detail}</p>
    </button>
  );
}

function CodeBadge({ code, small = false }) {
  if (!code) return <span className="text-xs text-slate-300">—</span>;

  return (
    <span
      title={CODE_LABEL[code]}
      className={`inline-flex items-center justify-center rounded-lg font-bold ${
        small ? "h-7 w-7 text-xs" : "h-8 w-8 text-sm"
      } ${CODE_CLASS[code]}`}
    >
      {code}
    </span>
  );
}

function StatusDot({ active, paused, hasLogin }) {
  if (active && paused) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700">
        <span className="h-2 w-2 rounded-full bg-amber-400" />
        Paused
      </span>
    );
  }

  if (active) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
        <span className="relative flex h-2 w-2">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
        </span>
        Logged in
      </span>
    );
  }

  if (hasLogin) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600">
        <span className="h-2 w-2 rounded-full bg-slate-400" />
        Logged out
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400">
      <span className="h-2 w-2 rounded-full bg-slate-300" />
      Not logged in
    </span>
  );
}

const ROW_GRID =
  "grid grid-cols-[minmax(210px,1.5fr)_minmax(110px,0.7fr)_110px_120px_120px_120px_64px] items-center gap-4";

function AttendanceRow({ person, attendance, code, now, viewDay }) {
  const active = attendance?.active === true;
  const paused = attendance?.paused === true;
  const hasLogin = Boolean(attendance?.loginAt);
  const workedMs = getWorkedMs(attendance, now);

  return (
    <div
      className={`${ROW_GRID} border-t border-slate-100 px-5 py-4 transition hover:bg-slate-50/80`}
    >
      <div className="flex min-w-0 items-center gap-3">
        <div
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${
            active ? "bg-slate-950 text-white" : "bg-slate-100 text-slate-600"
          }`}
        >
          {initials(person.name || person.email)}
        </div>

        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-slate-900">
            {person.name || person.email || "Team member"}
          </p>
          <p className="truncate text-xs text-slate-400">
            {person.designation || person.department || person.role || "Employee"}
          </p>
        </div>
      </div>

      <div className="min-w-0">
        <p className="truncate text-xs font-medium text-slate-600">
          {person.department || "—"}
        </p>
        <p className="mt-0.5 text-[11px] text-slate-400">{person.role || "EMPLOYEE"}</p>
      </div>

      <StatusDot active={active} paused={paused} hasLogin={hasLogin} />

      <div>
        <p className="text-sm font-semibold tabular-nums text-slate-900">
          {hasLogin ? formatTime(attendance.loginAt) : "—"}
        </p>
        <p className="text-[11px] text-slate-400">
          {hasLogin ? formatShortDate(viewDay) : "No login"}
        </p>
      </div>

      <div>
        <p className="text-sm font-semibold tabular-nums text-slate-900">
          {attendance?.logoutAt
            ? formatTime(attendance.logoutAt)
            : hasLogin && active
              ? "Working"
              : "—"}
        </p>
        <p className="text-[11px] text-slate-400">
          {attendance?.logoutAt ? formatShortDate(toMillis(attendance.logoutAt)) : ""}
        </p>
      </div>

      <div>
        <p className="text-sm font-semibold tabular-nums text-slate-900">
          {formatClock(workedMs)}
        </p>
        <p className="text-[11px] text-slate-400">
          {active ? "working time" : workedMs ? "logged" : "no session"}
        </p>
      </div>

      <div className="text-center">
        <CodeBadge code={code} />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

export default function Attendance() {
  const { user, profile } = useAuth();

  const [people, setPeople] = useState([]);
  const [dayRecords, setDayRecords] = useState([]);
  const [monthRecords, setMonthRecords] = useState([]);
  const [holidayMap, setHolidayMap] = useState({});
  const [now, setNow] = useState(Date.now());

  const [view, setView] = useState("DAILY");
  const [pickedDay, setPickedDay] = useState("");
  const [pickedMonth, setPickedMonth] = useState("");

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("PRESENT");
  const [departmentFilter, setDepartmentFilter] = useState("ALL");

  const [loadingPeople, setLoadingPeople] = useState(true);
  const [loadingAttendance, setLoadingAttendance] = useState(true);
  const [loadingMonth, setLoadingMonth] = useState(false);
  const [downloadingAttendance, setDownloadingAttendance] = useState(false);
  const [error, setError] = useState("");

  // "today" follows the clock, so the page rolls over by itself at midnight.
  const today = localDayKey(new Date(now));
  const viewDay = pickedDay || today;
  const viewMonth = pickedMonth || today.slice(0, 7);
  const isToday = viewDay === today;

  const canViewCompanyAttendance = MANAGEMENT_ROLES.includes(profile?.role);

  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, []);

  // Team
  useEffect(() => {
    if (!user?.uid) return undefined;

    setLoadingPeople(true);
    setError("");

    const peopleQuery = query(collection(db, "users"), where("isActive", "==", true));

    return onSnapshot(
      peopleQuery,
      (snapshot) => {
        const rows = snapshot.docs
          .map((item) => ({ id: item.id, ...item.data() }))
          .sort((a, b) =>
            String(a.name || a.email || "").localeCompare(String(b.name || b.email || ""))
          );

        setPeople(rows);
        setLoadingPeople(false);
      },
      (snapshotError) => {
        console.error("Attendance users listener:", snapshotError);
        setLoadingPeople(false);
        setError(
          snapshotError?.code === "permission-denied"
            ? "You do not have permission to view the company team."
            : snapshotError?.message || "Could not load the team."
        );
      }
    );
  }, [user?.uid]);

  // Holidays (so holidays are never counted as absent)
  useEffect(() => {
    if (!user?.uid || !canViewCompanyAttendance) return undefined;

    return onSnapshot(
      collection(db, "holidays"),
      (snapshot) => {
        const map = {};
        snapshot.docs.forEach((item) => {
          const data = item.data();
          map[data?.date || item.id] = data?.name || "Holiday";
        });
        setHolidayMap(map);
      },
      (snapshotError) => console.error("Holidays listener:", snapshotError)
    );
  }, [user?.uid, canViewCompanyAttendance]);

  // The selected day (live)
  useEffect(() => {
    if (!user?.uid || !canViewCompanyAttendance) {
      setLoadingAttendance(false);
      return undefined;
    }

    setLoadingAttendance(true);

    const attendanceQuery = query(collection(db, "attendance"), where("date", "==", viewDay));

    return onSnapshot(
      attendanceQuery,
      (snapshot) => {
        setDayRecords(snapshot.docs.map((item) => ({ id: item.id, ...item.data() })));
        setLoadingAttendance(false);
      },
      (snapshotError) => {
        console.error("Attendance listener:", snapshotError);
        setLoadingAttendance(false);
        setError(
          snapshotError?.code === "permission-denied"
            ? "Attendance records are protected. Your current role cannot read the company attendance sheet."
            : snapshotError?.message || "Could not load attendance."
        );
      }
    );
  }, [user?.uid, canViewCompanyAttendance, viewDay]);

  // The selected month (live) — only while the monthly sheet is open
  const monthRange = useMemo(() => {
    const [y, m] = viewMonth.split("-").map(Number);
    const last = new Date(y, m, 0).getDate();
    return { start: `${viewMonth}-01`, end: `${viewMonth}-${String(last).padStart(2, "0")}` };
  }, [viewMonth]);

  useEffect(() => {
    if (view !== "MONTHLY" || !user?.uid || !canViewCompanyAttendance) return undefined;

    setLoadingMonth(true);

    const monthQuery = query(
      collection(db, "attendance"),
      where("date", ">=", monthRange.start),
      where("date", "<=", monthRange.end)
    );

    return onSnapshot(
      monthQuery,
      (snapshot) => {
        setMonthRecords(snapshot.docs.map((item) => ({ id: item.id, ...item.data() })));
        setLoadingMonth(false);
      },
      (snapshotError) => {
        console.error("Monthly attendance listener:", snapshotError);
        setLoadingMonth(false);
        setError(snapshotError?.message || "Could not load monthly attendance.");
      }
    );
  }, [view, user?.uid, canViewCompanyAttendance, monthRange.start, monthRange.end]);

  /* ---------------- Daily view data ---------------- */

  const dayMatrix = useMemo(
    () =>
      buildMatrix({
        people,
        records: dayRecords,
        holidayMap,
        startKey: viewDay,
        endKey: viewDay,
        todayKey: today,
        now,
      }),
    [people, dayRecords, holidayMap, viewDay, today, now]
  );

  const rows = useMemo(
    () =>
      dayMatrix.rows.map((row) => {
        const cell = row.cells[viewDay] || {};
        return {
          person: row.person,
          attendance: cell.record || null,
          code: cell.code || "",
        };
      }),
    [dayMatrix, viewDay]
  );

  const departments = useMemo(
    () =>
      [...new Set(people.map((person) => person.department).filter(Boolean))].sort((a, b) =>
        a.localeCompare(b)
      ),
    [people]
  );

  const stats = useMemo(() => {
    const present = rows.filter((row) => row.attendance?.loginAt).length;
    const loggedIn = rows.filter((row) => row.attendance?.active === true).length;
    const paused = rows.filter(
      (row) => row.attendance?.active === true && row.attendance?.paused === true
    ).length;

    return {
      total: rows.length,
      present,
      loggedIn,
      paused,
      late: rows.filter((row) => row.code === "L").length,
      half: rows.filter((row) => row.code === "H").length,
      absent: rows.filter((row) => !row.attendance?.loginAt).length,
    };
  }, [rows]);

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase();

    return rows.filter(({ person, attendance: record, code }) => {
      const name = String(person.name || person.email || "").toLowerCase();
      const department = String(person.department || "").toLowerCase();
      const designation = String(person.designation || "").toLowerCase();

      const matchesSearch =
        !q || name.includes(q) || department.includes(q) || designation.includes(q);

      const active = record?.active === true;
      const present = Boolean(record?.loginAt);

      const matchesStatus =
        statusFilter === "ALL" ||
        (statusFilter === "PRESENT" && present) ||
        (statusFilter === "LOGGED_IN" && active) ||
        (statusFilter === "PAUSED" && active && record?.paused === true) ||
        (statusFilter === "LATE" && code === "L") ||
        (statusFilter === "HALF" && code === "H") ||
        (statusFilter === "ABSENT" && !present);

      const matchesDepartment =
        departmentFilter === "ALL" || person.department === departmentFilter;

      return matchesSearch && matchesStatus && matchesDepartment;
    });
  }, [rows, search, statusFilter, departmentFilter]);

  const totalWorkedMs = useMemo(
    () => rows.reduce((total, row) => total + getWorkedMs(row.attendance, now), 0),
    [rows, now]
  );

  const averageWorkedMs = stats.present > 0 ? totalWorkedMs / stats.present : 0;

  /* ---------------- Monthly view data ---------------- */

  const monthMatrix = useMemo(
    () =>
      buildMatrix({
        people,
        records: monthRecords,
        holidayMap,
        startKey: monthRange.start,
        endKey: monthRange.end,
        todayKey: today,
        now,
      }),
    [people, monthRecords, holidayMap, monthRange, today, now]
  );

  const visibleMonthRows = useMemo(() => {
    const q = search.trim().toLowerCase();

    return monthMatrix.rows.filter((row) => {
      const matchesSearch =
        !q ||
        row.name.toLowerCase().includes(q) ||
        row.department.toLowerCase().includes(q);
      const matchesDepartment =
        departmentFilter === "ALL" || row.person.department === departmentFilter;
      return matchesSearch && matchesDepartment;
    });
  }, [monthMatrix, search, departmentFilter]);

  /* ---------------- Downloads (Excel) ---------------- */

  const fetchMatrix = async (startKey, endKey) => {
    const snapshot = await getDocs(
      query(
        collection(db, "attendance"),
        where("date", ">=", startKey),
        where("date", "<=", endKey)
      )
    );

    const records = snapshot.docs.map((item) => ({ id: item.id, ...item.data() }));

    return buildMatrix({
      people,
      records,
      holidayMap,
      startKey,
      endKey,
      todayKey: today,
      now: Date.now(),
    });
  };

  const downloadDay = async () => {
    if (downloadingAttendance) return;

    setDownloadingAttendance(true);
    setError("");

    try {
      const matrix = await fetchMatrix(viewDay, viewDay);

      await downloadWorkbook({
        filename: `attendance-${isToday ? "today-" : ""}${viewDay}.xlsx`,
        title: `RFM OS — ${isToday ? "TODAY'S " : ""}ATTENDANCE`,
        subtitle: formatLongDate(viewDay),
        matrix,
        now: Date.now(),
        todayKey: today,
      });
    } catch (downloadError) {
      console.error("Daily attendance download:", downloadError);
      setError(
        downloadError?.code === "permission-denied"
          ? "You do not have permission to download this attendance."
          : downloadError?.message || "Could not download attendance."
      );
    } finally {
      setDownloadingAttendance(false);
    }
  };

  const downloadMonth = async () => {
    if (downloadingAttendance) return;

    setDownloadingAttendance(true);
    setError("");

    try {
      const matrix = await fetchMatrix(monthRange.start, monthRange.end);

      const monthLabel = new Intl.DateTimeFormat("en-IN", {
        month: "long",
        year: "numeric",
      }).format(keyToDate(monthRange.start));

      await downloadWorkbook({
        filename: `attendance-${viewMonth}.xlsx`,
        title: `RFM OS — ${monthLabel.toUpperCase()} ATTENDANCE`,
        subtitle: "Employee monthly attendance log",
        matrix,
        now: Date.now(),
        todayKey: today,
      });
    } catch (downloadError) {
      console.error("Monthly attendance download:", downloadError);
      setError(
        downloadError?.code === "permission-denied"
          ? "You do not have permission to download the monthly attendance."
          : downloadError?.message || "Could not download monthly attendance."
      );
    } finally {
      setDownloadingAttendance(false);
    }
  };

  const selectStatus = (nextStatus) => {
    setView("DAILY");
    setStatusFilter(nextStatus);
    setSearch("");
    setDepartmentFilter("ALL");

    window.setTimeout(() => {
      document
        .getElementById("attendance-sheet")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 0);
  };

  if (!canViewCompanyAttendance) {
    return (
      <div className="min-h-full bg-[#f7f7f5]">
        <div className="mx-auto max-w-[1200px] px-4 py-10 sm:px-6 lg:px-8">
          <div className="rounded-3xl border border-slate-200 bg-white p-10 text-center shadow-sm">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-100 text-slate-500">
              <Clock3 size={25} />
            </div>
            <h1 className="mt-5 text-2xl font-bold tracking-tight text-slate-950">
              Attendance
            </h1>
            <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-slate-500">
              The company attendance sheet is available to management and HR.
              Your own work session is still tracked from the dashboard.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const absentLabel = isToday ? "Not logged in" : "Absent";

  return (
    <div className="min-h-full bg-[#f7f7f5]">
      <div className="mx-auto max-w-[1500px] px-4 py-7 sm:px-6 lg:px-8">
        {/* Header */}
        <div className="mb-7 flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <div className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.18em] text-slate-400">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              Management
            </div>

            <h1 className="text-3xl font-bold tracking-tight text-slate-950">Attendance</h1>

            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-500">
              <span>{formatLongDate(viewDay)}</span>
              <span className="hidden text-slate-300 sm:inline">•</span>
              <span className="inline-flex items-center gap-1.5">
                <Wifi size={14} className="text-emerald-500" />
                {isToday ? "Live attendance" : "Past day"}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="hidden rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-500 sm:flex sm:items-center sm:gap-2">
              <Activity size={14} className="text-emerald-500" />
              Updates in real time
            </div>

            <button
              type="button"
              onClick={downloadDay}
              disabled={downloadingAttendance}
              className="inline-flex h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Download size={15} />
              {downloadingAttendance
                ? "Preparing..."
                : isToday
                  ? "Today's attendance"
                  : "This day's attendance"}
            </button>

            <button
              type="button"
              onClick={downloadMonth}
              disabled={downloadingAttendance}
              className="inline-flex h-10 items-center gap-2 rounded-xl bg-slate-950 px-3 text-sm font-semibold text-white shadow-sm transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <CalendarDays size={15} />
              {downloadingAttendance ? "Preparing..." : "Complete month"}
            </button>

            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50"
            >
              <RefreshCw size={15} />
              Refresh
            </button>
          </div>
        </div>

        {error && (
          <div className="mb-5 rounded-2xl border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        )}

        {/* Hero / live overview */}
        <div className="mb-5 overflow-hidden rounded-3xl bg-slate-950 p-6 text-white shadow-xl shadow-slate-950/10 sm:p-7">
          <div className="flex flex-col gap-7 xl:flex-row xl:items-end xl:justify-between">
            <div>
              <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-slate-300">
                <span className="relative flex h-2 w-2">
                  {isToday && (
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
                  )}
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
                </span>
                {isToday ? "Live workforce pulse" : formatShortDate(viewDay)}
              </div>

              <h2 className="mt-5 max-w-2xl text-3xl font-semibold tracking-tight sm:text-4xl">
                {isToday
                  ? `${stats.loggedIn} people are working right now.`
                  : `${stats.present} people attended on ${formatShortDate(viewDay)}.`}
              </h2>

              <p className="mt-3 max-w-xl text-sm leading-6 text-slate-400">
                Company timing starts at 8:30 AM, with a grace period until{" "}
                {LATE_AFTER_HOUR}:{String(LATE_AFTER_MINUTE).padStart(2, "0")} AM. A full day
                needs {FULL_DAY_HOURS} hours of work. The exact login and logout time is
                recorded, and the day resets at midnight.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div className="min-w-[120px] rounded-2xl border border-white/10 bg-white/[0.045] p-4">
                <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">
                  Present
                </p>
                <p className="mt-2 text-2xl font-semibold">{stats.present}</p>
                <p className="mt-1 text-xs text-slate-500">
                  {isToday ? "today" : formatShortDate(viewDay)}
                </p>
              </div>

              <div className="min-w-[120px] rounded-2xl border border-white/10 bg-white/[0.045] p-4">
                <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">
                  Working
                </p>
                <p className="mt-2 text-2xl font-semibold text-emerald-400">
                  {stats.loggedIn}
                </p>
                <p className="mt-1 text-xs text-slate-500">right now</p>
              </div>

              <div className="col-span-2 min-w-[120px] rounded-2xl border border-white/10 bg-white/[0.045] p-4 sm:col-span-1">
                <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">
                  Team time
                </p>
                <p className="mt-2 text-2xl font-semibold">{formatClock(totalWorkedMs)}</p>
                <p className="mt-1 text-xs text-slate-500">
                  {formatClock(averageWorkedMs)} avg. per person
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Stats */}
        <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
          <StatCard
            icon={UserCheck}
            label="Present"
            value={stats.present}
            detail={
              stats.total
                ? `${Math.round((stats.present / stats.total) * 100)}% of active team`
                : "No team members"
            }
            tag={isToday ? "Today" : "Day"}
            tone="blue"
            active={view === "DAILY" && statusFilter === "PRESENT"}
            onClick={() => selectStatus("PRESENT")}
          />

          <StatCard
            icon={LogIn}
            label="Logged in now"
            value={stats.loggedIn}
            detail={stats.paused ? `${stats.paused} currently paused` : "Currently working"}
            tag="Live"
            tone="green"
            active={view === "DAILY" && statusFilter === "LOGGED_IN"}
            onClick={() => selectStatus("LOGGED_IN")}
          />

          <StatCard
            icon={Timer}
            label="Late (L)"
            value={stats.late}
            detail={`Login after ${LATE_AFTER_HOUR}:${String(LATE_AFTER_MINUTE).padStart(2, "0")} AM`}
            tag="L"
            tone="amber"
            active={view === "DAILY" && statusFilter === "LATE"}
            onClick={() => selectStatus("LATE")}
          />

          <StatCard
            icon={Clock3}
            label="Half day (H)"
            value={stats.half}
            detail={`Under ${FULL_DAY_HOURS}h worked`}
            tag="H"
            tone="blue"
            active={view === "DAILY" && statusFilter === "HALF"}
            onClick={() => selectStatus("HALF")}
          />

          <StatCard
            icon={UserX}
            label={isToday ? "Not logged in" : "Absent (A)"}
            value={stats.absent}
            detail={isToday ? "Yet to log in today" : "No login recorded"}
            tag="A"
            tone="red"
            active={view === "DAILY" && statusFilter === "ABSENT"}
            onClick={() => selectStatus("ABSENT")}
          />
        </div>

        {/* Attendance sheet */}
        <section
          id="attendance-sheet"
          className="overflow-hidden rounded-3xl border border-slate-200/80 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.04)]"
        >
          <div className="border-b border-slate-100 p-5 sm:p-6">
            <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-bold tracking-tight text-slate-950">
                    {view === "DAILY"
                      ? isToday
                        ? "Today's attendance sheet"
                        : `Attendance — ${formatShortDate(viewDay)}`
                      : "Monthly attendance sheet"}
                  </h2>
                  <span className="rounded-full bg-slate-100 px-2 py-1 text-[10px] font-semibold text-slate-500">
                    {view === "DAILY" ? visibleRows.length : visibleMonthRows.length} people
                  </span>
                </div>
                <p className="mt-1 text-sm text-slate-500">
                  {view === "DAILY"
                    ? "Login and logout time with the date, for every team member."
                    : "P present · L late · H half day · A absent — one column per date."}
                </p>
              </div>

              <div className="flex flex-col gap-2 lg:flex-row lg:flex-wrap lg:items-center">
                {/* Daily / Monthly switch */}
                <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1">
                  {[
                    ["DAILY", "Daily"],
                    ["MONTHLY", "Monthly"],
                  ].map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setView(value)}
                      className={`h-8 rounded-lg px-4 text-sm font-semibold transition ${
                        view === value
                          ? "bg-slate-950 text-white shadow-sm"
                          : "text-slate-500 hover:text-slate-900"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {view === "DAILY" ? (
                  <div className="flex items-center gap-2">
                    <input
                      type="date"
                      value={viewDay}
                      max={today}
                      onChange={(e) => setPickedDay(e.target.value && e.target.value !== today ? e.target.value : "")}
                      className="h-10 rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-700 outline-none focus:border-slate-400"
                    />
                    {!isToday && (
                      <button
                        type="button"
                        onClick={() => setPickedDay("")}
                        className="h-10 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        Today
                      </button>
                    )}
                  </div>
                ) : (
                  <input
                    type="month"
                    value={viewMonth}
                    max={today.slice(0, 7)}
                    onChange={(e) =>
                      setPickedMonth(
                        e.target.value && e.target.value !== today.slice(0, 7) ? e.target.value : ""
                      )
                    }
                    className="h-10 rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-700 outline-none focus:border-slate-400"
                  />
                )}

                <div className="relative">
                  <Search size={16} className="absolute left-3 top-3 text-slate-400" />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search people…"
                    className="h-10 w-full rounded-xl border border-slate-200 bg-slate-50 pl-9 pr-3 text-sm outline-none transition focus:border-slate-400 focus:bg-white sm:w-52"
                  />
                </div>

                {view === "DAILY" && (
                  <label className="relative">
                    <select
                      value={statusFilter}
                      onChange={(e) => setStatusFilter(e.target.value)}
                      className="h-10 w-full appearance-none rounded-xl border border-slate-200 bg-slate-50 pl-3 pr-9 text-sm text-slate-700 outline-none focus:border-slate-400 sm:w-44"
                    >
                      <option value="PRESENT">Present (logged in)</option>
                      <option value="ALL">Everyone</option>
                      <option value="LOGGED_IN">Working now</option>
                      <option value="PAUSED">Paused</option>
                      <option value="LATE">Late (L)</option>
                      <option value="HALF">Half day (H)</option>
                      <option value="ABSENT">{absentLabel}</option>
                    </select>
                    <ChevronDown
                      size={15}
                      className="pointer-events-none absolute right-3 top-3 text-slate-400"
                    />
                  </label>
                )}

                {departments.length > 0 && (
                  <label className="relative">
                    <select
                      value={departmentFilter}
                      onChange={(e) => setDepartmentFilter(e.target.value)}
                      className="h-10 w-full appearance-none rounded-xl border border-slate-200 bg-slate-50 pl-3 pr-9 text-sm text-slate-700 outline-none focus:border-slate-400 sm:w-40"
                    >
                      <option value="ALL">All departments</option>
                      {departments.map((department) => (
                        <option key={department} value={department}>
                          {department}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      size={15}
                      className="pointer-events-none absolute right-3 top-3 text-slate-400"
                    />
                  </label>
                )}
              </div>
            </div>
          </div>

          {/* ---------------- DAILY ---------------- */}
          {view === "DAILY" && (
            <>
              <div className="hidden overflow-x-auto xl:block">
                <div className="min-w-[1000px]">
                  <div
                    className={`${ROW_GRID} bg-slate-50/70 px-5 py-3 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400`}
                  >
                    <span>Employee</span>
                    <span>Department</span>
                    <span>Status</span>
                    <span>Login</span>
                    <span>Logout</span>
                    <span>Time logged</span>
                    <span className="text-center">P/A/H/L</span>
                  </div>

                  {loadingPeople || loadingAttendance ? (
                    <div className="p-12 text-center text-sm text-slate-500">
                      Loading attendance…
                    </div>
                  ) : visibleRows.length === 0 ? (
                    <div className="p-14 text-center">
                      <Users className="mx-auto text-slate-300" size={36} />
                      <p className="mt-3 font-semibold text-slate-700">No matching employees</p>
                      <p className="mt-1 text-sm text-slate-400">
                        Try changing the date, search or filters.
                      </p>
                    </div>
                  ) : (
                    visibleRows.map(({ person, attendance: record, code }) => (
                      <AttendanceRow
                        key={person.id}
                        person={person}
                        attendance={record}
                        code={code}
                        now={now}
                        viewDay={viewDay}
                      />
                    ))
                  )}
                </div>
              </div>

              {/* Mobile / tablet cards */}
              <div className="xl:hidden">
                {loadingPeople || loadingAttendance ? (
                  <div className="p-12 text-center text-sm text-slate-500">
                    Loading attendance…
                  </div>
                ) : visibleRows.length === 0 ? (
                  <div className="p-14 text-center">
                    <Users className="mx-auto text-slate-300" size={36} />
                    <p className="mt-3 font-semibold text-slate-700">No matching employees</p>
                    <p className="mt-1 text-sm text-slate-400">
                      Try changing the date, search or filters.
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {visibleRows.map(({ person, attendance: record, code }) => {
                      const active = record?.active === true;
                      const paused = record?.paused === true;

                      return (
                        <div key={person.id} className="p-5 transition hover:bg-slate-50/70">
                          <div className="flex items-start gap-3">
                            <div
                              className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${
                                active ? "bg-slate-950 text-white" : "bg-slate-100 text-slate-600"
                              }`}
                            >
                              {initials(person.name || person.email)}
                            </div>

                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="min-w-0">
                                  <p className="truncate font-semibold text-slate-900">
                                    {person.name || person.email || "Team member"}
                                  </p>
                                  <p className="truncate text-xs text-slate-400">
                                    {person.designation ||
                                      person.department ||
                                      person.role ||
                                      "Employee"}
                                  </p>
                                </div>

                                <div className="flex items-center gap-2">
                                  <StatusDot
                                    active={active}
                                    paused={paused}
                                    hasLogin={Boolean(record?.loginAt)}
                                  />
                                  <CodeBadge code={code} small />
                                </div>
                              </div>

                              <p className="mt-3 text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">
                                {formatShortDate(viewDay)}
                              </p>

                              <div className="mt-2 grid grid-cols-3 gap-2">
                                <div className="rounded-xl bg-slate-50 p-3">
                                  <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">
                                    Login
                                  </p>
                                  <p className="mt-1 text-xs font-semibold text-slate-800">
                                    {record?.loginAt ? formatTime(record.loginAt) : "—"}
                                  </p>
                                </div>

                                <div className="rounded-xl bg-slate-50 p-3">
                                  <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">
                                    Logout
                                  </p>
                                  <p className="mt-1 text-xs font-semibold text-slate-800">
                                    {record?.logoutAt
                                      ? formatTime(record.logoutAt)
                                      : record?.loginAt && active
                                        ? "Working"
                                        : "—"}
                                  </p>
                                </div>

                                <div className="rounded-xl bg-slate-50 p-3">
                                  <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">
                                    Logged
                                  </p>
                                  <p className="mt-1 text-xs font-semibold tabular-nums text-slate-800">
                                    {formatClock(getWorkedMs(record, now))}
                                  </p>
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}

          {/* ---------------- MONTHLY ---------------- */}
          {view === "MONTHLY" && (
            <div>
              <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 bg-slate-50/60 px-5 py-3 text-xs text-slate-500">
                {Object.keys(CODE_LABEL).map((code) => (
                  <span key={code} className="inline-flex items-center gap-1.5">
                    <CodeBadge code={code} small />
                    {CODE_LABEL[code]}
                  </span>
                ))}
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-flex h-7 min-w-7 items-center justify-center rounded-lg bg-slate-200 px-1 text-[9px] font-bold text-slate-500">
                    HOL
                  </span>
                  Holiday
                </span>
              </div>

              {loadingPeople || loadingMonth ? (
                <div className="p-12 text-center text-sm text-slate-500">
                  Loading monthly attendance…
                </div>
              ) : visibleMonthRows.length === 0 ? (
                <div className="p-14 text-center">
                  <Users className="mx-auto text-slate-300" size={36} />
                  <p className="mt-3 font-semibold text-slate-700">No matching employees</p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="min-w-full border-separate border-spacing-0 text-sm">
                    <thead>
                      <tr>
                        <th className="sticky left-0 z-20 min-w-[210px] border-b border-slate-100 bg-white px-5 py-3 text-left text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">
                          Employee
                        </th>
                        {monthMatrix.days.map((day) => (
                          <th
                            key={day.key}
                            title={day.holiday || formatShortDate(day.key)}
                            className={`min-w-[40px] border-b border-slate-100 px-1 py-2 text-center ${
                              day.key === today
                                ? "bg-slate-950 text-white"
                                : day.isSunday || day.holiday
                                  ? "bg-slate-100 text-slate-500"
                                  : "bg-white text-slate-500"
                            }`}
                          >
                            <span className="block text-[9px] font-semibold tracking-wider">
                              {day.weekday}
                            </span>
                            <span className="block text-sm font-bold">{day.day}</span>
                          </th>
                        ))}
                        {["P", "L", "H", "A"].map((code) => (
                          <th
                            key={code}
                            className="min-w-[44px] border-b border-slate-100 bg-white px-2 py-3 text-center text-[10px] font-bold tracking-wider text-slate-500"
                          >
                            {code}
                          </th>
                        ))}
                        <th className="min-w-[70px] border-b border-slate-100 bg-white px-3 py-3 text-center text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">
                          Days
                        </th>
                      </tr>
                    </thead>

                    <tbody>
                      {visibleMonthRows.map((row) => (
                        <tr key={row.person.id} className="group">
                          <td className="sticky left-0 z-10 border-b border-slate-100 bg-white px-5 py-2.5 group-hover:bg-slate-50">
                            <p className="truncate text-sm font-semibold text-slate-900">
                              {row.name}
                            </p>
                            <p className="truncate text-[11px] text-slate-400">
                              {row.department}
                            </p>
                          </td>

                          {monthMatrix.days.map((day) => {
                            const cell = row.cells[day.key];
                            const record = cell?.record;
                            const tip = record?.loginAt
                              ? `${formatShortDate(day.key)} · in ${formatTime(record.loginAt)}${
                                  record.logoutAt ? ` · out ${formatTime(record.logoutAt)}` : ""
                                }`
                              : day.holiday || formatShortDate(day.key);

                            return (
                              <td
                                key={day.key}
                                title={tip}
                                className={`border-b border-slate-100 px-1 py-2 text-center group-hover:bg-slate-50 ${
                                  day.isSunday || day.holiday ? "bg-slate-50/80" : ""
                                }`}
                              >
                                {cell?.code ? (
                                  <CodeBadge code={cell.code} small />
                                ) : day.holiday ? (
                                  <span className="inline-flex h-7 min-w-7 items-center justify-center rounded-lg bg-slate-200 px-1 text-[9px] font-bold text-slate-500">
                                    HOL
                                  </span>
                                ) : (
                                  <span className="text-xs text-slate-200">·</span>
                                )}
                              </td>
                            );
                          })}

                          {["P", "L", "H", "A"].map((code) => (
                            <td
                              key={code}
                              className="border-b border-slate-100 px-2 py-2 text-center text-sm font-semibold tabular-nums text-slate-700 group-hover:bg-slate-50"
                            >
                              {row.counts[code]}
                            </td>
                          ))}

                          <td className="border-b border-slate-100 px-3 py-2 text-center text-sm font-bold tabular-nums text-slate-950 group-hover:bg-slate-50">
                            {row.daysWorked}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          <div className="border-t border-slate-100 bg-slate-50/60 px-5 py-3 text-xs text-slate-400">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {stats.loggedIn} currently logged in · {stats.absent}{" "}
                {absentLabel.toLowerCase()}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <CalendarDays size={13} />
                {view === "DAILY" ? formatShortDate(viewDay) : viewMonth}
              </span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}