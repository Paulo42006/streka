import { emptyCommand, type PlayerCommand } from './types';

/** Max interval (seconds) between two S / Down presses to trigger double-tap platform drop-through. */
const DOUBLE_TAP_S_WINDOW = 0.28;

const BLOCKED_CTRL_CODES = new Set(['KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyP', 'KeyA', 'KeyR', 'KeyW']);
const BLOCKED_MATCH_KEYS = new Set([
  'Tab',
  'Space',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Backspace',
  'AltLeft',
  'AltRight',
  'F1',
  'F3',
  'F5',
  'F7',
]);

/** Returns true when keyboard focus is inside a text input, textarea, select, or contentEditable field. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target.isContentEditable
  );
}

/** Raw keyboard/mouse state -> PlayerCommand for the local player. */
export class Input {
  private keys = new Set<string>();
  private pressed = new Set<string>();
  mouseX = 0; // CSS px relative to canvas
  mouseY = 0;
  mouseDown = false;
  rightDown = false;
  private mousePressed = false;
  private rightPressed = false;
  private suppressAdsUntilRelease = false;
  private wheel = 0;
  private lastDownTapAt = -99;
  private hudNukeRequested = false;
  enabled = false;
  /** True strictly while actively in a match (not in lobby/menu) to suppress disruptive browser shortcuts. */
  matchActive = false;
  onEscape: (() => void) | null = null;
  onKbmActivity: (() => void) | null = null;
  private targetEl: HTMLCanvasElement;
  private rectLeft = 0;
  private rectTop = 0;
  private lastActivityMouseX = -999;
  private lastActivityMouseY = -999;

  /** Refresh cached canvas offset (called on resize / scroll / fullscreen change — never on mousemove). */
  syncRect(): void {
    const r = this.targetEl.getBoundingClientRect();
    this.rectLeft = r.left;
    this.rectTop = r.top;
  }

  constructor(target: HTMLCanvasElement) {
    this.targetEl = target;
    this.syncRect();
    window.addEventListener('resize', () => this.syncRect(), { passive: true });
    window.addEventListener('scroll', () => this.syncRect(), { passive: true });
    document.addEventListener('fullscreenchange', () => this.syncRect());
    window.addEventListener('keydown', (e) => {
      if (isEditableTarget(e.target)) return;
      const k = e.code;

      if (this.matchActive) {
        if (((e.ctrlKey || e.metaKey) && BLOCKED_CTRL_CODES.has(k)) || BLOCKED_MATCH_KEYS.has(k) || e.key === 'Alt') {
          e.preventDefault();
        }
      }

      if (!this.keys.has(k)) this.pressed.add(k);
      this.keys.add(k);
      this.onKbmActivity?.();
      if (k === 'Escape') this.onEscape?.();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.mouseDown = false;
      this.rightDown = false;
      this.suppressAdsUntilRelease = false;
    });
    window.addEventListener(
      'mousemove',
      (e) => {
        this.mouseX = e.clientX - this.rectLeft;
        this.mouseY = e.clientY - this.rectTop;
        const dx = this.mouseX - this.lastActivityMouseX;
        const dy = this.mouseY - this.lastActivityMouseY;
        if (dx * dx + dy * dy > 16) {
          this.lastActivityMouseX = this.mouseX;
          this.lastActivityMouseY = this.mouseY;
          this.onKbmActivity?.();
        }
      },
      { passive: true },
    );
    target.addEventListener('mousedown', (e) => {
      this.onKbmActivity?.();
      if (e.button === 0) {
        this.mouseDown = true;
        this.mousePressed = true;
      } else if (e.button === 2) {
        this.rightDown = true;
        this.rightPressed = true;
      }
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.mouseDown = false;
      else if (e.button === 2) {
        this.rightDown = false;
        this.suppressAdsUntilRelease = false;
      }
    });
    target.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('contextmenu', (e) => {
      if (this.matchActive && !isEditableTarget(e.target)) {
        e.preventDefault();
      }
    });
    target.addEventListener(
      'wheel',
      (e) => {
        if (this.matchActive) {
          this.wheel += Math.sign(e.deltaY);
          this.onKbmActivity?.();
          e.preventDefault();
        }
      },
      { passive: false },
    );
  }

  /** Triggered when the player clicks the HUD Nuke button. */
  requestHudNuke(): void {
    this.hudNukeRequested = true;
  }

  down(...codes: string[]): boolean {
    return codes.some((c) => this.keys.has(c));
  }
  hit(...codes: string[]): boolean {
    return codes.some((c) => this.pressed.has(c));
  }

  /** Build a command; edges are consumed so each press is seen exactly once. */
  buildCommand(aimX: number, aimY: number, currentSlot: number): PlayerCommand {
    const c = emptyCommand();
    if (!this.enabled) {
      this.clearEdges();
      c.aimX = aimX;
      c.aimY = aimY;
      return c;
    }
    const left = this.down('KeyA', 'ArrowLeft');
    const right = this.down('KeyD', 'ArrowRight');
    c.moveX = (right ? 1 : 0) - (left ? 1 : 0);
    c.up = this.down('KeyW', 'ArrowUp');
    c.down = this.down('KeyS', 'ArrowDown', 'ControlLeft');

    // Double-tap S (or Down Arrow) triggers platform drop-through alongside classic S + Space
    if (this.hit('KeyS', 'ArrowDown')) {
      const now = performance.now() * 0.001;
      if (now - this.lastDownTapAt <= DOUBLE_TAP_S_WINDOW) {
        c.dropDown = true;
        this.lastDownTapAt = -99;
      } else {
        this.lastDownTapAt = now;
      }
    }

    c.jump = this.hit('Space');
    c.upPressed = false; // W is strictly for climbing walls/ladders, never jumping
    c.jumpHeld = this.down('Space');
    c.spaceHeld = this.down('Space');
    c.roll = this.hit('ShiftLeft', 'ShiftRight');
    c.fire = this.mouseDown;
    c.firePressed = this.mousePressed;

    const holdingGrenade = currentSlot === 3 || currentSlot === 4;
    if (holdingGrenade && this.rightPressed) {
      // Right Click while holding a grenade cancels cleanly without throwing and returns to Primary weapon
      c.cancelGadget = true;
      this.suppressAdsUntilRelease = true;
    } else if (this.rightPressed && currentSlot === 2) {
      c.throwKnife = true;
      this.suppressAdsUntilRelease = true;
    } else {
      c.throwKnife = this.hit('KeyG');
    }
    c.ads = !holdingGrenade && currentSlot !== 2 && this.rightDown && !this.suppressAdsUntilRelease;

    c.throwGrenade = this.hit('KeyC');
    c.dropWeapon = this.hit('KeyX');
    c.deployTurret = this.hit('KeyE');
    c.callNuke = this.hit('KeyN') || this.hudNukeRequested;
    c.aimX = aimX;
    c.aimY = aimY;
    c.reload = this.hit('KeyR');

    if (this.hit('Digit1')) c.switchSlot = 0;
    else if (this.hit('Digit2')) c.switchSlot = 1;
    else if (this.hit('Digit3', 'KeyF')) c.switchSlot = 2;
    else if (this.hit('Digit4')) c.switchSlot = 3; // Lethal Frag Grenade in hand
    else if (this.hit('Digit5')) c.switchSlot = 4; // Smoke Grenade in hand
    else if (this.hit('KeyQ')) c.switchSlot = currentSlot === 0 ? 1 : 0;
    else if (this.wheel !== 0) {
      const baseSlot = currentSlot <= 2 ? currentSlot : 0;
      c.switchSlot = (baseSlot + (this.wheel > 0 ? 1 : 2)) % 3;
    }
    this.clearEdges();
    return c;
  }

  /** Returns raw keyboard/mouse state and consumes one-shot edges (used by Phase 2 BunkerScene). */
  consumeRawState(): {
    keys: ReadonlySet<string>;
    pressed: Set<string>;
    mouse: { x: number; y: number; down: boolean; pressed: boolean; wheel: number };
  } {
    const pressedCopy = new Set<string>(this.enabled ? this.pressed : []);
    const mouse = {
      x: this.mouseX,
      y: this.mouseY,
      down: this.enabled && this.mouseDown,
      pressed: this.enabled && this.mousePressed,
      wheel: this.enabled ? this.wheel : 0,
    };
    this.clearEdges();
    return {
      keys: this.enabled ? this.keys : new Set<string>(),
      pressed: pressedCopy,
      mouse,
    };
  }

  clearEdges(): void {
    this.pressed.clear();
    this.mousePressed = false;
    this.rightPressed = false;
    this.hudNukeRequested = false;
    this.wheel = 0;
  }
}
