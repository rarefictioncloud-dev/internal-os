import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  doc,
  onSnapshot,
  serverTimestamp,
  setDoc,
} from "firebase/firestore";
import {
  Clock3,
  Gamepad2,
  Lock,
  Play,
  TimerReset,
  Zap,
} from "lucide-react";

import { db } from "../firebase/config";
import { useAuth } from "../context/AuthContext";

const PLAY_MINUTES = 3;
const PLAY_TIME = PLAY_MINUTES * 60 * 1000;
const COOLDOWN = 2 * 60 * 60 * 1000;

const games = [
  {
    id: "snake",
    title: "Snake",
    emoji: "🐍",
    description: "Classic snake with keyboard and mobile controls.",
    path: "/games/snake",
    tag: "Arcade",
  },
  {
    id: "memory",
    title: "Memory",
    emoji: "🧠",
    description: "Match the cards and test your memory.",
    path: "/games/memory",
    tag: "Puzzle",
  },
  {
    id: "platform",
    title: "Platform Adventure",
    emoji: "🏃",
    description: "Run, jump and explore the platform world.",
    path: "/games/platform",
    tag: "Adventure",
  },
  {
    id: "cake",
    title: "Cake Studio",
    emoji: "🎂",
    description: "Bake, frost and decorate cakes to match each order.",
    path: "/games/cake",
    tag: "Creative",
  },
];

const formatTime = (ms) => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

function ProgressRing({ progress, color, size = 132, stroke = 10 }) {
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - Math.min(1, Math.max(0, progress)));

  return (
    <svg width={size} height={size} className="-rotate-90">
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        stroke="#e5e5e5"
        strokeWidth={stroke}
      />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        stroke={color}
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={offset}
        style={{
          transition: "stroke-dashoffset 0.4s linear, stroke 0.3s ease",
        }}
      />
    </svg>
  );
}

function Games() {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [session, setSession] = useState(null);
  const [now, setNow] = useState(Date.now());
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!user?.uid) return;

    return onSnapshot(
      doc(db, "gameSessions", user.uid),
      (snap) =>
        setSession(
          snap.exists() ? snap.data({ serverTimestamps: "estimate" }) : null
        ),
      (err) => console.error("Game session:", err)
    );
  }, [user?.uid]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);

  const startedAt = session?.startedAt?.toMillis?.() || 0;
  const unlockAt =
    session?.unlockAt?.toMillis?.() ||
    (startedAt ? startedAt + PLAY_TIME + COOLDOWN : 0);

  const playEnd = startedAt + PLAY_TIME;

  const isPlaying = startedAt > 0 && now < playEnd;
  const isCooldown = !isPlaying && unlockAt > now;

  const remaining = isPlaying ? playEnd - now : 0;
  const cooldownRemaining = isCooldown ? unlockAt - now : 0;

  const startGame = async (game) => {
    if (starting) return;

    setError("");

    // Session already running: just switch games
    if (isPlaying) {
      navigate(game.path);
      return;
    }

    if (isCooldown) return;
    if (!user?.uid) return;

    setStarting(true);

    try {
      // Create the session FIRST so every game page finds it on load
      await setDoc(doc(db, "gameSessions", user.uid), {
        uid: user.uid,
        game: game.id,
        startedAt: serverTimestamp(),
        unlockAt: new Date(Date.now() + PLAY_TIME + COOLDOWN),
      });

      // Only navigate once the session exists
      navigate(game.path);
    } catch (err) {
      console.error("Unable to create game session:", err);
      setError("Could not start the game. Please try again.");
    } finally {
      setStarting(false);
    }
  };

  const lowTime = isPlaying && remaining < 30000;

  const ringProgress = isCooldown
    ? cooldownRemaining / COOLDOWN
    : isPlaying
      ? remaining / PLAY_TIME
      : 1;

  const ringColor = isCooldown || lowTime ? "#dc2626" : "#0a0a0a";

  const statusLabel = isCooldown
    ? "Games locked"
    : isPlaying
      ? "Session active"
      : "Ready to play";

  const statusStyle = isCooldown
    ? "border-red-600 bg-red-600 text-white"
    : isPlaying
      ? "border-black bg-black text-white"
      : "border-black bg-white text-black";

  return (
    <div className="min-h-full bg-white px-4 py-6 text-black sm:px-6 lg:px-8">
      <div className="mx-auto max-w-6xl">
        {/* Header */}
        <div className="mb-8 flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-black px-3 py-1.5 text-[11px] font-semibold uppercase tracking-[0.2em] text-black">
              <Gamepad2 size={14} className="text-red-600" />
              RFM Games
            </div>

            <h1 className="text-4xl font-bold tracking-tight text-black sm:text-5xl">
              Take a quick <span className="text-red-600">break.</span>
            </h1>

            <p className="mt-3 max-w-xl text-sm text-neutral-500">
              Choose any game. Your {PLAY_MINUTES}-minute session is shared
              across all games.
            </p>
          </div>

          <div
            className={`inline-flex items-center gap-2 self-start rounded-full border px-4 py-2 text-xs font-semibold uppercase tracking-wider sm:self-auto ${statusStyle}`}
          >
            <span className="relative flex h-2 w-2">
              {isPlaying && (
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-500 opacity-75" />
              )}
              <span
                className={`relative inline-flex h-2 w-2 rounded-full ${
                  isCooldown
                    ? "bg-white"
                    : isPlaying
                      ? "bg-red-500"
                      : "bg-red-600"
                }`}
              />
            </span>
            {statusLabel}
          </div>
        </div>

        {/* Timer */}
        <div className="relative mb-8 overflow-hidden rounded-[28px] border-2 border-black bg-white p-6 sm:p-8">
          <div className="pointer-events-none absolute left-0 top-0 h-1.5 w-full bg-red-600" />

          <div className="relative flex flex-col items-center gap-6 sm:flex-row sm:justify-between">
            <div className="flex flex-col items-center gap-5 sm:flex-row sm:gap-6">
              <div className="relative flex items-center justify-center">
                <ProgressRing progress={ringProgress} color={ringColor} />
                <div className="absolute flex h-14 w-14 items-center justify-center rounded-full bg-black text-white">
                  {isCooldown ? (
                    <TimerReset size={24} className="text-red-500" />
                  ) : isPlaying ? (
                    <Zap size={24} className="text-red-500" />
                  ) : (
                    <Clock3 size={24} />
                  )}
                </div>
              </div>

              <div className="text-center sm:text-left">
                <p className="text-xs font-medium uppercase tracking-wider text-neutral-500">
                  {isCooldown
                    ? "Next session available in"
                    : isPlaying
                      ? "Time remaining"
                      : "Session length"}
                </p>

                <p
                  className={`mt-1 text-5xl font-bold tabular-nums tracking-tight sm:text-6xl ${
                    isCooldown || lowTime ? "text-red-600" : "text-black"
                  }`}
                >
                  {isPlaying
                    ? formatTime(remaining)
                    : isCooldown
                      ? formatTime(cooldownRemaining)
                      : formatTime(PLAY_TIME)}
                </p>
              </div>
            </div>

            <p className="max-w-sm text-center text-sm leading-6 text-neutral-500 sm:text-right">
              {isCooldown
                ? "Your gaming session has ended. Games will unlock automatically after the cooldown."
                : isPlaying
                  ? ""
                  : `Starting any game begins your ${PLAY_MINUTES}-minute shared session.`}
            </p>
          </div>
        </div>

        {/* Error */}
        {error && (
          <div className="mb-6 rounded-2xl border border-red-600 bg-white px-4 py-3 text-xs font-semibold text-red-600">
            {error}
          </div>
        )}

        {/* Games */}
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {games.map((game) => {
            const locked = isCooldown;

            return (
              <button
                key={game.id}
                type="button"
                disabled={locked || starting}
                onClick={() => startGame(game)}
                className={`group relative overflow-hidden rounded-3xl border-2 bg-white p-6 text-left transition-all duration-300 ${
                  locked
                    ? "cursor-not-allowed border-neutral-200 opacity-50 grayscale"
                    : "border-black hover:-translate-y-1.5 hover:border-red-600 hover:shadow-[6px_6px_0_0_#dc2626]"
                }`}
              >
                <div className="mb-6 flex items-start justify-between">
                  <div
                    className={`flex h-16 w-16 items-center justify-center rounded-2xl border border-neutral-200 bg-neutral-50 text-4xl transition-transform duration-300 ${
                      locked
                        ? ""
                        : "group-hover:-rotate-3 group-hover:scale-110"
                    }`}
                  >
                    {game.emoji}
                  </div>

                  {locked ? (
                    <div className="rounded-full bg-neutral-100 p-2 text-neutral-500">
                      <Lock size={15} />
                    </div>
                  ) : (
                    <div className="flex h-9 w-9 items-center justify-center rounded-full bg-black text-white transition-all group-hover:bg-red-600">
                      <Play size={14} className="translate-x-px" />
                    </div>
                  )}
                </div>

                <span className="mb-2 inline-block rounded-full border border-black px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-black transition-colors group-hover:border-red-600 group-hover:text-red-600">
                  {game.tag}
                </span>

                <h2
                  className={`text-lg font-bold text-black transition-colors ${
                    locked ? "" : "group-hover:text-red-600"
                  }`}
                >
                  {game.title}
                </h2>

                <p className="mt-2 min-h-10 text-sm leading-5 text-neutral-500">
                  {game.description}
                </p>

                <div className="mt-5 flex items-center justify-between border-t border-neutral-200 pt-4">
                  <span className="text-[10px] font-bold uppercase tracking-widest text-black">
                    {locked
                      ? "Locked"
                      : starting
                        ? "Starting..."
                        : isPlaying
                          ? "Continue"
                          : "Play now"}
                  </span>

                  {!locked && (
                    <span className="text-sm font-bold text-neutral-300 transition-all group-hover:translate-x-1 group-hover:text-red-600">
                      →
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>

        {/* Policy */}
        <div className="mt-8 rounded-2xl border border-neutral-200 bg-white p-5">
          <div className="flex items-start gap-3">
            <Clock3 size={17} className="mt-0.5 shrink-0 text-red-600" />

            <p className="text-xs leading-5 text-neutral-500">
              <span className="font-bold text-black">Gaming policy:</span>{" "}
              one shared {PLAY_MINUTES}-minute session is available. After the
              session ends, gaming is locked for two hours.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

export default Games;