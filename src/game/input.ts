// Keyboard + touch input, merged into one analog control state.
export interface Controls {
  throttle: number; // -1..1
  steer: number; // -1..1 (right positive)
  handbrake: boolean;
}

export type TouchKey = "left" | "right" | "gas" | "brake" | "drift";

export class Input {
  private keys = new Set<string>();
  touch: Record<TouchKey, boolean> = { left: false, right: false, gas: false, brake: false, drift: false };
  /** analog steering from the touch wheel, -1..1; null when not in use */
  touchSteer: number | null = null;
  onAction: (action: "pause" | "mute" | "confirm") => void = () => {};

  private down = (e: KeyboardEvent) => {
    const k = e.code;
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(k)) e.preventDefault();
    if (e.repeat) return;
    this.keys.add(k);
    if (k === "Escape" || k === "KeyP") this.onAction("pause");
    else if (k === "KeyM") this.onAction("mute");
    else if (k === "Enter" && !(e.target instanceof HTMLButtonElement)) this.onAction("confirm");
  };
  private upH = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };
  private blur = () => {
    this.keys.clear();
    this.releaseTouch();
  };

  attach() {
    window.addEventListener("keydown", this.down);
    window.addEventListener("keyup", this.upH);
    window.addEventListener("blur", this.blur);
  }
  detach() {
    window.removeEventListener("keydown", this.down);
    window.removeEventListener("keyup", this.upH);
    window.removeEventListener("blur", this.blur);
  }
  releaseTouch() {
    this.touch = { left: false, right: false, gas: false, brake: false, drift: false };
    this.touchSteer = null;
  }

  read(): Controls {
    const k = this.keys;
    const t = this.touch;
    const up = k.has("ArrowUp") || k.has("KeyW") || t.gas;
    const dn = k.has("ArrowDown") || k.has("KeyS") || t.brake;
    const lf = k.has("ArrowLeft") || k.has("KeyA") || t.left;
    const rt = k.has("ArrowRight") || k.has("KeyD") || t.right;
    let steer = (rt ? 1 : 0) - (lf ? 1 : 0);
    if (this.touchSteer !== null) steer = this.touchSteer;
    return {
      throttle: (up ? 1 : 0) - (dn ? 1 : 0),
      steer,
      handbrake: k.has("Space") || t.drift,
    };
  }
}
