import { ChevronDown, Gamepad2 } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api";
import type { Game, Settings } from "../types";
import { ms, Notice } from "./ui";

export const useGames = (running?: string) => {
  const [games, setGames] = useState<Game[] | null>(null);
  const load = () =>
    api<Game[]>("/api/games")
      .then(setGames)
      .catch(() => {});
  useEffect(() => {
    load();
  }, [running]);
  return { games, load };
};

const day = (iso: string) => new Date(iso).toLocaleDateString([], { day: "numeric", month: "short" });
const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const span = (s: number) =>
  s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;
const times = (n: number) => (n === 1 ? "once" : `${n} times`);

function GameIcon({ exe }: { exe: string | null }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (exe) window.aro?.appIcon(exe).then(setSrc);
  }, [exe]);
  return src ? (
    <img className="game-icon" src={src} alt="" />
  ) : (
    <span className="game-icon">
      <Gamepad2 size={18} strokeWidth={1.5} aria-hidden="true" />
    </span>
  );
}

/** Installed games and watched apps. Each opens to its own history: which nights were bad, and where the lag
 *  started. */
export function Games({ running, openSession }: { running: string; openSession: (id: string) => void }) {
  const { games, load } = useGames(running);
  const [err, setErr] = useState<string | null>(null);

  const setWatched = async (name: string, watched: boolean) => {
    setErr(null);
    try {
      const { ignored_games: now } = await api<Settings>("/api/settings");
      const next = watched ? now.filter((n) => n !== name) : [...now, name];
      await api("/api/settings", { method: "PUT", body: { ignored_games: next } });
      await load();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  if (!games) return null;
  return (
    <section aria-labelledby="games-h">
      <div className="section-head">
        <h2 id="games-h">Your games</h2>
      </div>
      {err && <Notice tone="bad">{err}</Notice>}
      {games.length === 0 && (
        <p className="empty">
          No games from Steam, Epic, Riot, GOG, Ubisoft or Xbox were found. For a game installed some other way, add its
          file name under Protected apps in Settings
        </p>
      )}
      <div className="rows games">
        {games.map((g) => (
          <details key={g.name} className="game">
            <summary>
              <GameIcon exe={g.exe} />
              <span className="row-text">
                <span className="row-title">{g.name}</span>
                <span className="muted">
                  {g.running
                    ? "Open now"
                    : g.sessions.length
                      ? `Last watched ${day(g.sessions[0].started)}, ${g.sessions[0].headline}`
                      : g.launcher}
                </span>
              </span>
              {g.typical_ms != null && (
                <span className="game-ping">
                  {ms(g.typical_ms, 0)} <span className="muted">typical</span>
                </span>
              )}
              <ChevronDown className="chev" size={16} strokeWidth={1.5} aria-hidden="true" />
            </summary>
            <div className="game-body">
              <label className="row">
                <span className="row-text">
                  <span className="row-title">Watch for lag while it's open</span>
                  <span className="help">Starts and stops with {g.name}</span>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  className="switch"
                  checked={!g.ignored}
                  onChange={(e) => setWatched(g.name, e.target.checked)}
                />
              </label>
              {g.sessions.length === 0 ? (
                <p className="muted">Its history starts the next time you play while this app is running</p>
              ) : (
                <>
                  <p className="muted">
                    Watched {times(g.sessions.length)}. Typical and worst 5% are your round trip to the internet point
                    of each session, not the ping {g.name} shows
                  </p>
                  <ul className="game-sessions">
                    {g.sessions.slice(0, 8).map((s) => (
                      <li key={s.id}>
                        <button type="button" onClick={() => openSession(s.id)}>
                          <span className="meta">
                            {day(s.started)}, {time(s.started)}
                          </span>
                          <span className="game-headline">
                            {s.moments ? s.headline : `No lag in ${span(s.seconds)}`}
                          </span>
                          <span className="meta">
                            {ms(s.typical_ms, 0)} / {ms(s.worst_ms, 0)}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          </details>
        ))}
      </div>
    </section>
  );
}

/** Overview's first-run card. Goes away for good once something has been watched, or on "Got it". */
export function StartHere({ onDone }: { onDone: () => void }) {
  const { games } = useGames();
  if (!games) return null;
  const names = games.map((g) => g.name);
  const [first, second] = names;
  const found =
    names.length === 1
      ? `${first} is`
      : names.length === 2
        ? `${first} and ${second} are`
        : `${first}, ${second} and ${names.length - 2} more are`;
  return (
    <section className="panel start-here" aria-labelledby="start-h">
      <div className="panel-head">
        <h2 id="start-h">Just play, this app watches along</h2>
        <button type="button" className="btn btn-quiet" onClick={onDone}>
          Got it
        </button>
      </div>
      <p>
        {names.length ? `${found} installed here. Open one` : "Open a game"} and your router, your ISP and the internet
        are timed every second until you close it.
      </p>
      <p>
        When you feel lag, press <kbd>Ctrl</kbd> <kbd>Alt</kbd> <kbd>L</kbd> without leaving the game. You're told
        whether it was your connection, and where it started.
      </p>
    </section>
  );
}
