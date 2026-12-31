import type { Stickman } from '../entities/Stickman';
import { segRect } from './Physics';
import { clamp, emptyCommand, type PlayerCommand } from './types';
import type { World } from './World';

export type InputMode = 'kbm' | 'gamepad';
export type ControllerBrand = 'playstation' | 'xbox' | 'generic';
export type AimAssistMode = 'off' | 'standard' | 'strong';

export interface GamepadGlyphs {
  brand: ControllerBrand;
  shortTag: string;
  fire: string;
  crouch: string;
  jump: string;
  roll: string;
  reload: string;
  swap: string;
  frag: string;
  smoke: string;
  melee: string;
  nuke: string;
  pause: string;
  scoreboard: string;
}

export interface GamepadMetaActions {
  pausePressed: boolean;
  skipPressed: boolean;
  scoreboardHeld: boolean;
  spectateDelta: number;
  sandboxCrate: boolean;
  sandboxRespawn: boolean;
}

export interface AimAssistParams {
  /** Half-angle of magnetic activation cone (radians). */
  coneRad: number;
  /** Half-angle where right-stick steering slows down over targets (radians). */
  slowConeRad: number;
  /** Fractional slowdown (0..1) applied to right-stick turn rate inside slowConeRad. */
  slowFactor: number;
  /** Angular pull speed toward valid targets (rad/s). */
  pullRate: number;
  /** Rotational tracking fraction for strafing/jumping targets (0..1). */
  strafeTrack: number;
  /** Inner angular forgiveness cone for soft micro-snap precision (radians). */
  snapConeRad: number;
  /** Max angular correction cap inside the forgiveness window (radians). */
  snapMaxRad: number;
  /** Pull priority multiplier when standing player aims at a crouch-peeking enemy behind 36px cover. */
  crouchPeekBoost: number;
}

export const AIM_ASSIST_CONFIG: Record<Exclude<AimAssistMode, 'off'>, AimAssistParams> = {
  standard: {
    coneRad: (18 * Math.PI) / 180,
    slowConeRad: (14 * Math.PI) / 180,
    slowFactor: 0.42,
    pullRate: 6.5,
    strafeTrack: 0.42,
    snapConeRad: (3.2 * Math.PI) / 180,
    snapMaxRad: (2.8 * Math.PI) / 180,
    crouchPeekBoost: 1.18,
  },
  strong: {
    coneRad: (26 * Math.PI) / 180,
    slowConeRad: (20 * Math.PI) / 180,
    slowFactor: 0.58,
    pullRate: 11.5,
    strafeTrack: 0.72,
    snapConeRad: (5.5 * Math.PI) / 180,
    snapMaxRad: (5.0 * Math.PI) / 180,
    crouchPeekBoost: 1.25,
  },
};

export const LEFT_STICK_DEADZONE = 0.18;
export const RIGHT_STICK_DEADZONE = 0.17;
export const TRIGGER_THRESHOLD = 0.28;

const DOUBLE_FLICK_DOWN_WINDOW = 0.3;
const HOLD_DROP_SEC = 0.45;
const DEFAULT_AIM_DIST = 230;

function wrapAngle(a: number): number {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

function detectBrand(id: string): ControllerBrand {
  const s = id.toLowerCase();
  if (
    s.includes('dualsense') ||
    s.includes('dualshock') ||
    s.includes('playstation') ||
    s.includes('sony') ||
    s.includes('054c') ||
    s.includes('wireless controller')
  ) {
    return 'playstation';
  }
  if (s.includes('xbox') || s.includes('xinput') || s.includes('microsoft') || s.includes('045e')) {
    return 'xbox';
  }
  return 'generic';
}

export function getGlyphsForBrand(brand: ControllerBrand): GamepadGlyphs {
  if (brand === 'playstation') {
    return {
      brand,
      shortTag: 'PS',
      fire: 'R2',
      crouch: 'L2',
      jump: '✕',
      roll: '○',
      reload: '□',
      swap: '△',
      frag: 'R1',
      smoke: 'L1',
      melee: 'R3',
      nuke: '▲',
      pause: 'OPTIONS',
      scoreboard: 'SHARE',
    };
  }
  return {
    brand,
    shortTag: 'XBOX',
    fire: 'RT',
    crouch: 'LT',
    jump: 'A',
    roll: 'B',
    reload: 'X',
    swap: 'Y',
    frag: 'RB',
    smoke: 'LB',
    melee: 'R3',
    nuke: 'D-UP',
    pause: 'START',
    scoreboard: 'VIEW',
  };
}

/** Distance from point (px, py) to segment (x0, y0)-(x1, y1). */
function pointToSegmentDistSq(px: number, py: number, x0: number, y0: number, x1: number, y1: number): number {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return (px - x0) * (px - x0) + (py - y0) * (py - y0);
  const t = clamp(((px - x0) * dx + (py - y0) * dy) / lenSq, 0, 1);
  const cx = x0 + dx * t;
  const cy = y0 + dy * t;
  return (px - cx) * (px - cx) + (py - cy) * (py - cy);
}

/**
 * Full PlayStation / Xbox Web Gamepad API handler + controller-only aim assist.
 * Strictly zero effect on Mouse + Keyboard when activeMode === 'kbm'.
 */
export class GamepadManager {
  activeMode: InputMode = 'kbm';
  connected = false;
  brand: ControllerBrand = 'generic';
  controllerName = '';
  aimAngle = 0;
  aimWorldX = 0;
  aimWorldY = 0;
  assistLocked = false;
  private trackedTargetId = -1;
  private trackedHoldT = 0;

  private prevBtns: boolean[] = new Array(20).fill(false);
  private prevStickDown = false;
  private lastStickDownAt = -99;
  private xHoldTime = 0;
  private xDropFired = false;
  private holdingFrag = false;
  private holdingSmoke = false;
  private pendingGrenadeThrow: 'frag' | 'smoke' | null = null;
  private initializedAim = false;
  private edgesCommittedThisFrame = false;

  onConnectionChange: (() => void) | null = null;
  onModeChange: ((mode: InputMode) => void) | null = null;

  constructor() {
    window.addEventListener('gamepadconnected', () => this.refreshConnection());
    window.addEventListener('gamepaddisconnected', () => this.refreshConnection());
    this.refreshConnection();
  }

  get glyphs(): GamepadGlyphs {
    return getGlyphsForBrand(this.brand);
  }

  private getActiveGamepad(): Gamepad | null {
    if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return null;
    const pads = navigator.getGamepads();
    if (!pads) return null;
    for (let i = 0; i < pads.length; i++) {
      const gp = pads[i];
      if (gp && gp.connected) return gp;
    }
    return null;
  }

  refreshConnection(): void {
    const gp = this.getActiveGamepad();
    const wasConn = this.connected;
    const prevName = this.controllerName;
    if (gp) {
      this.connected = true;
      this.controllerName = gp.id || 'Standard Gamepad';
      this.brand = detectBrand(this.controllerName);
    } else {
      this.connected = false;
      this.controllerName = '';
      this.brand = 'generic';
      this.assistLocked = false;
      this.holdingFrag = false;
      this.holdingSmoke = false;
      this.pendingGrenadeThrow = null;
      this.prevBtns.fill(false);
      if (this.activeMode === 'gamepad') {
        this.activeMode = 'kbm';
        this.onModeChange?.('kbm');
      }
    }
    if (wasConn !== this.connected || prevName !== this.controllerName) {
      this.onConnectionChange?.();
    }
  }

  notifyKbmActivity(): void {
    if (this.activeMode !== 'kbm') {
      this.activeMode = 'kbm';
      this.assistLocked = false;
      this.holdingFrag = false;
      this.holdingSmoke = false;
      this.pendingGrenadeThrow = null;
      this.onModeChange?.('kbm');
    }
  }

  resetMatchState(initialAngle = 0): void {
    this.aimAngle = initialAngle;
    this.initializedAim = true;
    this.assistLocked = false;
    this.trackedTargetId = -1;
    this.trackedHoldT = 0;
    this.holdingFrag = false;
    this.holdingSmoke = false;
    this.pendingGrenadeThrow = null;
    this.xHoldTime = 0;
    this.xDropFired = false;
  }

  private readBtn(gp: Gamepad, idx: number, trigger = false): boolean {
    const b = gp.buttons[idx];
    if (!b) return false;
    return trigger ? b.value >= TRIGGER_THRESHOLD || b.pressed : b.pressed || b.value > 0.5;
  }

  private readStick(ax: number, ay: number, deadzone: number, curve = 1): { x: number; y: number; mag: number } {
    const mag = Math.hypot(ax, ay);
    if (mag <= deadzone) return { x: 0, y: 0, mag: 0 };
    const norm = clamp((mag - deadzone) / (1 - deadzone), 0, 1);
    const curved = curve === 1 ? norm : Math.pow(norm, curve);
    const scale = curved / mag;
    return { x: ax * scale, y: ay * scale, mag: curved };
  }

  /**
   * Polls the gamepad once per frame for meta actions (pause, scoreboard, spectate)
   * AND detects automatic switch to `'gamepad'` input mode.
   */
  pollMeta(allowModeSwitch = true): GamepadMetaActions {
    this.edgesCommittedThisFrame = false;
    const out: GamepadMetaActions = {
      pausePressed: false,
      skipPressed: false,
      scoreboardHeld: false,
      spectateDelta: 0,
      sandboxCrate: false,
      sandboxRespawn: false,
    };

    const gp = this.getActiveGamepad();
    if (!gp) {
      if (this.connected) this.refreshConnection();
      return out;
    }
    if (!this.connected) this.refreshConnection();

    const btns = new Array<boolean>(16);
    let anyBtn = false;
    for (let i = 0; i < 16; i++) {
      const pressed = this.readBtn(gp, i, i === 6 || i === 7);
      btns[i] = pressed;
      if (pressed) anyBtn = true;
    }

    const ls = this.readStick(gp.axes[0] ?? 0, gp.axes[1] ?? 0, LEFT_STICK_DEADZONE);
    const rs = this.readStick(gp.axes[2] ?? 0, gp.axes[3] ?? 0, RIGHT_STICK_DEADZONE, 1.15);

    if (allowModeSwitch && (anyBtn || ls.mag > 0 || rs.mag > 0)) {
      if (this.activeMode !== 'gamepad') {
        this.activeMode = 'gamepad';
        this.initializedAim = false;
        this.onModeChange?.('gamepad');
      }
    }

    const hit = (i: number) => btns[i] && !this.prevBtns[i];

    // Start / Options (btn 9) toggles pause cleanly even when paused
    if (hit(9)) out.pausePressed = true;
    // A / Cross (btn 0) or Start / Options (btn 9) skips POTG replay cleanly
    if (hit(0) || hit(9)) out.skipPressed = true;
    // View / Share (btn 8) holds scoreboard
    out.scoreboardHeld = btns[8];
    // Spectate cycling & Sandbox shortcuts via D-Pad Left (14) / Right (15)
    if (hit(14)) {
      out.spectateDelta = -1;
      out.sandboxCrate = true;
    } else if (hit(15)) {
      out.spectateDelta = 1;
      out.sandboxRespawn = true;
    }

    return out;
  }

  /** Call once at the end of each animation frame so edges never stick when gameplay isn't consuming commands. */
  finishFrame(): void {
    if (this.edgesCommittedThisFrame) return;
    const gp = this.getActiveGamepad();
    if (!gp) {
      this.prevBtns.fill(false);
      return;
    }
    for (let i = 0; i < 16; i++) {
      this.prevBtns[i] = this.readBtn(gp, i, i === 6 || i === 7);
    }
    this.edgesCommittedThisFrame = true;
  }

  /**
   * Builds a PlayerCommand from the active gamepad + runs controller-only aim assist.
   * Only called when `activeMode === 'gamepad'`.
   */
  buildCommand(
    local: Stickman,
    world: World,
    dt: number,
    assistMode: AimAssistMode,
  ): PlayerCommand {
    const c = emptyCommand();
    const gp = this.getActiveGamepad();
    const sh = local.shoulder();
    if (!gp) {
      this.assistLocked = false;
      c.aimX = sh.x + Math.cos(this.aimAngle) * DEFAULT_AIM_DIST;
      c.aimY = sh.y + Math.sin(this.aimAngle) * DEFAULT_AIM_DIST;
      this.aimWorldX = c.aimX;
      this.aimWorldY = c.aimY;
      return c;
    }

    if (!this.initializedAim) {
      this.aimAngle = local.aim;
      this.initializedAim = true;
    }

    const btns = new Array<boolean>(16);
    for (let i = 0; i < 16; i++) {
      btns[i] = this.readBtn(gp, i, i === 6 || i === 7);
    }
    const hit = (i: number) => btns[i] && !this.prevBtns[i];
    const rel = (i: number) => !btns[i] && this.prevBtns[i];

    // 1. Movement & Crouch (Left Stick + L2/LT + L3)
    const ls = this.readStick(gp.axes[0] ?? 0, gp.axes[1] ?? 0, LEFT_STICK_DEADZONE);
    const rs = this.readStick(gp.axes[2] ?? 0, gp.axes[3] ?? 0, RIGHT_STICK_DEADZONE, 1.15);

    c.moveX = Math.abs(ls.x) > 0.08 ? clamp(ls.x * 1.15, -1, 1) : 0;
    c.up = ls.y < -0.46;
    const stickDown = ls.y > 0.62;
    const l2Crouch = btns[6];
    const l3Crouch = btns[10];
    c.down = l2Crouch || l3Crouch || stickDown;
    // Holding L2 / LT simultaneously activates Crouch + Soft ADS for crisp 36px crouch-peek duels
    c.ads = l2Crouch;

    // Double-flick Left Stick Down drops through one-way platforms (alongside L2 + A)
    if (stickDown && !this.prevStickDown) {
      const now = performance.now() * 0.001;
      if (now - this.lastStickDownAt <= DOUBLE_FLICK_DOWN_WINDOW) {
        c.dropDown = true;
        this.lastStickDownAt = -99;
      } else {
        this.lastStickDownAt = now;
      }
    }
    this.prevStickDown = stickDown;

    // 2. Jump / Double Jump / Wall-Jump / Jetpack (A / Cross = btn 0)
    c.jump = hit(0);
    c.jumpHeld = btns[0];
    c.spaceHeld = btns[0];

    // 3. Fire (R2 / RT = btn 7)
    c.fire = btns[7];
    c.firePressed = hit(7);

    // 4. Reload (X / Square = btn 2 tap) & Drop Primary Weapon (Hold X 0.45s or D-Pad Down = btn 13)
    if (hit(2)) {
      c.reload = true;
      this.xHoldTime = 0;
      this.xDropFired = false;
    } else if (btns[2]) {
      this.xHoldTime += dt;
      if (!this.xDropFired && this.xHoldTime >= HOLD_DROP_SEC) {
        this.xDropFired = true;
        c.dropWeapon = true;
      }
    } else {
      this.xHoldTime = 0;
      this.xDropFired = false;
    }
    if (hit(13)) {
      if (local.hasTurret) c.deployTurret = true;
      else c.dropWeapon = true;
    }

    // 5. Grenades: R1/RB (btn 5) = Frag, L1/LB (btn 4) = Smoke (Hold for trajectory arc -> Release to throw!)
    const noGadgets = world.mode === 'gungame' || world.mode === 'mirror';
    if (!noGadgets) {
      if (hit(5) && local.grenades > 0) {
        this.holdingFrag = true;
        this.holdingSmoke = false;
        this.pendingGrenadeThrow = null;
        c.switchSlot = 3;
      } else if (rel(5) && this.holdingFrag) {
        this.holdingFrag = false;
        this.pendingGrenadeThrow = 'frag';
      }

      if (hit(4) && local.smokeGrenades > 0) {
        this.holdingSmoke = true;
        this.holdingFrag = false;
        this.pendingGrenadeThrow = null;
        c.switchSlot = 4;
      } else if (rel(4) && this.holdingSmoke) {
        this.holdingSmoke = false;
        this.pendingGrenadeThrow = 'smoke';
      }
    } else {
      this.holdingFrag = false;
      this.holdingSmoke = false;
      this.pendingGrenadeThrow = null;
    }

    // 6. B / Circle (btn 1): Cancel held grenade OR Tactical Dodge Roll
    if (hit(1)) {
      if (local.isHoldingGrenade || this.holdingFrag || this.holdingSmoke || this.pendingGrenadeThrow) {
        c.cancelGadget = true;
        this.holdingFrag = false;
        this.holdingSmoke = false;
        this.pendingGrenadeThrow = null;
      } else {
        c.roll = true;
      }
    }

    // Flush queued release-throw once grenade draw finishes
    if (this.pendingGrenadeThrow && !c.cancelGadget) {
      const expectedSlot = this.pendingGrenadeThrow === 'frag' ? 3 : 4;
      if (local.slot === expectedSlot && local.switchT <= 0 && !local.rolling && !local.holstered) {
        c.firePressed = true;
        this.pendingGrenadeThrow = null;
      } else if (local.slot !== expectedSlot && c.switchSlot !== expectedSlot) {
        this.pendingGrenadeThrow = null;
      }
    }

    // 7. Y / Triangle (btn 3): Smart weapon swap (disabled in FFA Mirror; Primary -> Knife in Gun Game)
    if (hit(3)) {
      this.holdingFrag = false;
      this.holdingSmoke = false;
      this.pendingGrenadeThrow = null;
      if (world.mode !== 'mirror') {
        c.switchSlot = this.pickNextWeaponSlot(local, world.mode === 'gungame');
      }
    }

    // 8. R3 (btn 11): Quick Melee / Throw Knife (disabled in FFA Mirror unless knife is the mirrored weapon)
    if (hit(11)) {
      if (local.slot === 2 && local.hasKnife && !noGadgets) {
        c.throwKnife = true;
      } else if (local.hasKnife && world.mode !== 'mirror') {
        this.holdingFrag = false;
        this.holdingSmoke = false;
        this.pendingGrenadeThrow = null;
        c.switchSlot = 2;
      }
    }

    // 9. D-Pad Up (btn 12): Call Tactical Nuke (5-kill streak)
    if (hit(12)) {
      c.callNuke = true;
    }

    // 10. 360° Right-Stick Aim + Controller-Only Aim Assist
    const isMoving = Math.abs(c.moveX) > 0.1 || Math.abs(local.vx) > 25 || !local.grounded;
    const isFiring = c.fire || c.firePressed;
    const assistActive =
      this.activeMode === 'gamepad' &&
      assistMode !== 'off' &&
      local.alive &&
      !local.rolling &&
      !local.isHoldingGrenade &&
      !this.holdingFrag &&
      !this.holdingSmoke;

    const target = assistActive ? this.findAimAssistTarget(local, world, assistMode) : null;

    if (rs.mag > 0) {
      const desiredAngle = Math.atan2(rs.y, rs.x);
      let delta = wrapAngle(desiredAngle - this.aimAngle);
      let turnSpeed = 16 + rs.mag * 18; // Fast responsive 360° stick steering

      // Sticky slowdown when steering across an enemy inside the slowdown cone
      if (target && assistMode !== 'off') {
        const cfg = AIM_ASSIST_CONFIG[assistMode];
        if (Math.abs(target.angDiff) <= cfg.slowConeRad) {
          const proximity = 1 - Math.abs(target.angDiff) / cfg.slowConeRad;
          turnSpeed *= 1 - cfg.slowFactor * (0.45 + 0.55 * proximity);
        }
      }

      const maxStep = turnSpeed * dt;
      if (Math.abs(delta) <= maxStep) {
        this.aimAngle = desiredAngle;
      } else {
        this.aimAngle = wrapAngle(this.aimAngle + Math.sign(delta) * maxStep);
      }
    } else if (!target && Math.abs(c.moveX) > 0.35) {
      // Natural 2D facing mirror when walking left/right without touching Right Stick
      const wantRight = c.moveX > 0;
      const curCos = Math.cos(this.aimAngle);
      if ((wantRight && curCos < -0.15) || (!wantRight && curCos > 0.15)) {
        const mirrored = Math.atan2(Math.sin(this.aimAngle), -curCos);
        const d = wrapAngle(mirrored - this.aimAngle);
        this.aimAngle = wrapAngle(this.aimAngle + d * Math.min(1, dt * 16));
      }
    }

    let aimDist = DEFAULT_AIM_DIST;
    this.assistLocked = false;

    if (target && assistMode !== 'off') {
      const cfg = AIM_ASSIST_CONFIG[assistMode];
      const freshDiff = wrapAngle(target.angle - this.aimAngle);
      const absDiff = Math.abs(freshDiff);

      if (absDiff <= cfg.coneRad) {
        this.assistLocked = true;
        const coneWeight = 1 - absDiff / cfg.coneRad; // Stronger pull near center of cone
        const engagement = rs.mag > 0 || isFiring ? 1.0 : isMoving ? cfg.strafeTrack : 0.25;
        const peekMult = target.isCrouchPeek && !local.crouching ? cfg.crouchPeekBoost : 1.0;

        // Smooth magnetic pull toward visible enemy
        const pull = cfg.pullRate * (0.42 + 0.58 * coneWeight) * engagement * peekMult * dt;
        const step = Math.sign(freshDiff) * Math.min(absDiff, pull);
        this.aimAngle = wrapAngle(this.aimAngle + step);

        // Subtle precision micro-snap forgiveness within tight inner cone (never robotic instant snap)
        const remDiff = wrapAngle(target.angle - this.aimAngle);
        const absRem = Math.abs(remDiff);
        if ((rs.mag > 0 || isFiring || isMoving) && absRem <= cfg.snapConeRad) {
          const clampedSnap = Math.min(absRem, cfg.snapMaxRad);
          const damp = 1 - Math.exp(-dt * (isFiring ? 26 : 16));
          this.aimAngle = wrapAngle(this.aimAngle + Math.sign(remDiff) * clampedSnap * damp);
        }

        aimDist = clamp(target.dist, 95, 360);
      }
    }

    this.aimWorldX = sh.x + Math.cos(this.aimAngle) * aimDist;
    this.aimWorldY = sh.y + Math.sin(this.aimAngle) * aimDist;
    c.aimX = this.aimWorldX;
    c.aimY = this.aimWorldY;

    // Commit previous button states for edge detection on next tick
    for (let i = 0; i < 16; i++) {
      this.prevBtns[i] = btns[i];
    }
    this.edgesCommittedThisFrame = true;

    return c;
  }

  private pickNextWeaponSlot(local: Stickman, isGunGame: boolean): number {
    if (isGunGame) {
      if (local.slot === 0 && local.hasKnife) return 2;
      if (local.hasPrimary) return 0;
      return 2;
    }
    const primary = local.weapons[0];
    const primaryUsable = local.hasPrimary && !(primary.def.powerWeapon && primary.ammo <= 0);

    // If holding a grenade, return immediately to Primary (if usable) else Secondary
    if (local.isHoldingGrenade) {
      return primaryUsable ? 0 : 1;
    }

    // Cycle Primary -> Secondary -> Knife -> Primary (cleanly skipping dropped/empty Power Weapons)
    if (local.slot === 0) return 1;
    if (local.slot === 1) {
      if (local.hasKnife) return 2;
      return primaryUsable ? 0 : 1;
    }
    // From Knife (slot 2)
    return primaryUsable ? 0 : 1;
  }

  private hasLineOfSight(world: World, x0: number, y0: number, x1: number, y1: number): boolean {
    const solids = world.getSolids();
    for (let i = 0; i < solids.length; i++) {
      const s = solids[i];
      if (s.oneWay) continue;
      if (segRect(x0, y0, x1, y1, s)) return false;
    }
    // Dense smoke clouds block controller aim assist so smoke grenades stay tactically viable
    for (let i = 0; i < world.smokes.length; i++) {
      const sm = world.smokes[i];
      if (sm.life <= 0.35) continue;
      const rad = sm.r * 0.82;
      if (pointToSegmentDistSq(sm.x, sm.y, x0, y0, x1, y1) < rad * rad) return false;
    }
    return true;
  }

  private findAimAssistTarget(
    local: Stickman,
    world: World,
    mode: Exclude<AimAssistMode, 'off'>,
  ): { id: number; angle: number; angDiff: number; dist: number; isCrouchPeek: boolean } | null {
    const cfg = AIM_ASSIST_CONFIG[mode];
    const sh = local.shoulder();
    const wRange = local.weapon.def.range || 650;
    const maxDist = clamp(wRange * 1.05, 420, 880);
    const maxDistSq = maxDist * maxDist;

    let best: { id: number; angle: number; angDiff: number; dist: number; isCrouchPeek: boolean; score: number } | null = null;

    for (let i = 0; i < world.players.length; i++) {
      const e = world.players[i];
      if (e.id === local.id || !e.alive || e.disconnected || !world.hostile(local, e)) continue;

      const torsoX = e.x;
      const torsoY = e.y - e.h * 0.58;
      const dx0 = torsoX - sh.x;
      const dy0 = torsoY - sh.y;
      const distSq = dx0 * dx0 + dy0 * dy0;
      if (distSq > maxDistSq || distSq < 16) continue;

      const head = e.head();
      const headX = head ? head.x : torsoX;
      const headY = head ? head.y : e.y - e.h + 8;

      // Quick angle reject before LOS checks
      const torsoAng = Math.atan2(torsoY - sh.y, torsoX - sh.x);
      const headAng = Math.atan2(headY - sh.y, headX - sh.x);
      const torsoDiff = wrapAngle(torsoAng - this.aimAngle);
      const headDiff = wrapAngle(headAng - this.aimAngle);
      if (Math.min(Math.abs(torsoDiff), Math.abs(headDiff)) > cfg.coneRad) continue;

      const torsoClear = this.hasLineOfSight(world, sh.x, sh.y, torsoX, torsoY);
      const headClear = this.hasLineOfSight(world, sh.x, sh.y, headX, headY);
      if (!torsoClear && !headClear) continue;

      // Crouch-peek detection: head peeks above 36px cover while lower body is shielded, or enemy crouched behind cover
      const isCrouchPeek = (headClear && !torsoClear) || (e.crouching && headClear);

      // Prefer visible head when peeking over cover or when stick is already aligned near head; else upper torso
      let chosenAngle = torsoAng;
      let chosenDiff = torsoDiff;
      if (headClear && (!torsoClear || Math.abs(headDiff) < Math.abs(torsoDiff) * 0.75)) {
        chosenAngle = headAng;
        chosenDiff = headDiff;
      }

      const dist = Math.sqrt(distSq);
      // Lower score = higher priority: dominated by angular proximity, slight distance & crouch-peek tie-breaker
      let score = Math.abs(chosenDiff) + (dist / maxDist) * 0.14;
      if (isCrouchPeek && !local.crouching) score *= 0.85;
      if (e.id === this.trackedTargetId && this.trackedHoldT > 0) score *= 0.84;

      if (!best || score < best.score) {
        best = { id: e.id, angle: chosenAngle, angDiff: chosenDiff, dist, isCrouchPeek, score };
      }
    }

    if (best) {
      this.trackedTargetId = best.id;
      this.trackedHoldT = 0.18;
      return best;
    }
    this.trackedHoldT = Math.max(0, this.trackedHoldT - 0.016);
    if (this.trackedHoldT <= 0) this.trackedTargetId = -1;
    return null;
  }
}
