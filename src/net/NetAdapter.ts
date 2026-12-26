// Phase 2 networking seam.
//
// The simulation (World) is fully command-driven: every stickman is moved by a
// PlayerCommand each fixed tick, and every observable outcome is emitted as a
// GameEvent. To go online, a Socket.io adapter only needs to:
//   - send the local PlayerCommand each tick (client -> server)
//   - receive authoritative snapshots + events (server -> client)
// The server runs the exact same World.step() with remote commands.

import type { GameEvent, GameMode, PlayerCommand } from '../core/types';
import type { WorldSnapshot } from '../core/World';

export interface RoomInfo {
  code: string;
  mode: GameMode;
  players: { id: number; name: string }[];
  hostId: number;
}

export interface NetAdapter {
  readonly online: boolean;
  createRoom(mode: GameMode, name: string): Promise<RoomInfo>;
  joinRoom(code: string, name: string): Promise<RoomInfo>;
  leaveRoom(): void;
  sendCommand(tick: number, cmd: PlayerCommand): void;
  onSnapshot(cb: (snap: WorldSnapshot) => void): void;
  onEvents(cb: (events: GameEvent[]) => void): void;
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateRoomCode(len = 6): string {
  let s = '';
  for (let i = 0; i < len; i++) s += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return s;
}

export function isValidRoomCode(code: string): boolean {
  return /^[A-Z0-9]{4,8}$/.test(code.trim().toUpperCase());
}

/** Offline placeholder used in Phase 1. */
export class LocalAdapter implements NetAdapter {
  readonly online = false;
  private room: RoomInfo | null = null;

  async createRoom(mode: GameMode, name: string): Promise<RoomInfo> {
    this.room = { code: generateRoomCode(), mode, players: [{ id: 0, name }], hostId: 0 };
    return this.room;
  }

  async joinRoom(_code: string, _name: string): Promise<RoomInfo> {
    throw new Error('Online rooms arrive in Phase 2 (Socket.io).');
  }

  leaveRoom(): void {
    this.room = null;
  }

  sendCommand(_tick: number, _cmd: PlayerCommand): void {
    /* local: commands are applied directly */
  }

  onSnapshot(_cb: (snap: WorldSnapshot) => void): void {}
  onEvents(_cb: (events: GameEvent[]) => void): void {}
}
