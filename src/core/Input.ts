import { emptyCommand, type PlayerCommand } from './types';

/** Raw keyboard/mouse state -> PlayerCommand for the local player. */
export class Input {
  private keys = new Set<string>();
  private pressed = new Set<string>();
  mouseX = 0; // CSS px relative to canvas
  mouseY = 0;
  mouseDown = false;
  private mousePressed = false;
  private rightPressed = false;
  private wheel = 0;
  enabled = true;
  onEscape: (() => void) | null = null;

  constructor(target: HTMLCanvasElement) {
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement) return;
      const k = e.code;
      if (!this.keys.has(k)) this.pressed.add(k);
      this.keys.add(k);
      if (k === 'Escape') this.onEscape?.();
      if (this.enabled && ['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(k)) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.mouseDown = false;
    });
    window.addEventListener('mousemove', (e) => {
      const r = target.getBoundingClientRect();
      this.mouseX = e.clientX - r.left;
      this.mouseY = e.clientY - r.top;
    });
    target.addEventListener('mousedown', (e) => {
      if (e.button === 0) {
        this.mouseDown = true;
        this.mousePressed = true;
      } else if (e.button === 2) {
        this.rightPressed = true;
      }
    });
    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.mouseDown = false;
    });
    target.addEventListener('contextmenu', (e) => e.preventDefault());
    target.addEventListener(
      'wheel',
      (e) => {
        this.wheel += Math.sign(e.deltaY);
        e.preventDefault();
      },
      { passive: false },
    );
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
    c.jump = this.hit('Space');
    c.upPressed = false; // W is strictly for climbing walls/ladders, never jumping
    c.jumpHeld = this.down('Space');
    c.spaceHeld = this.down('Space');
    c.roll = this.hit('ShiftLeft', 'ShiftRight');
    c.fire = this.mouseDown;
    c.firePressed = this.mousePressed;
    c.throwKnife = this.rightPressed || this.hit('KeyG');
    c.throwGrenade = this.hit('KeyC');
    c.dropWeapon = this.hit('KeyX');
    c.aimX = aimX;
    c.aimY = aimY;
    c.reload = this.hit('KeyR');
    if (this.hit('Digit1')) c.switchSlot = 0;
    else if (this.hit('Digit2')) c.switchSlot = 1;
    else if (this.hit('Digit3', 'KeyF')) c.switchSlot = 2;
    else if (this.hit('KeyQ')) c.switchSlot = currentSlot === 0 ? 1 : 0;
    else if (this.wheel !== 0) c.switchSlot = (currentSlot + (this.wheel > 0 ? 1 : 2)) % 3;
    this.clearEdges();
    return c;
  }

  clearEdges(): void {
    this.pressed.clear();
    this.mousePressed = false;
    this.rightPressed = false;
    this.wheel = 0;
  }
}
