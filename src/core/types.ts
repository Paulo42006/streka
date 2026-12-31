// Shared, serializable types. Everything that crosses the network
// boundary lives here: commands go client -> server, events/snapshots go back.

export interface Vec2 {
  x: number;
  y: number;
}

/** 0 = no team (FFA), 1 = Red, 2 = Blue */
export type TeamId = 0 | 1 | 2;
export type GameMode = 'tdm' | 'ffa' | 'lms' | 'ctf' | 'gungame' | 'mirror';
export type BotDifficulty = 'easy' | 'normal' | 'hard';
export type MatchDuration = 60 | 90 | 120;
export type MapId =
  | 'industrial'
  | 'desert'
  | 'meadow'
  | 'sandbox'
  | 'villa'
  | 'town'
  | 'docks'
  | 'rooftops'
  | 'random';
export type PlayableMapId = Exclude<MapId, 'random'>;
export type WeaponId =
  | 'ar'
  | 'pistol'
  | 'smg'
  | 'lpistol'
  | 'sniper'
  | 'mpistol'
  | 'shotgun'
  | 'revolver'
  | 'deagle'
  | 'dmr'
  | 'lmg'
  | 'knife'
  | 'gl'
  | 'flamer'
  | 'rpg';
export type KitId = 'assault' | 'flanker' | 'sniper' | 'breacher' | 'vanguard' | 'recon' | 'marksman' | 'heavy';
export type GrenadeKind = 'frag' | 'smoke';

/**
 * One tick of intent for one stickman. Local input, bots and
 * remote clients all produce these; the World only ever consumes commands.
 */
export interface PlayerCommand {
  seq?: number; // monotonically increasing client input sequence number
  rttMs?: number; // client-measured Socket.io RTT (ms) fallback for host lag compensation
  viewTime?: number; // exact host sim time (sec) at which the non-host client rendered targets when firing
  clientNonce?: number; // optional per-action client correlation ID for optimistic throws/deploys
  moveX: number; // -1..1
  up: boolean; // held (climb / ladder)
  down: boolean; // held (crouch / descend)
  dropDown: boolean; // edge (double-tap S platform drop-through)
  jump: boolean; // edge
  jumpHeld: boolean; // held (variable jump height)
  spaceHeld: boolean; // held (Space specifically, for Jetpack thrust after double jump)
  upPressed: boolean; // edge
  roll: boolean; // edge
  fire: boolean; // held
  firePressed: boolean; // edge
  ads?: boolean; // held (Right-Click on KBM, L2/LT on Gamepad for Soft ADS)
  cancelGadget: boolean; // edge (Right-Click cancels held grenade and returns to primary)
  throwKnife: boolean; // edge (Right-Click or G, when knife equipped)
  throwGrenade: boolean; // edge (C quick-throw)
  dropWeapon: boolean; // edge (X)
  deployTurret: boolean; // edge (E or Gamepad D-Pad Down when carrying a Sentry Turret)
  callNuke: boolean; // edge (N or HUD nuke button when 5-kill streak nuke is ready)
  aimX: number; // world coords
  aimY: number;
  switchSlot: number; // -1 = none, 0 primary, 1 secondary, 2 knife, 3 frag grenade (4), 4 smoke grenade (5)
  reload: boolean; // edge
}

export function emptyCommand(): PlayerCommand {
  return {
    moveX: 0,
    up: false,
    down: false,
    dropDown: false,
    jump: false,
    jumpHeld: false,
    spaceHeld: false,
    upPressed: false,
    roll: false,
    fire: false,
    firePressed: false,
    ads: false,
    cancelGadget: false,
    throwKnife: false,
    throwGrenade: false,
    dropWeapon: false,
    deployTurret: false,
    callNuke: false,
    aimX: 0,
    aimY: 0,
    switchSlot: -1,
    reload: false,
  };
}

export type KillCause = WeaponId | 'lava' | 'grenade' | 'nuke' | 'turret';

/** Simulation events. Consumed by FX/audio/HUD locally, broadcast in Phase 2. */
export type GameEvent =
  | { type: 'shot'; shooterId: number; weaponId: WeaponId; x: number; y: number; angle: number }
  | {
      type: 'hit';
      victimId: number;
      attackerId: number;
      weaponId: WeaponId;
      headshot: boolean;
      damage: number;
      shieldHit?: boolean;
      x: number;
      y: number;
      dirX: number;
      dirY: number;
      fromX: number;
      fromY: number;
    }
  | {
      type: 'kill';
      victimId: number;
      killerId: number; // -1 = environment
      cause: KillCause;
      headshot: boolean;
      dirX: number;
      dirY: number;
      force: number;
    }
  | { type: 'impact'; x: number; y: number; nx: number; ny: number; fromX: number; fromY: number; weaponId: WeaponId; shooterId?: number }
  | { type: 'reload'; id: number }
  | { type: 'dryfire'; id: number }
  | { type: 'jump'; id: number; double: boolean }
  | { type: 'wallpush'; id: number; wallDir: number; jump: boolean }
  | { type: 'roll'; id: number }
  | { type: 'rollend'; id: number }
  | { type: 'land'; id: number; speed: number }
  | { type: 'slash'; id: number }
  | { type: 'spawn'; id: number }
  | { type: 'switch'; id: number }
  | { type: 'lava'; id: number; x: number; y: number }
  | { type: 'cratebreak'; x: number; y: number; blue?: boolean; byPlayerId?: number; crateId?: number }
  | { type: 'balloonpop'; x: number; y: number; byPlayerId?: number; airdropId?: number }
  | { type: 'pickup'; id: number; label: string; color: string; x: number; y: number; pickupId?: number }
  | { type: 'jetpack'; id: number; x: number; y: number }
  | { type: 'knifethrow'; id: number }
  | { type: 'explosion'; x: number; y: number; r: number }
  | { type: 'smokepop'; x: number; y: number; r: number }
  | { type: 'nukeready'; id: number }
  | { type: 'nukecalled'; callerId: number; callerName: string }
  | { type: 'turretdeploy'; ownerId: number; x: number; y: number }
  | { type: 'turretshot'; ownerId: number; x: number; y: number; angle: number; toX: number; toY: number }
  | { type: 'turretdestroy'; x: number; y: number }
  | { type: 'gungame'; id: number; tier: number; total: number; delta: 1; weaponId: WeaponId }
  | {
      type: 'flag';
      action: 'pickup' | 'capture' | 'drop' | 'return';
      team: 1 | 2;
      playerId: number;
      playerName: string;
      x: number;
      y: number;
    };

export const TEAM_COLORS: Record<TeamId, string> = {
  0: '#e8eaee',
  1: '#ff4d4f',
  2: '#3d8bff',
};

export const TEAM_NAMES: Record<TeamId, string> = { 0: 'FFA', 1: 'RED', 2: 'BLUE' };

export const MODE_INFO: Record<GameMode, { name: string; short: string; desc: string }> = {
  tdm: { name: 'Team Deathmatch', short: 'TDM', desc: 'Red vs Blue. Most team kills wins.' },
  ctf: { name: 'Capture the Flag', short: 'CTF', desc: 'Steal the enemy flag & return it to base.' },
  ffa: { name: 'Deathmatch', short: 'DM', desc: 'Free-for-all. Top fragger takes the round.' },
  mirror: { name: 'FFA Mirror', short: 'MIRROR', desc: 'Same weapon for everyone • Health/Shield only • Vote next weapon' },
  lms: { name: 'Last Man Standing', short: 'LMS', desc: 'One life. Be the last one breathing.' },
  gungame: { name: 'Gun Game', short: 'GUNGAME', desc: '12-tier weapon ladder. 1 kill = upgrade. Knife finishes!' },
};

export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const rand = (a: number, b: number) => a + Math.random() * (b - a);
export const randInt = (a: number, b: number) => Math.floor(rand(a, b + 1));
export const pick = <T>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)];
