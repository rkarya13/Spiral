import { useEffect, useRef, useState } from "react";
import { Game, type Hud } from "./game/game";
import { GameOverScreen, HudView, PauseScreen, TitleScreen, TouchControls } from "./ui";

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mapRef = useRef<HTMLCanvasElement>(null);
  const [game, setGame] = useState<Game | null>(null);
  const [hud, setHud] = useState<Hud | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [touch, setTouch] = useState(() => typeof window !== "undefined" && (window.matchMedia?.("(pointer: coarse)").matches ?? false));

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let g: Game | null = null;
    let cancelled = false;
    // let the loading screen paint before the (blocking) shader compile starts
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      try {
        g = new Game(canvas);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return;
      }
      g.onHud = setHud;
      g.start();
      g.pushHud();
      setGame(g);
    }, 60);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      g?.stop();
      setGame(null);
    };
  }, []);

  // the minimap canvas only exists while the HUD is mounted
  useEffect(() => {
    if (game) game.minimap = mapRef.current;
  });

  useEffect(() => {
    const onTouch = () => setTouch(true);
    window.addEventListener("touchstart", onTouch, { passive: true, once: true });
    const noMenu = (e: Event) => e.preventDefault();
    window.addEventListener("contextmenu", noMenu);
    return () => {
      window.removeEventListener("touchstart", onTouch);
      window.removeEventListener("contextmenu", noMenu);
    };
  }, []);

  const inRun = hud && (hud.phase === "playing" || hud.phase === "paused");

  return (
    <div className="fixed inset-0 overflow-hidden bg-[#05070c]">
      <canvas ref={canvasRef} className="absolute inset-0 block h-full w-full touch-none" />
      {error && (
        <div className="absolute inset-0 grid place-items-center p-8 text-center text-white">
          <div className="max-w-md">
            <h1 className="font-display text-5xl italic">Blue Hour</h1>
            <p className="mt-4 font-body text-lg text-white/85">This game ray-traces the city on your graphics card and needs WebGL 2, which could not be started here.</p>
            <p className="mt-3 break-words font-body text-sm text-white/60">{error}</p>
          </div>
        </div>
      )}
      {!game && !error && (
        <div className="absolute inset-0 grid place-items-center p-8 text-center text-white" role="status">
          <div>
            <div className="font-display text-6xl italic">Blue Hour</div>
            <div className="mt-4 animate-pulse-fast font-hud text-sm font-semibold uppercase tracking-[0.3em] text-amber">Warming up the ray tracer…</div>
          </div>
        </div>
      )}
      {game && hud && (
        <>
          {inRun && <HudView hud={hud} game={game} mapRef={mapRef} touch={touch} />}
          {hud.phase === "playing" && touch && <TouchControls game={game} />}
          {hud.phase === "menu" && <TitleScreen hud={hud} game={game} touch={touch} />}
          {hud.phase === "paused" && <PauseScreen hud={hud} game={game} />}
          {hud.phase === "gameover" && <GameOverScreen hud={hud} game={game} />}
        </>
      )}
    </div>
  );
}
