import { useEffect, useRef, useState } from "react";
import { Lock, Heart, Coins as CoinsIcon, Maximize2, Minimize2 } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { doc, onSnapshot } from "firebase/firestore";
import { db } from "../firebase/config";
import { useAuth } from "../context/AuthContext";

/* ------------------------------------------------------------------ */
/*  Cake Studio: a customer orders a cake — pick the batter, bake it  */
/*  to golden, frost it, add the toppings, then serve it. The closer  */
/*  it matches the order, the more points and coins you earn.         */
/*  Same session gate / 3-minute lock as the other games.             */
/*                                                                    */
/*  Performance: static scenery, the cake body, the frosting and the  */
/*  order ticket are painted once into off-screen layers and simply   */
/*  blitted each frame. React state is only touched when a value      */
/*  actually changes (never once per frame).                          */
/* ------------------------------------------------------------------ */

const CANVAS_W = 800;
const CANVAS_H = 420;
const LIVES_START = 3;
const SESSION_MS = 180000;
const TAU = Math.PI * 2;

// cake geometry
const CX = 520;
const TOP_Y = 185;
const BODY_H = 95;
const RX = 140;
const RY = 34;

const BAKE_ZONE = [0.52, 0.78];
const BOWL_X = [330, 500, 670];
const MAX_TOPPINGS = 10;
const BRUSH_R = 14;

const FLAVORS = [
  { id: "vanilla", name: "Vanilla", batter: "#f6e3a8", baked: "#e8c36a" },
  { id: "chocolate", name: "Chocolate", batter: "#8a5a37", baked: "#5a3219" },
  { id: "strawberry", name: "Strawberry", batter: "#ffc2d3", baked: "#f08aa8" },
];
const FROSTINGS = [
  { id: "pink", name: "Pink", color: "#ff8fb4" },
  { id: "cream", name: "Cream", color: "#fff4e0" },
  { id: "choc", name: "Chocolate", color: "#6b3a22" },
  { id: "blue", name: "Blueberry", color: "#7fb2ff" },
];
const TOPPINGS = [
  { id: "cherry", name: "Cherry" },
  { id: "strawberry", name: "Strawberry" },
  { id: "sprinkles", name: "Sprinkles" },
  { id: "candle", name: "Candle" },
];
const STEPS = ["Mix", "Bake", "Frost", "Decorate", "Serve"];

/* ---------------- helpers ---------------- */
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rand = n => Math.floor(Math.random() * n);

function hexToRgb(h) {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const toHex = (r, g, b) =>
  "#" + [r, g, b].map(v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join("");
function mixColor(a, b, t) {
  const A = hexToRgb(a);
  const B = hexToRgb(b);
  return toHex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t);
}
// amt: -1 (black) … 0 (same) … +1 (white)
const tone = (c, amt) => (amt >= 0 ? mixColor(c, "#ffffff", amt) : mixColor(c, "#000000", -amt));

function bakeColor(flavor, p) {
  const f = FLAVORS[flavor];
  if (p < 0.6) return mixColor(f.batter, f.baked, p / 0.6);
  if (p < BAKE_ZONE[1]) return f.baked;
  return mixColor(f.baked, "#2a1a12", clamp((p - BAKE_ZONE[1]) / 0.22, 0, 1));
}

function bakeQuality(p) {
  if (p >= BAKE_ZONE[0] && p <= BAKE_ZONE[1]) return 1;
  const d = p < BAKE_ZONE[0] ? BAKE_ZONE[0] - p : p - BAKE_ZONE[1];
  return clamp(1 - d / 0.3, 0, 1);
}

function mulberry32(seed) {
  let a = seed;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function insideCake(x, y) {
  const dx = (x - CX) / RX;
  if (Math.abs(dx) > 1) return false;
  const top = dx * dx + ((y - TOP_Y) / RY) ** 2 <= 1;
  const body = y >= TOP_Y && y <= TOP_Y + BODY_H;
  const bottom = y > TOP_Y + BODY_H && dx * dx + ((y - (TOP_Y + BODY_H)) / RY) ** 2 <= 1;
  return top || body || bottom;
}

function insideTop(x, y) {
  const dx = (x - CX) / (RX - 18);
  const dy = (y - TOP_Y) / (RY - 8);
  return dx * dx + dy * dy <= 1;
}

// the full cake silhouette (top ellipse + side + rounded bottom)
function silhouette(ctx) {
  ctx.beginPath();
  ctx.moveTo(CX + RX, TOP_Y);
  ctx.ellipse(CX, TOP_Y, RX, RY, 0, 0, TAU);
  ctx.rect(CX - RX, TOP_Y, RX * 2, BODY_H);
  ctx.moveTo(CX + RX, TOP_Y + BODY_H);
  ctx.ellipse(CX, TOP_Y + BODY_H, RX, RY, 0, 0, Math.PI);
}

function buildCells() {
  const cells = [];
  for (let x = CX - RX + 7; x < CX + RX; x += 14) {
    for (let y = TOP_Y - RY + 7; y < TOP_Y + BODY_H + RY; y += 14) {
      if (insideCake(x, y)) cells.push({ x, y, c: -1 });
    }
  }
  return cells;
}

function newOrder(n) {
  const kinds = [0, 1, 2, 3].sort(() => Math.random() - 0.5).slice(0, Math.min(3, 1 + Math.floor(n / 2)));
  return {
    flavor: rand(FLAVORS.length),
    frosting: rand(FROSTINGS.length),
    toppings: kinds.map(k => ({
      type: TOPPINGS[k].id,
      count: TOPPINGS[k].id === "sprinkles" ? 1 : 1 + (Math.random() < 0.4 ? 1 : 0),
    })),
  };
}

function createState(n) {
  return {
    n,
    phase: "mix", // mix | pour | bake | frost | decorate | result
    t: 0,
    order: newOrder(n),
    flavor: -1,
    bowl: 0,
    bake: 0,
    bakeDur: Math.max(4.5, 7 - n * 0.2),
    bakedP: 0,
    quality: 0,
    bodyColor: "#e8c36a",
    cells: buildCells(),
    brush: -1,
    selTop: -1,
    placed: [],
    pointer: { x: 0, y: 0, down: false },
    last: null,
    result: null,
    sparks: [],
    steam: [],
    steamT: 0,
    cache: {},
    frost: null,
    deco: null,
  };
}

function getButtons(s) {
  const b = [];
  if (s.phase === "bake") b.push({ id: "take", label: "Take out!", x: CX - 70, y: 358, w: 140, h: 42 });
  if (s.phase === "frost") b.push({ id: "frostdone", label: "Done frosting", x: 560, y: 366, w: 160, h: 38 });
  if (s.phase === "decorate") {
    b.push({ id: "undo", label: "Undo", x: 430, y: 366, w: 90, h: 38 });
    b.push({ id: "serve", label: "Serve!", x: 560, y: 366, w: 160, h: 38 });
  }
  if (s.phase === "result") b.push({ id: "next", label: "Next order", x: CX - 80, y: 366, w: 160, h: 40 });
  return b;
}

/* ---------------- small drawing helpers ---------------- */
const FONT = "system-ui, -apple-system, 'Segoe UI', sans-serif";

function txt(ctx, str, x, y, o = {}) {
  ctx.font = `${o.weight || 600} ${o.size || 13}px ${o.mono ? "ui-monospace, Menlo, monospace" : FONT}`;
  ctx.fillStyle = o.color || "#3b2a20";
  ctx.textAlign = o.align || "left";
  ctx.textBaseline = "middle";
  ctx.fillText(str, x, y);
}

function drawTopping(ctx, type, x, y, s = 1, t = 0, shadow = true) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  if (shadow) {
    ctx.fillStyle = "rgba(40,20,10,.22)";
    ctx.beginPath();
    ctx.ellipse(1, type === "candle" ? 4 : 7, type === "sprinkles" ? 13 : 8, 3, 0, 0, TAU);
    ctx.fill();
  }
  if (type === "cherry") {
    ctx.strokeStyle = "#3d7a2a";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, -5);
    ctx.quadraticCurveTo(4, -14, 9, -15);
    ctx.stroke();
    const g = ctx.createRadialGradient(-3, -3, 1, 0, 0, 9.5);
    g.addColorStop(0, "#ff7a8a");
    g.addColorStop(0.55, "#d7263d");
    g.addColorStop(1, "#8f0f22");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, 8, 0, TAU);
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,.7)";
    ctx.beginPath();
    ctx.ellipse(-3, -3.5, 2.4, 1.6, -0.6, 0, TAU);
    ctx.fill();
  } else if (type === "strawberry") {
    const g = ctx.createLinearGradient(0, -8, 0, 11);
    g.addColorStop(0, "#ff5a6e");
    g.addColorStop(1, "#c4122f");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(-9, -6);
    ctx.quadraticCurveTo(0, -10, 9, -6);
    ctx.quadraticCurveTo(6, 6, 0, 11);
    ctx.quadraticCurveTo(-6, 6, -9, -6);
    ctx.fill();
    ctx.fillStyle = "#3fae5c";
    ctx.beginPath();
    ctx.moveTo(-7, -7);
    ctx.lineTo(-3, -11);
    ctx.lineTo(0, -8);
    ctx.lineTo(3, -11);
    ctx.lineTo(7, -7);
    ctx.lineTo(0, -4);
    ctx.fill();
    ctx.fillStyle = "#ffe9b8";
    [[-3, 0], [3, 1], [0, 5], [-2, -3], [4, -3], [-5, 3]].forEach(([a, b]) => {
      ctx.beginPath();
      ctx.ellipse(a, b, 0.8, 1.2, 0, 0, TAU);
      ctx.fill();
    });
    ctx.fillStyle = "rgba(255,255,255,.35)";
    ctx.beginPath();
    ctx.ellipse(-4, -2, 1.6, 3, 0.4, 0, TAU);
    ctx.fill();
  } else if (type === "sprinkles") {
    const cols = ["#ff5d8f", "#ffd54f", "#4fc3f7", "#7bd88f", "#b388ff", "#ff9f43", "#ff5d8f", "#4fc3f7"];
    cols.forEach((c, i) => {
      ctx.save();
      ctx.rotate(i * 0.8);
      ctx.fillStyle = c;
      ctx.beginPath();
      ctx.roundRect(5 + (i % 3) * 2, -1.2, 6, 2.6, 1.3);
      ctx.fill();
      ctx.restore();
    });
  } else if (type === "candle") {
    const flick = Math.sin(t * 10) * 1.2;
    const glow = ctx.createRadialGradient(0, -23, 1, 0, -23, 16);
    glow.addColorStop(0, "rgba(255,200,80,.55)");
    glow.addColorStop(1, "rgba(255,200,80,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(-16, -40, 32, 34);
    const g = ctx.createLinearGradient(-3, 0, 3, 0);
    g.addColorStop(0, "#29a8e0");
    g.addColorStop(0.5, "#7fd6fb");
    g.addColorStop(1, "#1d8cc0");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.roundRect(-3, -18, 6, 22, 1.5);
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,.75)";
    ctx.fillRect(-3, -14, 6, 2.5);
    ctx.fillRect(-3, -8, 6, 2.5);
    ctx.fillStyle = "#3b2a20";
    ctx.fillRect(-0.5, -21, 1, 3);
    ctx.fillStyle = "#ff9d00";
    ctx.beginPath();
    ctx.ellipse(0, -24, 3.2, 5.5 + flick, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = "#fff1a8";
    ctx.beginPath();
    ctx.ellipse(0, -23, 1.5, 3, 0, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

function drawButton(ctx, b) {
  ctx.fillStyle = "rgba(60,25,5,.35)";
  ctx.beginPath();
  ctx.roundRect(b.x, b.y + 4, b.w, b.h, 12);
  ctx.fill();
  const g = ctx.createLinearGradient(0, b.y, 0, b.y + b.h);
  if (b.id === "undo") {
    g.addColorStop(0, "#a98274");
    g.addColorStop(1, "#7b5547");
  } else {
    g.addColorStop(0, "#ff9a56");
    g.addColorStop(1, "#ee6a1c");
  }
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.roundRect(b.x, b.y, b.w, b.h, 12);
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,.22)";
  ctx.beginPath();
  ctx.roundRect(b.x + 3, b.y + 2, b.w - 6, b.h / 2 - 2, [10, 10, 4, 4]);
  ctx.fill();
  txt(ctx, b.label, b.x + b.w / 2, b.y + b.h / 2 + 1, { size: 14, weight: 700, color: "#fff", align: "center" });
}

/* ================================================================== */

export default function CakeGame() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const canvas = useRef(null);
  const wrapperRef = useRef(null);
  const [session, setSession] = useState(null);
  const [locked, setLocked] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const [status, setStatus] = useState("playing"); // playing | gameOver
  const [score, setScore] = useState(0);
  const [coinsCollected, setCoinsCollected] = useState(0);
  const [lives, setLives] = useState(LIVES_START);
  const [cakes, setCakes] = useState(0);
  const [best, setBest] = useState(0);
  const [timeLeft, setTimeLeft] = useState(null);

  const g = useRef(null);
  const livesRef = useRef(LIVES_START);
  const cakesRef = useRef(0);
  const bestCake = useRef(0);
  const lastT = useRef(0);
  const lastSec = useRef(-1);
  const dprRef = useRef(1);
  const layers = useRef({}); // static off-screen layers (background, shading)

  /* ---------------- firebase session gate ---------------- */
  useEffect(() => {
    if (!user?.uid) return;
    return onSnapshot(doc(db, "gameSessions", user.uid), snap =>
      setSession(snap.exists() ? snap.data() : null)
    );
  }, [user?.uid]);

  /* ---------------- fullscreen mode ---------------- */
  useEffect(() => {
    const handler = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", handler);
    return () => document.removeEventListener("fullscreenchange", handler);
  }, []);

  async function toggleFullscreen() {
    const el = wrapperRef.current;
    if (!el) return;
    try {
      if (!document.fullscreenElement) {
        await el.requestFullscreen?.();
      } else {
        await document.exitFullscreen?.();
      }
    } catch (err) {
      console.error("Fullscreen error:", err);
    }
  }

  /* ---------------- crisp canvas (device pixel ratio) ---------------- */
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    dprRef.current = dpr;
    c.width = Math.round(CANVAS_W * dpr);
    c.height = Math.round(CANVAS_H * dpr);
    layers.current = {};
  }, []);

  /* ---------------- (re)start a run ---------------- */
  function resetRun() {
    g.current = createState(0);
    livesRef.current = LIVES_START;
    cakesRef.current = 0;
    bestCake.current = 0;
    setScore(0);
    setCoinsCollected(0);
    setLives(LIVES_START);
    setCakes(0);
    setStatus("playing");
  }

  useEffect(() => { resetRun(); }, []);

  /* ---------------- main loop ---------------- */
  useEffect(() => {
    const started = session?.startedAt?.toMillis?.() || 0;
    if (!started) return;

    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (!ctx) return;

    let frame;
    lastT.current = performance.now();

    const loop = now => {
      const dt = Math.min(0.05, (now - lastT.current) / 1000 || 0);
      lastT.current = now;

      const remainMs = started + SESSION_MS - Date.now();
      const sec = Math.max(0, Math.ceil(remainMs / 1000));
      // only touch React state when the displayed second actually changes
      if (sec !== lastSec.current) {
        lastSec.current = sec;
        setTimeLeft(sec);
      }
      if (remainMs <= 0) {
        setLocked(true);
        return;
      }

      if (status === "playing") update(dt);

      draw(ctx);
      frame = requestAnimationFrame(loop);
    };

    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, status]);

  /* ---------------- layers ---------------- */
  function makeLayer() {
    const dpr = dprRef.current;
    const c = document.createElement("canvas");
    c.width = Math.round(CANVAS_W * dpr);
    c.height = Math.round(CANVAS_H * dpr);
    const x = c.getContext("2d");
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { c, x };
  }
  const blit = (ctx, L) => ctx.drawImage(L.c, 0, 0, CANVAS_W, CANVAS_H);

  function cached(s, key, build) {
    if (!s.cache[key]) {
      const L = makeLayer();
      build(L.x);
      s.cache[key] = L;
    }
    return s.cache[key];
  }

  /* ---------------- game logic ---------------- */
  function update(dt) {
    const s = g.current;
    if (!s) return;
    s.t += dt;

    if (s.phase === "pour" && s.t > 0.9) {
      s.phase = "bake";
      s.t = 0;
      s.bake = 0;
    } else if (s.phase === "bake") {
      s.bake += dt / s.bakeDur;
      if (s.bake >= 1) takeOut();

      if (s.bake > 0.3) {
        s.steamT += dt;
        if (s.steamT > 0.1) {
          s.steamT = 0;
          s.steam.push({
            x: CX - 90 + Math.random() * 180,
            y: 134,
            vx: (Math.random() - 0.5) * 0.3,
            vy: -0.5 - Math.random() * 0.4,
            r: 6 + Math.random() * 6,
            life: 60,
          });
        }
      }
    }

    if (s.steam.length) {
      s.steam = s.steam
        .map(p => ({ ...p, x: p.x + p.vx, y: p.y + p.vy, r: p.r + 0.12, life: p.life - 1 }))
        .filter(p => p.life > 0);
    }
    if (s.sparks.length) {
      s.sparks = s.sparks
        .map(p => ({ ...p, x: p.x + p.vx, y: p.y + p.vy, vy: p.vy + 0.08, life: p.life - 1 }))
        .filter(p => p.life > 0);
    }
  }

  function takeOut() {
    const s = g.current;
    const p = clamp(s.bake, 0, 1);
    s.bakedP = p;
    s.quality = bakeQuality(p);
    s.bodyColor = bakeColor(s.flavor, p);
    s.steam = [];
    s.cache.body = renderBody(s.bodyColor);

    // frosting layer — permanently clipped to the cake silhouette
    s.frost = makeLayer();
    s.frost.x.save();
    silhouette(s.frost.x);
    s.frost.x.clip();

    s.phase = "frost";
    s.t = 0;
  }

  function finalizeFrosting(s) {
    const counts = FROSTINGS.map(() => 0);
    s.cells.forEach(c => { if (c.c >= 0) counts[c.c] += 1; });
    const covered = counts.reduce((a, b) => a + b, 0);
    if (covered / s.cells.length < 0.4) return;
    const color = FROSTINGS[counts.indexOf(Math.max(...counts))].color;

    // drips running down the side
    const fx = s.frost.x;
    for (let i = 0; i < 10; i++) {
      const px = CX - RX + 22 + i * ((RX * 2 - 44) / 9) + (Math.random() - 0.5) * 8;
      const dx = (px - CX) / RX;
      const ry = TOP_Y + RY * Math.sqrt(Math.max(0, 1 - dx * dx));
      const len = 10 + Math.random() * 30;
      fx.fillStyle = tone(color, -0.25);
      fx.beginPath();
      fx.roundRect(px - 5.5 + 1.5, ry - 8 + 2, 11, len + 8, 5.5);
      fx.fill();
      fx.fillStyle = color;
      fx.beginPath();
      fx.roundRect(px - 5.5, ry - 8, 11, len + 8, 5.5);
      fx.fill();
      fx.fillStyle = "rgba(255,255,255,.35)";
      fx.beginPath();
      fx.roundRect(px - 3, ry - 2, 2.2, len * 0.7, 1.1);
      fx.fill();
    }

    // piped rosettes along the front rim
    s.deco = makeLayer();
    const dx = s.deco.x;
    for (let i = 0; i < 15; i++) {
      const a = 0.1 + i * ((Math.PI - 0.2) / 14);
      const px = CX + Math.cos(a) * (RX - 8);
      const py = TOP_Y + Math.sin(a) * (RY - 2);
      dx.fillStyle = tone(color, -0.3);
      dx.beginPath();
      dx.arc(px + 1, py + 2.5, 9, 0, TAU);
      dx.fill();
      dx.fillStyle = color;
      dx.beginPath();
      dx.arc(px, py, 8, 0, TAU);
      dx.fill();
      dx.fillStyle = tone(color, 0.08);
      dx.beginPath();
      dx.arc(px, py - 3, 5.5, 0, TAU);
      dx.fill();
      dx.fillStyle = "rgba(255,255,255,.55)";
      dx.beginPath();
      dx.arc(px - 2, py - 5, 2.2, 0, TAU);
      dx.fill();
    }
  }

  function finishCake() {
    const s = g.current;
    const o = s.order;

    const flavorPts = s.flavor === o.flavor ? 25 : 0;
    const bakePts = 15 * s.quality;

    const covered = s.cells.filter(c => c.c >= 0);
    const coverage = covered.length / s.cells.length;
    const right = covered.filter(c => c.c === o.frosting).length;
    const colorOk = covered.length ? right / covered.length : 0;
    const frostPts = 30 * Math.min(1, coverage / 0.85) * colorOk;

    const placedCount = {};
    s.placed.forEach(p => { placedCount[p.type] = (placedCount[p.type] || 0) + 1; });
    let frac = 0;
    let extras = 0;
    o.toppings.forEach(t => {
      const n = placedCount[t.type] || 0;
      frac += Math.min(n, t.count) / t.count;
      extras += Math.max(0, n - t.count);
      delete placedCount[t.type];
    });
    frac /= o.toppings.length;
    Object.values(placedCount).forEach(n => { extras += n; });
    const topPts = 30 * clamp(frac - 0.12 * extras, 0, 1);

    const total = Math.round(flavorPts + bakePts + frostPts + topPts);
    const stars = total >= 85 ? 3 : total >= 60 ? 2 : total >= 40 ? 1 : 0;

    s.result = {
      flavor: Math.round(flavorPts),
      bake: Math.round(bakePts),
      frost: Math.round(frostPts),
      toppings: Math.round(topPts),
      total,
      stars,
    };
    s.phase = "result";
    s.t = 0;

    if (total >= 60) {
      for (let i = 0; i < 40; i++) {
        s.sparks.push({
          x: CX,
          y: TOP_Y - 20,
          vx: (Math.random() - 0.5) * 7,
          vy: -Math.random() * 6 - 1,
          life: 50 + Math.random() * 30,
          hue: rand(360),
        });
      }
    }

    cakesRef.current += 1;
    bestCake.current = Math.max(bestCake.current, total);
    setCakes(cakesRef.current);
    setScore(v => v + total);
    setCoinsCollected(v => v + Math.round(total / 10));
    setBest(bestCake.current);

    if (total < 40) {
      livesRef.current = Math.max(0, livesRef.current - 1);
      setLives(livesRef.current);
    }
  }

  function nextOrder() {
    if (livesRef.current <= 0) {
      setStatus("gameOver");
      return;
    }
    g.current = createState(cakesRef.current);
  }

  // frosting: stamp soft, glossy blobs along the stroke and mark the scoring cells
  function paintStroke(x, y) {
    const s = g.current;
    if (s.brush < 0 || !s.frost) return;
    const from = s.last || { x, y };
    const d = Math.hypot(x - from.x, y - from.y);
    const steps = Math.max(1, Math.ceil(d / 6));
    const color = FROSTINGS[s.brush].color;
    const fx = s.frost.x;

    for (let i = 1; i <= steps; i++) {
      const px = from.x + ((x - from.x) * i) / steps;
      const py = from.y + ((y - from.y) * i) / steps;
      if (!insideCake(px, py)) continue;

      fx.fillStyle = tone(color, -0.25);
      fx.beginPath();
      fx.arc(px + 1.5, py + 3, BRUSH_R, 0, TAU);
      fx.fill();
      fx.fillStyle = color;
      fx.beginPath();
      fx.arc(px, py, BRUSH_R - 1, 0, TAU);
      fx.fill();
      fx.globalAlpha = 0.5;
      fx.fillStyle = tone(color, 0.4);
      fx.beginPath();
      fx.arc(px - 3.5, py - 4, 5, 0, TAU);
      fx.fill();
      fx.globalAlpha = 1;

      for (const cell of s.cells) {
        if (Math.hypot(cell.x - px, cell.y - py) < BRUSH_R + 2) cell.c = s.brush;
      }
    }
    s.last = { x, y };
  }

  function handleButton(id) {
    const s = g.current;
    if (id === "take") takeOut();
    else if (id === "frostdone") { finalizeFrosting(s); s.phase = "decorate"; s.t = 0; }
    else if (id === "undo") s.placed.pop();
    else if (id === "serve") finishCake();
    else if (id === "next") nextOrder();
  }

  /* ---------------- pointer input (mouse + touch) ---------------- */
  function toCanvas(e) {
    const r = canvas.current.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) * CANVAS_W) / r.width,
      y: ((e.clientY - r.top) * CANVAS_H) / r.height,
    };
  }

  function onDown(e) {
    const s = g.current;
    if (!s || status !== "playing") return;
    const { x, y } = toCanvas(e);
    s.pointer = { x, y, down: true };
    s.last = null;

    const btn = getButtons(s).find(b => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
    if (btn) { handleButton(btn.id); return; }

    if (s.phase === "mix") {
      BOWL_X.forEach((bx, i) => {
        if (Math.abs(x - bx) < 62 && y > 300 && y < 400) {
          s.flavor = i;
          s.bowl = bx;
          s.phase = "pour";
          s.t = 0;
        }
      });
    } else if (s.phase === "frost") {
      FROSTINGS.forEach((_, i) => {
        if (Math.hypot(x - (48 + i * 58), y - 372) < 24) s.brush = i;
      });
      if (insideCake(x, y)) paintStroke(x, y);
    } else if (s.phase === "decorate") {
      TOPPINGS.forEach((_, i) => {
        if (Math.hypot(x - (48 + i * 58), y - 372) < 24) s.selTop = i;
      });
      if (s.selTop >= 0 && insideTop(x, y) && s.placed.length < MAX_TOPPINGS) {
        s.placed.push({ type: TOPPINGS[s.selTop].id, x, y });
      }
    }
  }

  function onMove(e) {
    const s = g.current;
    if (!s || status !== "playing") return;
    const { x, y } = toCanvas(e);
    s.pointer.x = x;
    s.pointer.y = y;
    if (s.phase === "frost" && s.pointer.down && insideCake(x, y)) paintStroke(x, y);
  }

  function onUp() {
    if (!g.current) return;
    g.current.pointer.down = false;
    g.current.last = null;
  }

  /* ================================================================ */
  /*  DRAWING                                                         */
  /* ================================================================ */

  function draw(ctx) {
    const s = g.current;
    if (!s) return;
    const dpr = dprRef.current;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const time = performance.now() / 1000;

    if (!layers.current.bg) layers.current.bg = buildBackground();
    blit(ctx, layers.current.bg);

    const stepIdx = { mix: 0, pour: 0, bake: 1, frost: 2, decorate: 3, result: 4 }[s.phase];
    blit(ctx, cached(s, `steps${stepIdx}`, x => drawSteps(x, stepIdx)));
    blit(ctx, cached(s, "ticket", x => drawTicket(x, s)));

    drawCustomer(ctx, s, time);

    if (s.phase === "mix") drawMix(ctx, s);
    else if (s.phase === "pour") drawPour(ctx, s);
    else if (s.phase === "bake") drawOven(ctx, s);
    else drawCake(ctx, s, time);

    if (s.phase === "frost") drawPalette(ctx, s);
    if (s.phase === "decorate") drawTray(ctx, s, time);

    getButtons(s).forEach(b => drawButton(ctx, b));
    drawHint(ctx, s);
    if (s.phase === "result") blit(ctx, cached(s, "result", x => drawResultCard(x, s)));

    for (const p of s.sparks) {
      ctx.fillStyle = `hsla(${p.hue}, 90%, 60%, ${Math.max(0, p.life / 60)})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 3, 0, TAU);
      ctx.fill();
    }
  }

  /* ---------- static scenery (drawn once) ---------- */
  function buildBackground() {
    const L = makeLayer();
    const x = L.x;

    // tiled wall
    x.fillStyle = "#ffeef3";
    x.fillRect(0, 0, CANVAS_W, 300);
    for (let r = 0; r < 12; r++) {
      for (let c = -1; c < 16; c++) {
        const tx = c * 54 + (r % 2 ? 27 : 0);
        const ty = r * 26;
        x.fillStyle = (r + c) % 5 === 0 ? "#fff9fb" : "#fff3f6";
        x.beginPath();
        x.roundRect(tx + 1.5, ty + 1.5, 51, 23, 3);
        x.fill();
      }
    }
    x.strokeStyle = "rgba(205,150,165,.22)";
    x.lineWidth = 1;
    for (let r = 0; r <= 12; r++) {
      x.beginPath();
      x.moveTo(0, r * 26);
      x.lineTo(CANVAS_W, r * 26);
      x.stroke();
    }

    // soft light + vignette
    const light = x.createRadialGradient(CX, 150, 20, CX, 150, 460);
    light.addColorStop(0, "rgba(255,255,255,.55)");
    light.addColorStop(1, "rgba(255,200,215,0)");
    x.fillStyle = light;
    x.fillRect(0, 0, CANVAS_W, 300);

    // utensil rack
    x.fillStyle = "#8d6e63";
    x.beginPath();
    x.roundRect(290, 50, 230, 6, 3);
    x.fill();
    // whisk
    x.strokeStyle = "#b8bec7";
    x.lineWidth = 2;
    [-6, -3, 0, 3, 6].forEach(o => {
      x.beginPath();
      x.moveTo(330, 56);
      x.quadraticCurveTo(330 + o * 2.4, 82, 330 + o * 0.6, 94);
      x.stroke();
    });
    x.fillStyle = "#6d4c41";
    x.fillRect(328, 56, 4, 12);
    // ladle
    x.strokeStyle = "#b8bec7";
    x.lineWidth = 3;
    x.beginPath();
    x.moveTo(390, 56);
    x.lineTo(390, 88);
    x.stroke();
    x.fillStyle = "#b8bec7";
    x.beginPath();
    x.ellipse(390, 94, 9, 7, 0, 0, TAU);
    x.fill();
    // spatula
    x.fillStyle = "#6d4c41";
    x.fillRect(448, 56, 4, 30);
    x.fillStyle = "#ff8fb4";
    x.beginPath();
    x.roundRect(440, 84, 20, 22, 4);
    x.fill();

    // shelf with jars
    x.fillStyle = "#c58a5a";
    x.beginPath();
    x.roundRect(600, 62, 190, 9, 3);
    x.fill();
    x.fillStyle = "rgba(0,0,0,.12)";
    x.fillRect(600, 71, 190, 3);
    ["#ff8fb4", "#ffd54f", "#7fb2ff", "#7bd88f"].forEach((c, i) => {
      const jx = 612 + i * 44;
      x.fillStyle = "rgba(255,255,255,.8)";
      x.beginPath();
      x.roundRect(jx, 32, 30, 30, 6);
      x.fill();
      x.fillStyle = c;
      x.beginPath();
      x.roundRect(jx + 2, 40, 26, 20, 4);
      x.fill();
      x.fillStyle = "#c58a5a";
      x.fillRect(jx + 4, 28, 22, 5);
      x.fillStyle = "rgba(255,255,255,.55)";
      x.fillRect(jx + 5, 43, 4, 14);
    });

    // wooden counter
    const wood = x.createLinearGradient(0, 300, 0, 420);
    wood.addColorStop(0, "#d8a06b");
    wood.addColorStop(1, "#a9693c");
    x.fillStyle = wood;
    x.fillRect(0, 300, CANVAS_W, 120);
    const rng = mulberry32(42);
    for (let i = 0; i < 46; i++) {
      x.strokeStyle = `rgba(90,50,20,${0.05 + rng() * 0.08})`;
      x.lineWidth = 1 + rng() * 1.2;
      const gy = 306 + rng() * 112;
      x.beginPath();
      x.moveTo(rng() * 200, gy);
      x.bezierCurveTo(250, gy + (rng() - 0.5) * 6, 520, gy + (rng() - 0.5) * 6, 800, gy + (rng() - 0.5) * 4);
      x.stroke();
    }
    x.fillStyle = "#e8b887";
    x.fillRect(0, 300, CANVAS_W, 6);
    x.fillStyle = "rgba(0,0,0,.18)";
    x.fillRect(0, 306, CANVAS_W, 3);
    x.fillStyle = "rgba(255,255,255,.12)";
    x.fillRect(0, 300, CANVAS_W, 1.5);

    return L;
  }

  function drawSteps(x, idx) {
    const w = 90;
    const gap = 8;
    const start = (CANVAS_W - (STEPS.length * w + (STEPS.length - 1) * gap)) / 2;
    STEPS.forEach((name, i) => {
      const bx = start + i * (w + gap);
      x.fillStyle = "rgba(60,25,5,.12)";
      x.beginPath();
      x.roundRect(bx, 12, w, 26, 13);
      x.fill();
      x.fillStyle = i === idx ? "#f47732" : i < idx ? "#ffb98a" : "rgba(255,255,255,.85)";
      x.beginPath();
      x.roundRect(bx, 10, w, 26, 13);
      x.fill();
      txt(x, `${i + 1}. ${name}`, bx + w / 2, 24, {
        size: 12,
        align: "center",
        color: i <= idx ? "#fff" : "#8a6f5e",
      });
    });
  }

  function drawTicket(x, s) {
    const o = s.order;
    x.fillStyle = "rgba(60,25,5,.18)";
    x.beginPath();
    x.roundRect(16, 56, 210, 150, 12);
    x.fill();
    x.fillStyle = "#fffdf6";
    x.beginPath();
    x.roundRect(14, 50, 210, 150, 12);
    x.fill();
    const hg = x.createLinearGradient(0, 50, 0, 76);
    hg.addColorStop(0, "#ff8c4a");
    hg.addColorStop(1, "#f06a20");
    x.fillStyle = hg;
    x.beginPath();
    x.roundRect(14, 50, 210, 26, [12, 12, 0, 0]);
    x.fill();
    txt(x, `ORDER #${s.n + 1}`, 28, 63, { size: 12, color: "#fff", weight: 700 });
    // perforation
    x.fillStyle = "#f3ece0";
    for (let i = 0; i < 10; i++) {
      x.beginPath();
      x.arc(24 + i * 20, 200, 5, 0, Math.PI);
      x.fill();
    }

    txt(x, "Cake", 28, 94, { size: 12, color: "#8a6f5e" });
    const fg = x.createRadialGradient(90, 92, 1, 92, 94, 8);
    fg.addColorStop(0, tone(FLAVORS[o.flavor].baked, 0.3));
    fg.addColorStop(1, FLAVORS[o.flavor].baked);
    x.fillStyle = fg;
    x.beginPath();
    x.arc(92, 94, 7, 0, TAU);
    x.fill();
    txt(x, FLAVORS[o.flavor].name, 106, 94, { size: 12 });

    txt(x, "Frosting", 28, 118, { size: 12, color: "#8a6f5e" });
    x.fillStyle = FROSTINGS[o.frosting].color;
    x.strokeStyle = "rgba(0,0,0,.2)";
    x.lineWidth = 1;
    x.beginPath();
    x.arc(92, 118, 7, 0, TAU);
    x.fill();
    x.stroke();
    txt(x, FROSTINGS[o.frosting].name, 106, 118, { size: 12 });

    txt(x, "Toppings", 28, 142, { size: 12, color: "#8a6f5e" });
    o.toppings.forEach((t, i) => {
      const bx = 44 + i * 62;
      drawTopping(x, t.type, bx, 174, 1, 0, false);
      txt(x, `×${t.count}`, bx + 16, 174, { size: 12 });
    });
  }

  function drawResultCard(x, s) {
    const r = s.result;
    x.fillStyle = "rgba(60,25,5,.18)";
    x.beginPath();
    x.roundRect(16, 218, 210, 138, 12);
    x.fill();
    x.fillStyle = "#fffdf6";
    x.beginPath();
    x.roundRect(14, 212, 210, 138, 12);
    x.fill();

    for (let i = 0; i < 3; i++) {
      x.fillStyle = i < r.stars ? "#ffc107" : "#e3ddd2";
      x.beginPath();
      const sx = 74 + i * 38;
      for (let k = 0; k < 10; k++) {
        const ang = -Math.PI / 2 + (k * Math.PI) / 5;
        const rad = k % 2 === 0 ? 13 : 6;
        const px = sx + Math.cos(ang) * rad;
        const py = 236 + Math.sin(ang) * rad;
        if (k === 0) x.moveTo(px, py);
        else x.lineTo(px, py);
      }
      x.closePath();
      x.fill();
    }

    [
      ["Batter", r.flavor, 25],
      ["Baking", r.bake, 15],
      ["Frosting", r.frost, 30],
      ["Toppings", r.toppings, 30],
    ].forEach(([name, v, max], i) => {
      const y = 264 + i * 17;
      txt(x, name, 28, y, { size: 12, color: "#8a6f5e" });
      txt(x, `${v}/${max}`, 208, y, { size: 12, align: "right" });
    });
    txt(x, `Total  ${r.total}`, 28, 338, { size: 14, weight: 800, color: "#f47732" });
  }

  /* ---------- customer ---------- */
  function drawCustomer(ctx, s, time) {
    const bob = Math.sin(time * 2) * 1.2;
    const mood = s.result ? (s.result.stars >= 2 ? "happy" : s.result.stars === 1 ? "ok" : "sad") : "wait";
    const x0 = 748;

    // body
    const bg = ctx.createLinearGradient(x0 - 26, 0, x0 + 26, 0);
    bg.addColorStop(0, "#5a7ae0");
    bg.addColorStop(0.5, "#7c98f5");
    bg.addColorStop(1, "#4a68c8");
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.roundRect(x0 - 27, 238 + bob, 54, 70, [18, 18, 0, 0]);
    ctx.fill();
    // collar
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.moveTo(x0 - 9, 238 + bob);
    ctx.lineTo(x0, 252 + bob);
    ctx.lineTo(x0 + 9, 238 + bob);
    ctx.fill();
    // head
    const hy = 212 + bob;
    const sg = ctx.createRadialGradient(x0 - 6, hy - 6, 2, x0, hy, 26);
    sg.addColorStop(0, "#ffdcb8");
    sg.addColorStop(1, "#eeb98d");
    ctx.fillStyle = sg;
    ctx.beginPath();
    ctx.arc(x0, hy, 23, 0, TAU);
    ctx.fill();
    // hair
    ctx.fillStyle = "#3b2a20";
    ctx.beginPath();
    ctx.arc(x0, hy - 3, 24, Math.PI * 1.05, Math.PI * 1.95);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(x0 - 14, hy - 12, 9, 7, -0.5, 0, TAU);
    ctx.fill();
    // eyes
    ctx.fillStyle = "#2a1d16";
    const blink = Math.floor(time * 10) % 40 === 0;
    ctx.beginPath();
    ctx.ellipse(x0 - 8, hy + 1, 2.4, blink ? 0.5 : 3, 0, 0, TAU);
    ctx.ellipse(x0 + 8, hy + 1, 2.4, blink ? 0.5 : 3, 0, 0, TAU);
    ctx.fill();
    // cheeks
    ctx.fillStyle = "rgba(255,120,120,.35)";
    ctx.beginPath();
    ctx.ellipse(x0 - 14, hy + 8, 4.5, 3, 0, 0, TAU);
    ctx.ellipse(x0 + 14, hy + 8, 4.5, 3, 0, 0, TAU);
    ctx.fill();
    // mouth
    ctx.strokeStyle = "#7a3b2a";
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.beginPath();
    if (mood === "happy") {
      ctx.fillStyle = "#7a3b2a";
      ctx.arc(x0, hy + 10, 6, 0, Math.PI);
      ctx.closePath();
      ctx.fill();
    } else if (mood === "sad") {
      ctx.arc(x0, hy + 17, 5, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();
    } else if (mood === "ok") {
      ctx.moveTo(x0 - 5, hy + 13);
      ctx.lineTo(x0 + 5, hy + 13);
      ctx.stroke();
    } else {
      ctx.arc(x0, hy + 10, 5, 0.15 * Math.PI, 0.85 * Math.PI);
      ctx.stroke();
    }

    // speech bubble with the verdict
    if (s.result) {
      const words = ["Yuck!", "Hmm…", "Yum!", "Perfect!"][s.result.stars];
      ctx.fillStyle = "#fff";
      ctx.strokeStyle = "rgba(0,0,0,.12)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(x0 - 44, 148, 88, 30, 12);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x0 - 6, 177);
      ctx.lineTo(x0 + 2, 187);
      ctx.lineTo(x0 + 6, 177);
      ctx.fill();
      txt(ctx, words, x0, 163, { size: 13, weight: 800, align: "center", color: s.result.stars >= 2 ? "#e0561a" : "#6b5a52" });
    }
  }

  /* ---------- mixing ---------- */
  function drawPan(ctx, level, batter) {
    ctx.fillStyle = "rgba(40,20,10,.28)";
    ctx.beginPath();
    ctx.ellipse(CX, TOP_Y + 108, RX + 22, 17, 0, 0, TAU);
    ctx.fill();

    const og = ctx.createLinearGradient(CX - RX, 0, CX + RX, 0);
    og.addColorStop(0, "#7d858f");
    og.addColorStop(0.3, "#cbd2da");
    og.addColorStop(0.55, "#a4acb6");
    og.addColorStop(1, "#7a828c");
    ctx.fillStyle = og;
    ctx.beginPath();
    ctx.roundRect(CX - RX, TOP_Y + 20, RX * 2, 84, 12);
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,.35)";
    ctx.fillRect(CX - RX + 10, TOP_Y + 22, RX * 2 - 20, 2.5);

    const ig = ctx.createLinearGradient(0, TOP_Y + 28, 0, TOP_Y + 96);
    ig.addColorStop(0, "#8c949e");
    ig.addColorStop(1, "#c3cad2");
    ctx.fillStyle = ig;
    ctx.beginPath();
    ctx.roundRect(CX - RX + 8, TOP_Y + 28, RX * 2 - 16, 68, 8);
    ctx.fill();

    if (level > 0) {
      const h = 60 * level;
      const bgd = ctx.createLinearGradient(0, TOP_Y + 94 - h, 0, TOP_Y + 94);
      bgd.addColorStop(0, tone(batter, 0.12));
      bgd.addColorStop(1, tone(batter, -0.12));
      ctx.fillStyle = bgd;
      ctx.beginPath();
      ctx.roundRect(CX - RX + 10, TOP_Y + 94 - h, RX * 2 - 20, h, 6);
      ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,.35)";
      ctx.fillRect(CX - RX + 16, TOP_Y + 94 - h + 2, RX * 2 - 32, 2.5);
    }
  }

  function drawBowl(ctx, x, y, color, label, tilt = 0, hover = false) {
    if (tilt === 0) {
      ctx.fillStyle = "rgba(40,20,10,.28)";
      ctx.beginPath();
      ctx.ellipse(x, y + 44, 52, 9, 0, 0, TAU);
      ctx.fill();
    }
    ctx.save();
    ctx.translate(x, y - (hover ? 5 : 0));
    ctx.rotate(tilt);

    const bg = ctx.createLinearGradient(-52, 0, 52, 0);
    bg.addColorStop(0, "#d4dae2");
    bg.addColorStop(0.35, "#ffffff");
    bg.addColorStop(1, "#c3cad4");
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.ellipse(0, 0, 52, 42, 0, 0, Math.PI);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "rgba(120,130,145,.5)";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.ellipse(0, 0, 52, 14, 0, 0, TAU);
    ctx.fill();
    ctx.stroke();

    const sg = ctx.createRadialGradient(-12, -2, 2, 0, 0, 46);
    sg.addColorStop(0, tone(color, 0.25));
    sg.addColorStop(1, tone(color, -0.1));
    ctx.fillStyle = sg;
    ctx.beginPath();
    ctx.ellipse(0, 0, 46, 11, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,.4)";
    ctx.beginPath();
    ctx.ellipse(-14, -3, 12, 2.6, 0, 0, TAU);
    ctx.fill();

    // wooden spoon
    ctx.strokeStyle = "#a9753f";
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(14, 0);
    ctx.lineTo(38, -30);
    ctx.stroke();
    ctx.fillStyle = "#b9834c";
    ctx.beginPath();
    ctx.ellipse(13, 1, 7, 4, 0.5, 0, TAU);
    ctx.fill();
    ctx.restore();

    if (label) txt(ctx, label, x, y + 62, { size: 12, align: "center", color: "#fff", weight: 700 });
  }

  function drawMix(ctx, s) {
    drawPan(ctx, 0, "#fff");
    BOWL_X.forEach((bx, i) => {
      const hover = Math.abs(s.pointer.x - bx) < 62 && s.pointer.y > 300 && s.pointer.y < 400;
      drawBowl(ctx, bx, 340, FLAVORS[i].batter, FLAVORS[i].name, 0, hover);
    });
  }

  function drawPour(ctx, s) {
    const f = FLAVORS[s.flavor];
    const k = clamp(s.t / 0.9, 0, 1);
    drawPan(ctx, k, f.batter);
    BOWL_X.forEach((bx, i) => {
      if (i !== s.flavor) drawBowl(ctx, bx, 340, FLAVORS[i].batter, FLAVORS[i].name);
    });
    drawBowl(ctx, s.bowl, 300, f.batter, "", -0.5 * Math.sin(k * Math.PI));
    if (k < 0.85) {
      const sg = ctx.createLinearGradient(0, 250, 0, TOP_Y + 40);
      sg.addColorStop(0, tone(f.batter, 0.15));
      sg.addColorStop(1, f.batter);
      ctx.strokeStyle = sg;
      ctx.lineWidth = 8;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(s.bowl - 40, 295);
      ctx.quadraticCurveTo(CX + 40, 250, CX, TOP_Y + 40);
      ctx.stroke();
      // splash ripples
      ctx.strokeStyle = "rgba(255,255,255,.4)";
      ctx.lineWidth = 1.5;
      for (let i = 0; i < 2; i++) {
        const rr = ((s.t * 40 + i * 9) % 18) + 4;
        ctx.beginPath();
        ctx.ellipse(CX, TOP_Y + 94 - 60 * k, rr, rr * 0.28, 0, 0, TAU);
        ctx.stroke();
      }
    }
  }

  /* ---------- oven ---------- */
  function drawOven(ctx, s, time) {
    const t = performance.now() / 1000;
    // body
    const bg = ctx.createLinearGradient(CX - 165, 0, CX + 165, 0);
    bg.addColorStop(0, "#8d949e");
    bg.addColorStop(0.2, "#e9edf2");
    bg.addColorStop(0.55, "#bfc6cf");
    bg.addColorStop(1, "#858c96");
    ctx.fillStyle = "rgba(40,20,10,.28)";
    ctx.beginPath();
    ctx.ellipse(CX, 326, 175, 12, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.roundRect(CX - 165, 132, 330, 192, 18);
    ctx.fill();

    // control panel
    ctx.fillStyle = "#2b2f36";
    ctx.beginPath();
    ctx.roundRect(CX - 165, 132, 330, 36, [18, 18, 0, 0]);
    ctx.fill();
    ctx.fillStyle = "#0b1a10";
    ctx.beginPath();
    ctx.roundRect(CX - 58, 139, 116, 22, 4);
    ctx.fill();
    const left = Math.max(0, (1 - s.bake) * s.bakeDur);
    txt(ctx, `180°C  ${String(Math.floor(left / 60)).padStart(2, "0")}:${String(Math.floor(left % 60)).padStart(2, "0")}`, CX, 150, {
      size: 12, mono: true, align: "center", color: "#5dff8a", weight: 700,
    });
    [-128, -100, 100, 128].forEach(dx => {
      const kg = ctx.createRadialGradient(CX + dx - 2, 146, 1, CX + dx, 150, 10);
      kg.addColorStop(0, "#f2f4f7");
      kg.addColorStop(1, "#8a919b");
      ctx.fillStyle = kg;
      ctx.beginPath();
      ctx.arc(CX + dx, 150, 8, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = "#2b2f36";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(CX + dx, 150);
      ctx.lineTo(CX + dx + 3, 145);
      ctx.stroke();
    });

    // door frame + glass
    ctx.fillStyle = "#3a3f47";
    ctx.beginPath();
    ctx.roundRect(CX - 136, 176, 272, 134, 12);
    ctx.fill();
    const flicker = 0.92 + Math.sin(t * 7) * 0.04;
    const glow = ctx.createRadialGradient(CX, 258, 8, CX, 258, 150);
    glow.addColorStop(0, "#ffd37a");
    glow.addColorStop(0.45, "#ff8a2b");
    glow.addColorStop(1, "#5a210e");
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(CX - 126, 184, 252, 118, 8);
    ctx.clip();
    ctx.globalAlpha = flicker;
    ctx.fillStyle = glow;
    ctx.fillRect(CX - 126, 184, 252, 118);
    ctx.globalAlpha = 1;

    // heating element
    ctx.strokeStyle = "#ff5a1f";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(CX - 118, 196);
    for (let i = 0; i < 12; i++) ctx.lineTo(CX - 118 + (i + 1) * 20, 196 + (i % 2 ? 0 : 6));
    ctx.stroke();

    // rack
    ctx.strokeStyle = "rgba(60,30,20,.7)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(CX - 120, 282);
    ctx.lineTo(CX + 120, 282);
    ctx.stroke();

    // pan + rising cake
    const rise = 22 + 34 * clamp(s.bake / 0.6, 0, 1);
    ctx.fillStyle = "#555b64";
    ctx.beginPath();
    ctx.roundRect(CX - 94, 272, 188, 11, 3);
    ctx.fill();
    const cc = bakeColor(s.flavor, s.bake);
    const cg = ctx.createLinearGradient(0, 272 - rise * 1.25, 0, 272);
    cg.addColorStop(0, tone(cc, 0.14));
    cg.addColorStop(1, tone(cc, -0.18));
    ctx.fillStyle = cg;
    ctx.beginPath();
    ctx.moveTo(CX - 82, 272);
    ctx.quadraticCurveTo(CX - 88, 272 - rise * 1.05, CX, 272 - rise * 1.28);
    ctx.quadraticCurveTo(CX + 88, 272 - rise * 1.05, CX + 82, 272);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,.18)";
    ctx.beginPath();
    ctx.ellipse(CX - 20, 272 - rise * 1.05, 28, 4, -0.1, 0, TAU);
    ctx.fill();
    ctx.restore();

    // glass reflection
    ctx.fillStyle = "rgba(255,255,255,.12)";
    ctx.beginPath();
    ctx.moveTo(CX - 126, 184);
    ctx.lineTo(CX - 60, 184);
    ctx.lineTo(CX - 126, 262);
    ctx.closePath();
    ctx.fill();

    // handle
    const hg = ctx.createLinearGradient(0, 168, 0, 178);
    hg.addColorStop(0, "#f4f6f9");
    hg.addColorStop(1, "#9aa1ab");
    ctx.fillStyle = hg;
    ctx.beginPath();
    ctx.roundRect(CX - 110, 168, 220, 8, 4);
    ctx.fill();

    // steam
    for (const p of s.steam) {
      ctx.fillStyle = `rgba(255,255,255,${Math.max(0, p.life / 200)})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, TAU);
      ctx.fill();
    }

    // gauge
    const gx = CX - 140;
    const gw = 280;
    ctx.fillStyle = "rgba(40,20,10,.35)";
    ctx.beginPath();
    ctx.roundRect(gx - 2, 329, gw + 4, 18, 9);
    ctx.fill();
    const tg = ctx.createLinearGradient(gx, 0, gx + gw, 0);
    tg.addColorStop(0, "#9bd1ff");
    tg.addColorStop(BAKE_ZONE[0], "#ffd36b");
    tg.addColorStop(BAKE_ZONE[1], "#ff8a3d");
    tg.addColorStop(1, "#7a2f12");
    ctx.fillStyle = tg;
    ctx.beginPath();
    ctx.roundRect(gx, 331, gw, 14, 7);
    ctx.fill();
    const inZone = s.bake >= BAKE_ZONE[0] && s.bake <= BAKE_ZONE[1];
    ctx.fillStyle = inZone ? "#2fd35f" : "#3fae5c";
    ctx.beginPath();
    ctx.roundRect(gx + gw * BAKE_ZONE[0], 331, gw * (BAKE_ZONE[1] - BAKE_ZONE[0]), 14, 5);
    ctx.fill();
    if (inZone) {
      ctx.strokeStyle = `rgba(120,255,160,${0.5 + Math.sin(t * 10) * 0.3})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(gx + gw * BAKE_ZONE[0] - 1, 330, gw * (BAKE_ZONE[1] - BAKE_ZONE[0]) + 2, 16, 6);
      ctx.stroke();
    }
    const mx = gx + gw * clamp(s.bake, 0, 1);
    ctx.fillStyle = "#fff";
    ctx.strokeStyle = "rgba(0,0,0,.3)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(mx, 329);
    ctx.lineTo(mx - 7, 316);
    ctx.lineTo(mx + 7, 316);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  /* ---------- the cake ---------- */
  function renderBody(color) {
    const L = makeLayer();
    const x = L.x;
    const baseY = TOP_Y + BODY_H;

    // shadow on the counter + plate
    x.fillStyle = "rgba(40,20,10,.28)";
    x.beginPath();
    x.ellipse(CX, baseY + 34, RX + 58, 26, 0, 0, TAU);
    x.fill();
    const py = baseY + 12;
    x.fillStyle = "#cdd3db";
    x.beginPath();
    x.ellipse(CX, py + 9, RX + 44, 34, 0, 0, TAU);
    x.fill();
    const pg = x.createLinearGradient(0, py - 30, 0, py + 30);
    pg.addColorStop(0, "#ffffff");
    pg.addColorStop(1, "#e3e8ee");
    x.fillStyle = pg;
    x.beginPath();
    x.ellipse(CX, py, RX + 44, 34, 0, 0, TAU);
    x.fill();
    x.strokeStyle = "rgba(150,160,175,.7)";
    x.lineWidth = 1.5;
    x.stroke();
    x.strokeStyle = "rgba(255,255,255,.9)";
    x.beginPath();
    x.ellipse(CX, py, RX + 32, 26, 0, 0, TAU);
    x.stroke();

    // sponge body (cylindrical shading)
    const sideGrad = x.createLinearGradient(CX - RX, 0, CX + RX, 0);
    sideGrad.addColorStop(0, tone(color, -0.34));
    sideGrad.addColorStop(0.25, tone(color, -0.06));
    sideGrad.addColorStop(0.5, tone(color, 0.1));
    sideGrad.addColorStop(0.78, tone(color, -0.1));
    sideGrad.addColorStop(1, tone(color, -0.4));
    x.save();
    x.beginPath();
    x.moveTo(CX - RX, TOP_Y);
    x.lineTo(CX - RX, baseY);
    x.ellipse(CX, baseY, RX, RY, 0, Math.PI, 0, true);
    x.lineTo(CX + RX, TOP_Y);
    x.closePath();
    x.fillStyle = sideGrad;
    x.fill();
    x.clip();

    // cream filling bands
    [TOP_Y + BODY_H * 0.34, TOP_Y + BODY_H * 0.68].forEach(yb => {
      x.beginPath();
      x.moveTo(CX - RX, yb);
      x.ellipse(CX, yb, RX, RY, 0, Math.PI, 0, true);
      x.lineTo(CX + RX, yb + 9);
      x.ellipse(CX, yb + 9, RX, RY, 0, 0, Math.PI, false);
      x.closePath();
      const cg = x.createLinearGradient(CX - RX, 0, CX + RX, 0);
      cg.addColorStop(0, "#e9dcc4");
      cg.addColorStop(0.5, "#fffaf0");
      cg.addColorStop(1, "#d9c9ad");
      x.fillStyle = cg;
      x.fill();
    });

    // crumb texture
    const rng = mulberry32(99);
    for (let i = 0; i < 220; i++) {
      const cx = CX - RX + rng() * RX * 2;
      const cy = TOP_Y + rng() * (BODY_H + RY);
      x.fillStyle = rng() > 0.5 ? "rgba(0,0,0,.12)" : "rgba(255,255,255,.14)";
      x.beginPath();
      x.arc(cx, cy, 0.8 + rng() * 1.6, 0, TAU);
      x.fill();
    }

    // toasted bottom edge
    const eg = x.createLinearGradient(0, baseY - 20, 0, baseY + RY);
    eg.addColorStop(0, "rgba(0,0,0,0)");
    eg.addColorStop(1, "rgba(60,30,10,.35)");
    x.fillStyle = eg;
    x.fillRect(CX - RX, baseY - 20, RX * 2, RY + 24);
    x.restore();

    // top surface
    const tg = x.createRadialGradient(CX - 30, TOP_Y - 8, 10, CX, TOP_Y, RX);
    tg.addColorStop(0, tone(color, 0.2));
    tg.addColorStop(1, tone(color, -0.05));
    x.fillStyle = tg;
    x.beginPath();
    x.ellipse(CX, TOP_Y, RX, RY, 0, 0, TAU);
    x.fill();
    x.strokeStyle = tone(color, -0.25);
    x.lineWidth = 3;
    x.stroke();

    return L;
  }

  function getShade() {
    if (!layers.current.shade) {
      const L = makeLayer();
      const x = L.x;
      x.save();
      silhouette(x);
      x.clip();
      const g2 = x.createLinearGradient(CX - RX, 0, CX + RX, 0);
      g2.addColorStop(0, "rgba(0,0,0,.24)");
      g2.addColorStop(0.28, "rgba(0,0,0,0)");
      g2.addColorStop(0.5, "rgba(255,255,255,.10)");
      g2.addColorStop(0.74, "rgba(0,0,0,0)");
      g2.addColorStop(1, "rgba(0,0,0,.32)");
      x.fillStyle = g2;
      x.fillRect(CX - RX, TOP_Y - RY, RX * 2, BODY_H + RY * 2);
      const rg = x.createRadialGradient(CX - 40, TOP_Y - 10, 5, CX - 40, TOP_Y - 10, 110);
      rg.addColorStop(0, "rgba(255,255,255,.18)");
      rg.addColorStop(1, "rgba(255,255,255,0)");
      x.fillStyle = rg;
      x.beginPath();
      x.ellipse(CX, TOP_Y, RX, RY, 0, 0, TAU);
      x.fill();
      x.restore();
      layers.current.shade = L;
    }
    return layers.current.shade;
  }

  function drawCake(ctx, s, time) {
    if (!s.cache.body) s.cache.body = renderBody(s.bodyColor);
    blit(ctx, s.cache.body);
    if (s.frost) blit(ctx, s.frost);
    blit(ctx, getShade());
    if (s.deco) blit(ctx, s.deco);

    [...s.placed].sort((a, b) => a.y - b.y).forEach(p => drawTopping(ctx, p.type, p.x, p.y, 1.1, time));

    if (s.phase === "frost" && s.brush >= 0 && insideCake(s.pointer.x, s.pointer.y)) {
      ctx.strokeStyle = "rgba(0,0,0,.35)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(s.pointer.x, s.pointer.y, BRUSH_R, 0, TAU);
      ctx.stroke();
      ctx.strokeStyle = "rgba(255,255,255,.7)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(s.pointer.x, s.pointer.y, BRUSH_R + 2, 0, TAU);
      ctx.stroke();
    }
    if (s.phase === "decorate" && s.selTop >= 0 && insideTop(s.pointer.x, s.pointer.y)) {
      ctx.globalAlpha = 0.55;
      drawTopping(ctx, TOPPINGS[s.selTop].id, s.pointer.x, s.pointer.y, 1.1, time, false);
      ctx.globalAlpha = 1;
    }
  }

  function drawPalette(ctx, s) {
    txt(ctx, "Frosting", 48, 340, { size: 12, color: "#fff", weight: 700 });
    FROSTINGS.forEach((f, i) => {
      const x = 48 + i * 58;
      ctx.fillStyle = "rgba(40,20,10,.3)";
      ctx.beginPath();
      ctx.ellipse(x, 395, 18, 5, 0, 0, TAU);
      ctx.fill();
      const rg = ctx.createRadialGradient(x - 6, 366, 2, x, 372, 22);
      rg.addColorStop(0, tone(f.color, 0.35));
      rg.addColorStop(1, tone(f.color, -0.12));
      ctx.fillStyle = rg;
      ctx.beginPath();
      ctx.arc(x, 372, 20, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = "rgba(255,255,255,.7)";
      ctx.lineWidth = 2;
      ctx.stroke();
      if (s.brush === i) {
        ctx.strokeStyle = "#f47732";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(x, 372, 25, 0, TAU);
        ctx.stroke();
      }
    });
  }

  function drawTray(ctx, s, time) {
    txt(ctx, "Toppings", 48, 340, { size: 12, color: "#fff", weight: 700 });
    TOPPINGS.forEach((t, i) => {
      const x = 48 + i * 58;
      ctx.fillStyle = "rgba(40,20,10,.3)";
      ctx.beginPath();
      ctx.ellipse(x, 396, 18, 5, 0, 0, TAU);
      ctx.fill();
      const rg = ctx.createRadialGradient(x - 6, 366, 2, x, 372, 24);
      rg.addColorStop(0, "#ffffff");
      rg.addColorStop(1, "#e7e2da");
      ctx.fillStyle = rg;
      ctx.beginPath();
      ctx.arc(x, 372, 22, 0, TAU);
      ctx.fill();
      drawTopping(ctx, t.id, x, t.id === "candle" ? 381 : 373, 0.95, time, false);
      if (s.selTop === i) {
        ctx.strokeStyle = "#f47732";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(x, 372, 26, 0, TAU);
        ctx.stroke();
      }
    });
    txt(ctx, `${s.placed.length}/${MAX_TOPPINGS}`, 290, 372, { size: 12, color: "#fff" });
  }

  function drawHint(ctx, s) {
    const hints = {
      mix: "Pick a batter bowl",
      pour: "Pouring…",
      bake: "Take it out while the marker is in the green zone",
      frost: s.brush < 0 ? "Choose a frosting colour, then drag over the cake" : "Drag over the cake to spread the frosting",
      decorate: s.selTop < 0 ? "Choose a topping, then tap the top of the cake" : "Tap the top of the cake to place it",
    };
    const msg = hints[s.phase];
    if (!msg) return;
    ctx.font = `700 14px ${FONT}`;
    const w = ctx.measureText(msg).width + 28;
    ctx.fillStyle = "rgba(255,255,255,.78)";
    ctx.beginPath();
    ctx.roundRect(CX - w / 2, 104, w, 28, 14);
    ctx.fill();
    txt(ctx, msg, CX, 118, { size: 14, align: "center", color: "#7a4a2b", weight: 700 });
  }

  return (
    <main className="min-h-screen bg-black px-4 py-6 text-white">
      <div className="mx-auto max-w-4xl">
        <button onClick={() => navigate("/games")} className="mb-5 text-xs text-white/40">
          ← Back to games
        </button>

        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-[10px] uppercase tracking-[.3em] text-[#f47732]">
              Game 04 · Bakery
            </p>
            <h1 className="mt-1 text-2xl font-semibold">Cake Studio</h1>
          </div>

          <div className="flex items-center gap-4 text-xs text-white/70">
            <span className="flex items-center gap-1">
              <CoinsIcon size={14} className="text-[#ffd54f]" /> {coinsCollected}
            </span>
            <span className="flex items-center gap-1">
              {Array.from({ length: LIVES_START }).map((_, i) => (
                <Heart
                  key={i}
                  size={14}
                  className={i < lives ? "fill-[#f47732] text-[#f47732]" : "text-white/20"}
                />
              ))}
            </span>
            <span>Score {score}</span>
            <span className="text-white/40">{cakes} cakes</span>
            {timeLeft != null && <span className="text-white/40">{timeLeft}s</span>}
            <button
              onClick={toggleFullscreen}
              className="flex items-center gap-1 rounded-lg border border-white/10 px-2 py-1 text-white/70 hover:text-white"
              title={isFullscreen ? "Exit full screen" : "Full screen"}
            >
              {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
          </div>
        </div>

        <div
          ref={wrapperRef}
          className={
            isFullscreen
              ? "relative flex h-screen w-screen items-center justify-center bg-black"
              : "relative overflow-hidden rounded-3xl border border-white/[0.08]"
          }
        >
          <canvas
            ref={canvas}
            width={CANVAS_W}
            height={CANVAS_H}
            style={{ touchAction: "none" }}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerLeave={onUp}
            onPointerCancel={onUp}
            className={isFullscreen ? "h-full max-h-screen w-auto cursor-pointer" : "w-full cursor-pointer"}
          />

          {status === "gameOver" && (
            <div className="absolute inset-0 grid place-items-center bg-black/85 backdrop-blur-md">
              <div className="text-center">
                <h2 className="font-semibold text-[#f47732]">Bakery closed</h2>
                <p className="mt-2 text-xs text-white/40">
                  Score {score} · {cakes} cakes served
                  {best ? ` · Best cake ${best}/100` : ""}
                </p>
                <button
                  onClick={resetRun}
                  className="mt-5 rounded-xl bg-white px-5 py-2 text-xs font-semibold text-black"
                >
                  Bake again
                </button>
              </div>
            </div>
          )}

          {locked && (
            <div className="absolute inset-0 grid place-items-center bg-black/90 backdrop-blur-md">
              <div className="text-center">
                <Lock className="mx-auto mb-3 text-white/50" />
                <h2 className="font-semibold">Gaming session ended</h2>
                <p className="mt-2 text-xs text-white/35">
                  Games are locked for the cooldown period.
                </p>
                <button
                  onClick={() => navigate("/games")}
                  className="mt-5 rounded-xl bg-white px-5 py-2 text-xs font-semibold text-black"
                >
                  Back to games
                </button>
              </div>
            </div>
          )}
        </div>

        <p className="mt-4 text-center text-[11px] text-white/30">
          Click or tap to play · Pick the batter, bake it to golden, frost it, add the toppings and serve · Match the order to score high — a cake under 40 costs a heart
        </p>
      </div>
    </main>
  );
}