import { useCallback, type ReactNode, type RefObject } from "react";
import type { Game, Hud } from "./game/game";
import type { TouchKey } from "./game/input";

const fmt = (n: number) => n.toLocaleString("en-US");
const clock = (t: number) => {
  const s = Math.max(0, t);
  if (s < 10) return s.toFixed(1);
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${m}:${r.toString().padStart(2, "0")}`;
};

// ------------------------------------------------------------------ icons
const Icon = ({ d, size = 20 }: { d: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);
const I = {
  pause: "M8 5v14M16 5v14",
  play: "M7 4.5v15l12-7.5z",
  sound: "M4 9.5h3l5-4v13l-5-4H4zM16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11",
  mute: "M4 9.5h3l5-4v13l-5-4H4zM16.5 9.5l5 5M21.5 9.5l-5 5",
  left: "M14.5 5.5L8 12l6.5 6.5",
  right: "M9.5 5.5L16 12l-6.5 6.5",
  up: "M5.5 14.5L12 8l6.5 6.5",
  down: "M5.5 9.5L12 16l6.5-6.5",
};

// ------------------------------------------------------------------ HUD
export function HudView({ hud, game, mapRef, touch }: { hud: Hud; game: Game; mapRef: RefObject<HTMLCanvasElement | null>; touch: boolean }) {
  const low = hud.time < 10;
  const here = hud.dist < 22;
  return (
    <div className="pointer-events-none absolute inset-0 select-none font-hud text-white">
      {/* top scrim keeps the read-outs legible over bright skies */}
      <div className="absolute inset-x-0 top-0 h-36 bg-gradient-to-b from-black/60 to-transparent" />

      {/* score + minimap */}
      <div className="absolute left-[max(0.9rem,env(safe-area-inset-left))] top-[max(0.75rem,env(safe-area-inset-top))]">
        <div className="text-[0.7rem] font-semibold uppercase tracking-[0.22em] text-white/70">Score</div>
        <div className="text-[2rem] font-semibold leading-none tabular-nums sm:text-[2.6rem]">{fmt(hud.score)}</div>
        <div className="mt-1 text-[0.75rem] font-medium uppercase tracking-[0.16em] text-white/65">
          Best <span className="tabular-nums text-white/90">{fmt(Math.max(hud.best, hud.score))}</span>
        </div>
        <div className="relative mt-3 h-[5.5rem] w-[5.5rem] sm:h-32 sm:w-32">
          <canvas ref={mapRef} width={192} height={192} className="h-full w-full rounded-full ring-1 ring-white/30" />
          <div className="absolute inset-0 rounded-full shadow-[inset_0_0_18px_rgba(0,0,0,0.65)]" />
        </div>
        {touch && (
          <div className="mt-2 flex items-baseline gap-1.5 drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]">
            <span className="text-[1.9rem] font-semibold leading-none tabular-nums">{hud.speed}</span>
            <span className="text-[0.7rem] font-semibold uppercase tracking-[0.24em] text-white/75">km/h</span>
          </div>
        )}
      </div>

      {/* timer + beacon pointer */}
      <div className="absolute left-1/2 top-[max(0.6rem,env(safe-area-inset-top))] flex -translate-x-1/2 flex-col items-center">
        <div className={`text-[0.7rem] font-semibold uppercase tracking-[0.22em] ${low ? "text-[#ff8a70]" : "text-white/70"}`}>Time</div>
        <div className={`text-[2.7rem] font-semibold leading-none tabular-nums sm:text-[3.4rem] ${low ? "animate-pulse-fast text-[#ff7557]" : ""}`}>{clock(hud.time)}</div>
        <div className="mt-2 flex items-center gap-2 rounded-full bg-black/45 py-1 pl-1.5 pr-3 backdrop-blur-sm">
          <div className="grid h-7 w-7 place-items-center rounded-full bg-beacon/15 text-beacon" style={{ transform: here ? undefined : `rotate(${hud.arrow}rad)` }}>
            {here ? (
              <span className="h-2.5 w-2.5 rounded-full bg-beacon" />
            ) : (
              <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                <path d="M8 1.5l5 11-5-2.6-5 2.6z" />
              </svg>
            )}
          </div>
          <span className="text-[0.95rem] font-semibold tabular-nums tracking-wide text-beacon">{here ? "Here" : `${Math.round(hud.dist / 5) * 5} m`}</span>
        </div>
        {hud.combo > 1 && (
          <div className="mt-2 w-24">
            <div className="text-center text-sm font-semibold tracking-[0.12em] text-amber">Combo ×{hud.combo}</div>
            <div className="mt-1 h-[3px] overflow-hidden rounded-full bg-white/20">
              <div className="h-full bg-amber" style={{ width: `${(hud.comboLeft / 14) * 100}%` }} />
            </div>
          </div>
        )}
      </div>

      {/* level + system buttons */}
      <div className="absolute right-[max(0.9rem,env(safe-area-inset-right))] top-[max(0.75rem,env(safe-area-inset-top))] flex flex-col items-end">
        <div className="pointer-events-auto flex gap-2">
          <RoundButton label={hud.muted ? "Unmute sound" : "Mute sound"} onClick={() => game.toggleMute()}>
            <Icon d={hud.muted ? I.mute : I.sound} />
          </RoundButton>
          <RoundButton label="Pause" onClick={() => game.togglePause()}>
            <Icon d={I.pause} />
          </RoundButton>
        </div>
        <div className="mt-3 text-right">
          <div className="text-[0.7rem] font-semibold uppercase tracking-[0.22em] text-white/70">Level {hud.level}</div>
          <div className="font-display text-[1.35rem] italic leading-tight text-white sm:text-2xl">{hud.levelName}</div>
          <div className="mt-1.5 flex justify-end gap-1">
            {Array.from({ length: hud.target }, (_, i) => (
              <span key={i} className={`h-1.5 w-3.5 rounded-full sm:w-5 ${i < hud.collected ? "bg-beacon shadow-[0_0_8px_rgba(111,227,255,0.9)]" : "bg-white/25"}`} />
            ))}
          </div>
          <div className="mt-1 text-[0.75rem] font-medium uppercase tracking-[0.16em] text-white/65">
            <span className="tabular-nums text-white/90">{hud.collected}</span> / {hud.target} beacons
          </div>
        </div>
      </div>

      {/* toasts */}
      <div className="absolute left-1/2 top-[42%] flex -translate-x-1/2 flex-col items-center gap-1">
        {hud.toasts.map((t) => (
          <div
            key={t.id}
            className={`animate-toast whitespace-nowrap rounded-full bg-black/50 px-3.5 py-1 text-lg font-semibold tracking-wide backdrop-blur-sm ${
              t.tone === "good" ? "text-beacon" : t.tone === "bad" ? "text-[#ff8468]" : "text-amber"
            }`}
          >
            {t.text}
          </div>
        ))}
      </div>

      {/* level banner */}
      {hud.banner && (
        <div key={hud.banner.id} className="animate-banner absolute inset-x-0 top-[24%] flex flex-col items-center px-6 text-center">
          <div className="font-display text-[2.4rem] italic leading-none drop-shadow-[0_2px_18px_rgba(0,0,0,0.9)] sm:text-6xl">{hud.banner.title}</div>
          <div className="mt-3 rounded-full bg-black/50 px-4 py-1 text-sm font-medium uppercase tracking-[0.18em] text-white/90 backdrop-blur-sm sm:text-base">{hud.banner.sub}</div>
        </div>
      )}

      {/* speed */}
      {!touch && (
        <div className="absolute bottom-[max(1.2rem,env(safe-area-inset-bottom))] right-[max(1.4rem,env(safe-area-inset-right))] text-right">
          <div className="text-[2.6rem] font-semibold leading-none tabular-nums drop-shadow-[0_2px_10px_rgba(0,0,0,0.8)] sm:text-[4rem]">{hud.speed}</div>
          <div className="text-[0.7rem] font-semibold uppercase tracking-[0.3em] text-white/75">km/h</div>
        </div>
      )}

      {!touch && (
        <div className="absolute bottom-[max(1.2rem,env(safe-area-inset-bottom))] left-[max(1.4rem,env(safe-area-inset-left))] text-[0.8rem] font-medium uppercase tracking-[0.16em] text-white/60">
          <Key>W A S D</Key> drive <span className="mx-1.5 text-white/30">·</span> <Key>Space</Key> drift <span className="mx-1.5 text-white/30">·</span> <Key>P</Key> pause
        </div>
      )}
    </div>
  );
}

const Key = ({ children }: { children: ReactNode }) => (
  <kbd className="rounded border border-white/30 bg-black/40 px-1.5 py-0.5 font-hud text-[0.75rem] font-semibold tracking-[0.12em] text-white/90">{children}</kbd>
);

function RoundButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={(e) => {
        // drop focus so Space (handbrake) cannot re-trigger the button mid-drive
        e.currentTarget.blur();
        onClick();
      }}
      className="grid h-11 w-11 cursor-pointer place-items-center rounded-full border border-white/25 bg-black/45 text-white backdrop-blur-sm transition-colors duration-150 hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber active:bg-white/30"
    >
      {children}
    </button>
  );
}

// ------------------------------------------------------------------ touch controls
function Pad({ game, k, label, className, children }: { game: Game; k: TouchKey; label: string; className: string; children: ReactNode }) {
  const set = useCallback(
    (v: boolean) => {
      game.input.touch[k] = v;
    },
    [game, k],
  );
  return (
    <button
      type="button"
      aria-label={label}
      className={`pad pointer-events-auto grid touch-none place-items-center rounded-full border border-white/30 bg-black/40 text-white backdrop-blur-sm ${className}`}
      onPointerDown={(e) => {
        e.preventDefault();
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          /* capture not supported */
        }
        e.currentTarget.dataset.on = "1";
        set(true);
      }}
      onPointerUp={(e) => {
        e.currentTarget.dataset.on = "0";
        set(false);
      }}
      onPointerCancel={(e) => {
        e.currentTarget.dataset.on = "0";
        set(false);
      }}
      onLostPointerCapture={(e) => {
        e.currentTarget.dataset.on = "0";
        set(false);
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
    </button>
  );
}

export function TouchControls({ game }: { game: Game }) {
  return (
    <div className="pointer-events-none absolute inset-0 select-none font-hud">
      <div className="absolute bottom-[max(1rem,env(safe-area-inset-bottom))] left-[max(1rem,env(safe-area-inset-left))] flex items-end gap-3">
        <Pad game={game} k="left" label="Steer left" className="h-[4.75rem] w-[4.75rem]">
          <Icon d={I.left} size={34} />
        </Pad>
        <Pad game={game} k="right" label="Steer right" className="h-[4.75rem] w-[4.75rem]">
          <Icon d={I.right} size={34} />
        </Pad>
      </div>
      <div className="absolute bottom-[max(1rem,env(safe-area-inset-bottom))] right-[max(1rem,env(safe-area-inset-right))] flex items-end gap-3">
        <div className="flex flex-col items-center gap-3">
          <Pad game={game} k="drift" label="Handbrake drift" className="h-12 w-[4.25rem] text-[0.7rem] font-semibold uppercase tracking-[0.14em]">
            Drift
          </Pad>
          <Pad game={game} k="brake" label="Brake and reverse" className="h-[4.25rem] w-[4.25rem]">
            <span className="flex flex-col items-center text-[0.65rem] font-semibold uppercase leading-tight tracking-[0.14em]">
              <Icon d={I.down} size={24} />
              Brake
            </span>
          </Pad>
        </div>
        <Pad game={game} k="gas" label="Accelerate" className="h-[5.75rem] w-[5.75rem] border-amber/70 bg-amber/20">
          <span className="flex flex-col items-center text-[0.7rem] font-semibold uppercase leading-tight tracking-[0.16em] text-amber">
            <Icon d={I.up} size={32} />
            Gas
          </span>
        </Pad>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ overlays
function PrimaryButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group inline-flex min-h-12 cursor-pointer items-center gap-3 rounded-full bg-amber px-7 py-3 font-hud text-lg font-semibold uppercase tracking-[0.16em] text-[#17110a] shadow-[0_10px_40px_-8px_rgba(255,180,84,0.7)] transition duration-150 hover:bg-[#ffc778] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white active:scale-[0.97]"
    >
      {children}
      <span className="transition-transform duration-150 group-hover:translate-x-1">
        <Icon d="M5 12h14M13 6l6 6-6 6" />
      </span>
    </button>
  );
}

function GhostButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex min-h-12 cursor-pointer items-center gap-2 rounded-full border border-white/35 bg-black/30 px-6 py-3 font-hud text-base font-semibold uppercase tracking-[0.16em] text-white backdrop-blur-sm transition-colors duration-150 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-amber active:bg-white/25"
    >
      {children}
    </button>
  );
}

export function TitleScreen({ hud, game, touch }: { hud: Hud; game: Game; touch: boolean }) {
  return (
    <div className="absolute inset-0 flex flex-col justify-end overflow-y-auto text-white">
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/90 via-black/25 to-black/30" />
      <div className="pointer-events-none absolute inset-y-0 left-0 w-full bg-gradient-to-r from-black/55 to-transparent sm:w-2/3" />
      <div className="animate-rise relative w-full max-w-3xl px-6 pb-[max(1.75rem,env(safe-area-inset-bottom))] pt-10 sm:px-12 sm:pb-12">
        <div className="font-hud text-sm font-semibold uppercase tracking-[0.34em] text-amber">A ray-traced courier run</div>
        <h1 className="mt-2 font-display text-[4.2rem] italic leading-[0.9] tracking-tight drop-shadow-[0_4px_30px_rgba(0,0,0,0.6)] sm:text-[7.5rem]">Blue Hour</h1>
        <p className="mt-4 max-w-xl font-body text-base leading-relaxed text-white/85 sm:text-lg">
          The rain has just stopped and every street is a mirror. Chase the light beacons across the city before your clock runs out. Each level brings later
          light, thicker traffic and less time.
        </p>
        <div className="mt-6 flex flex-wrap items-center gap-4">
          <PrimaryButton onClick={() => game.startRun()}>Start driving</PrimaryButton>
          <GhostButton onClick={() => game.toggleMute()}>
            <Icon d={hud.muted ? I.mute : I.sound} size={18} />
            {hud.muted ? "Sound off" : "Sound on"}
          </GhostButton>
          {hud.best > 0 && (
            <div className="font-hud text-sm font-medium uppercase tracking-[0.18em] text-white/70">
              Best <span className="text-lg font-semibold tabular-nums text-white">{fmt(hud.best)}</span>
            </div>
          )}
        </div>
        <dl className="mt-7 grid max-w-xl grid-cols-2 gap-x-6 gap-y-2.5 border-t border-white/20 pt-4 font-hud text-[0.82rem] font-medium uppercase tracking-[0.14em] text-white/75 sm:grid-cols-4">
          {touch ? (
            <>
              <Legend k="◀ ▶" v="Steer" />
              <Legend k="Gas" v="Accelerate" />
              <Legend k="Brake" v="Slow / reverse" />
              <Legend k="Drift" v="Handbrake" />
            </>
          ) : (
            <>
              <Legend k="W A S D / Arrows" v="Drive" />
              <Legend k="Space" v="Handbrake drift" />
              <Legend k="P / Esc" v="Pause" />
              <Legend k="M" v="Mute" />
            </>
          )}
        </dl>
      </div>
    </div>
  );
}

const Legend = ({ k, v }: { k: string; v: string }) => (
  <div>
    <dt className="font-semibold text-white">{k}</dt>
    <dd className="text-white/65">{v}</dd>
  </div>
);

export function PauseScreen({ hud, game }: { hud: Hud; game: Game }) {
  return (
    <div className="absolute inset-0 grid place-items-center bg-black/55 p-6 text-white backdrop-blur-[3px]">
      <div className="animate-rise w-full max-w-sm text-center">
        <div className="font-hud text-sm font-semibold uppercase tracking-[0.34em] text-amber">
          Level {hud.level} · {hud.levelName}
        </div>
        <h2 className="mt-1 font-display text-7xl italic leading-none">Paused</h2>
        <div className="mt-8 flex flex-col items-center gap-3">
          <PrimaryButton onClick={() => game.togglePause()}>Resume</PrimaryButton>
          <GhostButton onClick={() => game.toggleMute()}>
            <Icon d={hud.muted ? I.mute : I.sound} size={18} />
            {hud.muted ? "Sound off" : "Sound on"}
          </GhostButton>
          <GhostButton onClick={() => game.quitToMenu()}>Quit to title</GhostButton>
        </div>
      </div>
    </div>
  );
}

export function GameOverScreen({ hud, game }: { hud: Hud; game: Game }) {
  return (
    <div className="absolute inset-0 grid place-items-center overflow-y-auto bg-gradient-to-t from-black/85 via-black/45 to-black/55 p-6 text-white">
      <div className="animate-rise w-full max-w-md text-center">
        <div className="font-hud text-sm font-semibold uppercase tracking-[0.34em] text-[#ff8a70]">Out of time</div>
        <h2 className="mt-1 font-display text-6xl italic leading-none sm:text-7xl">{hud.newBest ? "New best run" : "Run over"}</h2>
        <div className="mt-6 font-hud text-[4.5rem] font-semibold leading-none tabular-nums sm:text-[5.5rem]">{fmt(hud.score)}</div>
        <div className="font-hud text-sm font-medium uppercase tracking-[0.2em] text-white/70">
          Best <span className="tabular-nums text-white">{fmt(hud.best)}</span>
        </div>
        <div className="mx-auto mt-6 grid max-w-sm grid-cols-3 divide-x divide-white/20 border-y border-white/20 py-3 font-hud">
          <Stat label="Level" value={hud.level} />
          <Stat label="Beacons" value={hud.deliveries} />
          <Stat label="Near misses" value={hud.nearMisses} />
        </div>
        <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
          <PrimaryButton onClick={() => game.startRun()}>Drive again</PrimaryButton>
          <GhostButton onClick={() => game.quitToMenu()}>Title</GhostButton>
        </div>
      </div>
    </div>
  );
}

const Stat = ({ label, value }: { label: string; value: number }) => (
  <div className="px-2">
    <div className="text-3xl font-semibold tabular-nums">{value}</div>
    <div className="text-[0.7rem] font-semibold uppercase tracking-[0.18em] text-white/65">{label}</div>
  </div>
);
