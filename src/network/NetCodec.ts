import type { MatchResult } from '../core/Match';
import { emptyCommand, type GrenadeKind, type PlayerCommand, type WeaponId } from '../core/types';
import type { PickupKind } from '../entities/WorldObjects';
import type { NetPlayerSnap, NetWorldSnapshot } from './NetworkClient';

const WEAPON_LIST: readonly WeaponId[] = [
  'ar',
  'pistol',
  'smg',
  'lpistol',
  'sniper',
  'mpistol',
  'shotgun',
  'revolver',
  'knife',
  'dmr',
  'lmg',
  'deagle',
  'gl',
  'flamer',
  'rpg',
];

export const MODE_LIST = ['tdm', 'ffa', 'lms', 'ctf', 'gungame', 'mirror'] as const;

const PICKUP_LIST: readonly PickupKind[] = ['jetpack', 'medkit', 'shield', 'ammo', 'grenade', 'rare_weapon', 'turret'];
const KNIFE_STATES = ['flying', 'stuck_world', 'stuck_player', 'dropped'] as const;
const PHASES = ['countdown', 'live', 'ended'] as const;

const wToIdx = (w: WeaponId): number => {
  const i = WEAPON_LIST.indexOf(w);
  return i >= 0 ? i : 0;
};
const idxToW = (i: number): WeaponId => WEAPON_LIST[i] ?? 'ar';

// ---------------------------------------------------------------------------
// PlayerCommand compact wire format (~83% smaller JSON over WebSocket)
// ---------------------------------------------------------------------------
// Bitmask `b`:
//   0: up, 1: down, 2: dropDown, 3: jump, 4: jumpHeld, 5: spaceHeld,
//   6: upPressed, 7: roll, 8: fire, 9: firePressed, 10: cancelGadget,
//   11: throwKnife, 12: throwGrenade, 13: dropWeapon, 14: callNuke, 15: reload,
//   16: deployTurret, 17: ads
const CMD_EDGE_MASK =
  (1 << 2) | (1 << 3) | (1 << 6) | (1 << 7) | (1 << 9) | (1 << 10) | (1 << 11) | (1 << 12) | (1 << 13) | (1 << 14) | (1 << 15) | (1 << 16);

export interface WireCommand {
  s?: number; // seq
  r?: number; // rttMs
  vt?: number; // client viewTime (sec) for host lag compensation
  cn?: number; // clientNonce for optimistic throw/deploy correlation
  mx?: number; // moveX (-1..1)
  ax: number; // aimX
  ay: number; // aimY
  sw?: number; // switchSlot (omitted when -1)
  b?: number; // packed boolean bitmask
  e?: 1; // 1 when packet carries an edge-triggered action (forces reliable relay)
}

export function packCommand(c: PlayerCommand): WireCommand {
  let b = 0;
  if (c.up) b |= 1 << 0;
  if (c.down) b |= 1 << 1;
  if (c.dropDown) b |= 1 << 2;
  if (c.jump) b |= 1 << 3;
  if (c.jumpHeld) b |= 1 << 4;
  if (c.spaceHeld) b |= 1 << 5;
  if (c.upPressed) b |= 1 << 6;
  if (c.roll) b |= 1 << 7;
  if (c.fire) b |= 1 << 8;
  if (c.firePressed) b |= 1 << 9;
  if (c.cancelGadget) b |= 1 << 10;
  if (c.throwKnife) b |= 1 << 11;
  if (c.throwGrenade) b |= 1 << 12;
  if (c.dropWeapon) b |= 1 << 13;
  if (c.callNuke) b |= 1 << 14;
  if (c.reload) b |= 1 << 15;
  if (c.deployTurret) b |= 1 << 16;
  if (c.ads) b |= 1 << 17;

  const w: WireCommand = {
    ax: Math.round(c.aimX * 10) / 10,
    ay: Math.round(c.aimY * 10) / 10,
  };
  if (c.seq) w.s = c.seq;
  if (c.rttMs) w.r = Math.round(c.rttMs);
  if (c.viewTime && c.viewTime > 0) w.vt = Math.round(c.viewTime * 1000) / 1000;
  if (c.clientNonce && c.clientNonce > 0) w.cn = c.clientNonce;
  if (c.moveX !== 0) w.mx = c.moveX;
  if (c.switchSlot >= 0) w.sw = c.switchSlot;
  if (b !== 0) w.b = b;
  if ((b & CMD_EDGE_MASK) !== 0 || c.switchSlot >= 0) w.e = 1;
  return w;
}

export function unpackCommand(raw: WireCommand | PlayerCommand): PlayerCommand {
  // Backwards-compatible fallback if an uncompressed PlayerCommand arrives
  if (raw && typeof (raw as PlayerCommand).aimX === 'number') {
    return raw as PlayerCommand;
  }
  const w = raw as WireCommand;
  const c = emptyCommand();
  const b = w.b ?? 0;
  if (w.s !== undefined) c.seq = w.s;
  if (w.r !== undefined) c.rttMs = w.r;
  if (w.vt !== undefined) c.viewTime = w.vt;
  if (w.cn !== undefined) c.clientNonce = w.cn;
  c.moveX = w.mx ?? 0;
  c.aimX = w.ax ?? 0;
  c.aimY = w.ay ?? 0;
  c.switchSlot = w.sw !== undefined ? w.sw : -1;
  c.up = Boolean(b & (1 << 0));
  c.down = Boolean(b & (1 << 1));
  c.dropDown = Boolean(b & (1 << 2));
  c.jump = Boolean(b & (1 << 3));
  c.jumpHeld = Boolean(b & (1 << 4));
  c.spaceHeld = Boolean(b & (1 << 5));
  c.upPressed = Boolean(b & (1 << 6));
  c.roll = Boolean(b & (1 << 7));
  c.fire = Boolean(b & (1 << 8));
  c.firePressed = Boolean(b & (1 << 9));
  c.cancelGadget = Boolean(b & (1 << 10));
  c.throwKnife = Boolean(b & (1 << 11));
  c.throwGrenade = Boolean(b & (1 << 12));
  c.dropWeapon = Boolean(b & (1 << 13));
  c.callNuke = Boolean(b & (1 << 14));
  c.reload = Boolean(b & (1 << 15));
  c.deployTurret = Boolean(b & (1 << 16));
  c.ads = Boolean(b & (1 << 17));
  return c;
}

export function isEdgeCommand(w: WireCommand): boolean {
  return w.e === 1;
}

// ---------------------------------------------------------------------------
// NetWorldSnapshot compact wire format (~70–75% smaller JSON over WebSocket)
// ---------------------------------------------------------------------------
// Player boolean bitmask `f`:
//   0: alive, 1: reloading, 2: onLadder, 3: wallDetachJump, 4: crouching,
//   5: grounded, 6: jumpCut, 7: hasJetpack, 8: jetpacking, 9: jetpackOverheated,
//   10: hasPrimary, 11: hasKnife, 12: hasNuke
interface WirePlayer {
  i: number; // id
  q?: number; // ackSeq
  x: number;
  y: number;
  vx?: number;
  vy?: number;
  a: number; // aim
  fc: number; // facing
  hp: number;
  sh?: number; // shield
  f: number; // 13-bit boolean flags
  sl: number; // slot
  am: number; // ammo
  rs: number; // reserve
  pw: number; // primaryWeaponId index
  k?: number; // kills
  d?: number; // deaths
  hs?: number; // headshots
  nk?: number; // nukesCalled
  gr?: number; // grenades
  sg?: number; // smokeGrenades
  ks?: number; // killStreak
  gt?: number; // gunTier (Gun Game)
  cf?: 0 | 1 | 2; // carryingFlag
  // Non-zero transient physics/anim timers (omitted when 0 to save bytes!)
  rt?: number; // reloadT
  rlt?: number; // rollT
  rld?: number; // rollDir
  rlc?: number; // rollCd
  ow?: number; // onWall
  wdt?: number; // wallDetachT
  wdd?: number; // wallDetachDir
  ju?: number; // jumpsUsed
  cy?: number; // coyote
  wc?: number; // wallCoyote
  lw?: number; // lastWallDir
  wl?: number; // wallJumpLock
  wld?: number; // wallJumpLockDir
  dt?: number; // dropT
  jh?: number; // jetpackHeat
  rsp?: number; // respawnT
  sp?: number; // spawnProtect
  fl?: number; // flash
  st?: number; // slashT
  rc?: number; // recoil
  sw?: number; // switchT
}

export interface WireWorldSnapshot {
  v: 2;
  t: number;
  ph: number; // phase index 0..2
  cd?: number; // countdown
  tl: number; // timeLeft
  rn: number; // round
  ts: [number, number]; // teamScore
  nm?: number; // nextMatchAt UTC timestamp (ms) for wall-clock rematch countdown
  mw?: number; // mirrorWeapon index when mode === 'mirror' (optional, backwards-safe)
  res?: MatchResult | null;
  pl: WirePlayer[];
  pr?: [number, number, number, number, number, number][]; // [x,y,vx,vy,wIdx,owner]
  cr?: [number, number, number, number, number, number][]; // [id,x,y,hp,alive01,flash]
  pk?: [number, number, number, number, number, number, number, number, number?][]; // [id,x,y,kindIdx,wIdxOr-1,life,bob,flags,ammo?]
  kn?: [number, number, number, number, number, number?, number?][]; // [id,x,y,rot,stateIdx,ownerId?,nonce?]
  gr?: [number, number, number, number, number, number, number?, number?][]; // [id,kind01,x,y,rot,fuse,ownerId?,nonce?]
  sm?: [number, number, number, number, number, number][]; // [id,x,y,r,life,maxLife]
  nb?: [number, number, number, number][]; // [id,x,y,rot]
  fl?: [number, number, number, number, number, number, number, number][]; // [team,hx,hy,x,y,carrierId,atBase01,dropT]
  ad?: [number, number, number, number, number, number, number][]; // [id,x,y,hp,flags(balloon|grounded),flash,swayPhase]
  tr?: [number, number, number, number, number, number, number, number, number, number, number][]; // [id,ownerId,team,x,y,aim,hp,life,flags,lx,ly]
}

export function packWorldSnapshot(s: NetWorldSnapshot): WireWorldSnapshot {
  const pl: WirePlayer[] = new Array(s.players.length);
  for (let idx = 0; idx < s.players.length; idx++) {
    const p = s.players[idx];
    let f = 0;
    if (p.alive) f |= 1 << 0;
    if (p.reloading) f |= 1 << 1;
    if (p.onLadder) f |= 1 << 2;
    if (p.wallDetachJump) f |= 1 << 3;
    if (p.crouching) f |= 1 << 4;
    if (p.grounded) f |= 1 << 5;
    if (p.jumpCut) f |= 1 << 6;
    if (p.hasJetpack) f |= 1 << 7;
    if (p.jetpacking) f |= 1 << 8;
    if (p.jetpackOverheated) f |= 1 << 9;
    if (p.hasPrimary) f |= 1 << 10;
    if (p.hasKnife) f |= 1 << 11;
    if (p.hasNuke) f |= 1 << 12;
    if (p.hasTurret) f |= 1 << 13;

    const wp: WirePlayer = {
      i: p.id,
      x: p.x,
      y: p.y,
      a: Math.round(p.aim * 100) / 100,
      fc: p.facing,
      hp: p.hp,
      f,
      sl: p.slot,
      am: p.ammo,
      rs: p.reserve,
      pw: wToIdx(p.primaryWeaponId),
    };
    if (p.ackSeq) wp.q = p.ackSeq;
    if (p.kills) wp.k = p.kills;
    if (p.deaths) wp.d = p.deaths;
    if (p.headshots) wp.hs = p.headshots;
    if (p.nukesCalled) wp.nk = p.nukesCalled;
    if (p.gunTier) wp.gt = p.gunTier;
    if (p.respawnT > 0) wp.rsp = p.respawnT;

    // Omit transient physics/combat timers for dead players to trim snapshot bytes during respawns
    if (p.alive) {
      if (p.vx) wp.vx = p.vx;
      if (p.vy) wp.vy = p.vy;
      if (p.shield) wp.sh = p.shield;
      if (p.grenades) wp.gr = p.grenades;
      if (p.smokeGrenades) wp.sg = p.smokeGrenades;
      if (p.killStreak) wp.ks = p.killStreak;
      if (p.carryingFlag) wp.cf = p.carryingFlag;
      if (p.reloadT > 0) wp.rt = p.reloadT;
      if (p.rollT > 0) {
        wp.rlt = p.rollT;
        wp.rld = p.rollDir;
      }
      if (p.rollCd > 0) wp.rlc = p.rollCd;
      if (p.onWall) wp.ow = p.onWall;
      if (p.wallDetachT > 0) {
        wp.wdt = p.wallDetachT;
        wp.wdd = p.wallDetachDir;
      }
      if (p.jumpsUsed) wp.ju = p.jumpsUsed;
      if (p.coyote > 0) wp.cy = p.coyote;
      if (p.wallCoyote > 0) {
        wp.wc = p.wallCoyote;
        wp.lw = p.lastWallDir;
      }
      if (p.wallJumpLock > 0) {
        wp.wl = p.wallJumpLock;
        wp.wld = p.wallJumpLockDir;
      }
      if (p.dropT > 0) wp.dt = p.dropT;
      if (p.jetpackHeat > 0) wp.jh = p.jetpackHeat;
      if (p.spawnProtect > 0) wp.sp = p.spawnProtect;
      if (p.flash > 0) wp.fl = p.flash;
      if (p.slashT >= 0) wp.st = p.slashT;
      if (p.recoil > 0) wp.rc = p.recoil;
      if (p.switchT > 0) wp.sw = p.switchT;
    }
    pl[idx] = wp;
  }

  const out: WireWorldSnapshot = {
    v: 2,
    t: Math.round(s.t * 1000) / 1000,
    ph: PHASES.indexOf(s.phase),
    tl: Math.round(s.timeLeft * 10) / 10,
    rn: s.round,
    ts: s.teamScore,
    pl,
  };
  if (s.countdown > 0) out.cd = Math.round(s.countdown * 100) / 100;
  if (s.nextMatchAt && s.nextMatchAt > 0) out.nm = s.nextMatchAt;
  if (s.mirrorWeapon) out.mw = wToIdx(s.mirrorWeapon);
  if (s.result) out.res = s.result;
  if (s.projectiles.length > 0) {
    const pr = new Array<[number, number, number, number, number, number]>(s.projectiles.length);
    for (let i = 0; i < s.projectiles.length; i++) {
      const p = s.projectiles[i];
      pr[i] = [p.x, p.y, p.vx, p.vy, wToIdx(p.w), p.o];
    }
    out.pr = pr;
  }
  if (s.crates.length > 0) {
    const cr = new Array<[number, number, number, number, number, number]>(s.crates.length);
    for (let i = 0; i < s.crates.length; i++) {
      const c = s.crates[i];
      cr[i] = [c.id, Math.round(c.x), Math.round(c.y), Math.round(c.hp), c.alive ? 1 : 0, Math.round(c.flash * 100) / 100];
    }
    out.cr = cr;
  }
  if (s.pickups.length > 0) {
    out.pk = s.pickups.map((pk) => {
      const tuple: [number, number, number, number, number, number, number, number, number?] = [
        pk.id,
        pk.x,
        pk.y,
        Math.max(0, PICKUP_LIST.indexOf(pk.kind)),
        pk.weaponId ? wToIdx(pk.weaponId) : -1,
        pk.life,
        Math.round(pk.bob * 100) / 100,
        (pk.grounded ? 1 : 0) | (pk.damaged ? 2 : 0) | (pk.parachute ? 4 : 0),
      ];
      if (typeof pk.weaponAmmo === 'number') tuple.push(Math.round(pk.weaponAmmo));
      return tuple;
    });
  }
  if (s.knives.length > 0) {
    out.kn = s.knives.map((k) => {
      const tuple: [number, number, number, number, number, number?, number?] = [
        k.id,
        k.x,
        k.y,
        k.rot,
        Math.max(0, KNIFE_STATES.indexOf(k.state)),
      ];
      if (typeof k.ownerId === 'number' && k.ownerId >= 0) {
        tuple.push(k.ownerId);
        if (typeof k.nonce === 'number' && k.nonce > 0) tuple.push(k.nonce);
      }
      return tuple;
    });
  }
  if (s.grenades.length > 0) {
    out.gr = s.grenades.map((g) => {
      const tuple: [number, number, number, number, number, number, number?, number?] = [
        g.id,
        g.kind === 'smoke' ? 1 : 0,
        g.x,
        g.y,
        g.rot,
        g.fuse,
      ];
      if (typeof g.ownerId === 'number' && g.ownerId >= 0) {
        tuple.push(g.ownerId);
        if (typeof g.nonce === 'number' && g.nonce > 0) tuple.push(g.nonce);
      }
      return tuple;
    });
  }
  if (s.smokes.length > 0) {
    out.sm = s.smokes.map((sc) => [sc.id, sc.x, sc.y, sc.r, sc.life, sc.maxLife]);
  }
  if (s.nukeBombs.length > 0) {
    out.nb = s.nukeBombs.map((b) => [b.id, b.x, b.y, b.rot]);
  }
  if (s.flags.length > 0) {
    out.fl = s.flags.map((f) => [f.team, Math.round(f.homeX), Math.round(f.homeY), f.x, f.y, f.carrierId, f.atBase ? 1 : 0, f.dropT]);
  }
  if (s.airdrops && s.airdrops.length > 0) {
    out.ad = s.airdrops.map((a) => [
      a.id,
      a.x,
      a.y,
      a.hp,
      (a.balloonAlive ? 1 : 0) | (a.grounded ? 2 : 0),
      Math.round(a.flash * 100) / 100,
      Math.round(a.swayPhase * 100) / 100,
    ]);
  }
  if (s.turrets && s.turrets.length > 0) {
    out.tr = s.turrets.map((t) => [
      t.id,
      t.ownerId,
      t.team,
      t.x,
      t.y,
      t.aim,
      t.hp,
      t.life,
      (t.locked ? 1 : 0) | (t.muzzleT > 0 ? 2 : 0) | (t.flash > 0 ? 4 : 0),
      t.laserEndX,
      t.laserEndY,
    ]);
  }
  return out;
}

export function unpackWorldSnapshot(raw: WireWorldSnapshot | NetWorldSnapshot): NetWorldSnapshot {
  if (!raw || (raw as WireWorldSnapshot).v !== 2) {
    return raw as NetWorldSnapshot;
  }
  const w = raw as WireWorldSnapshot;
  const players: NetPlayerSnap[] = w.pl.map((p) => {
    const f = p.f;
    return {
      id: p.i,
      ackSeq: p.q ?? 0,
      x: p.x,
      y: p.y,
      vx: p.vx ?? 0,
      vy: p.vy ?? 0,
      aim: p.a,
      facing: p.fc,
      hp: p.hp,
      shield: p.sh ?? 0,
      alive: Boolean(f & (1 << 0)),
      slot: p.sl,
      ammo: p.am,
      reserve: p.rs,
      reloading: Boolean(f & (1 << 1)),
      reloadT: p.rt ?? 0,
      rollT: p.rlt ?? 0,
      rollDir: p.rld ?? 1,
      rollCd: p.rlc ?? 0,
      onWall: p.ow ?? 0,
      onLadder: Boolean(f & (1 << 2)),
      wallDetachT: p.wdt ?? 0,
      wallDetachDir: p.wdd ?? 0,
      wallDetachJump: Boolean(f & (1 << 3)),
      crouching: Boolean(f & (1 << 4)),
      grounded: Boolean(f & (1 << 5)),
      jumpsUsed: p.ju ?? 0,
      jumpCut: Boolean(f & (1 << 6)),
      coyote: p.cy ?? 0,
      wallCoyote: p.wc ?? 0,
      lastWallDir: p.lw ?? 0,
      wallJumpLock: p.wl ?? 0,
      wallJumpLockDir: p.wld ?? 0,
      dropT: p.dt ?? 0,
      hasJetpack: Boolean(f & (1 << 7)),
      jetpacking: Boolean(f & (1 << 8)),
      jetpackHeat: p.jh ?? 0,
      jetpackOverheated: Boolean(f & (1 << 9)),
      hasPrimary: Boolean(f & (1 << 10)),
      hasKnife: Boolean(f & (1 << 11)),
      hasTurret: Boolean(f & (1 << 13)),
      grenades: p.gr ?? 0,
      smokeGrenades: p.sg ?? 0,
      killStreak: p.ks ?? 0,
      gunTier: p.gt ?? 0,
      hasNuke: Boolean(f & (1 << 12)),
      carryingFlag: p.cf ?? 0,
      primaryWeaponId: idxToW(p.pw),
      kills: p.k ?? 0,
      deaths: p.d ?? 0,
      headshots: p.hs ?? 0,
      nukesCalled: p.nk ?? 0,
      respawnT: p.rsp ?? 0,
      spawnProtect: p.sp ?? 0,
      flash: p.fl ?? 0,
      slashT: p.st ?? -1,
      recoil: p.rc ?? 0,
      switchT: p.sw ?? 0,
    };
  });

  return {
    t: w.t,
    phase: PHASES[w.ph] ?? 'live',
    countdown: w.cd ?? 0,
    timeLeft: w.tl,
    round: w.rn,
    teamScore: w.ts,
    nextMatchAt: w.nm ?? 0,
    mirrorWeapon: typeof w.mw === 'number' ? idxToW(w.mw) : undefined,
    result: w.res ?? null,
    players,
    projectiles: (w.pr ?? []).map(([x, y, vx, vy, wi, o]) => ({ x, y, vx, vy, w: idxToW(wi), o })),
    crates: (w.cr ?? []).map(([id, x, y, hp, alive, flash]) => ({ id, x, y, hp, alive: alive === 1, flash })),
    pickups: (w.pk ?? []).map(([id, x, y, ki, wi, life, bob, fl, ammo]) => ({
      id,
      x,
      y,
      kind: PICKUP_LIST[ki] ?? 'medkit',
      weaponId: wi >= 0 ? idxToW(wi) : undefined,
      weaponAmmo: typeof ammo === 'number' ? ammo : undefined,
      life,
      bob,
      grounded: Boolean(fl & 1),
      damaged: Boolean(fl & 2),
      parachute: Boolean(fl & 4),
    })),
    knives: (w.kn ?? []).map(([id, x, y, rot, si, ownerId, nonce]) => ({
      id,
      x,
      y,
      rot,
      state: KNIFE_STATES[si] ?? 'flying',
      ownerId: typeof ownerId === 'number' ? ownerId : undefined,
      nonce: typeof nonce === 'number' ? nonce : undefined,
    })),
    grenades: (w.gr ?? []).map(([id, k, x, y, rot, fuse, ownerId, nonce]) => ({
      id,
      kind: (k === 1 ? 'smoke' : 'frag') as GrenadeKind,
      x,
      y,
      rot,
      fuse,
      ownerId: typeof ownerId === 'number' ? ownerId : undefined,
      nonce: typeof nonce === 'number' ? nonce : undefined,
    })),
    smokes: (w.sm ?? []).map(([id, x, y, r, life, maxLife]) => ({ id, x, y, r, life, maxLife })),
    nukeBombs: (w.nb ?? []).map(([id, x, y, rot]) => ({ id, x, y, rot })),
    flags: (w.fl ?? []).map(([team, homeX, homeY, x, y, carrierId, atBase, dropT]) => ({
      team: (team === 2 ? 2 : 1) as 1 | 2,
      homeX,
      homeY,
      x,
      y,
      carrierId,
      atBase: atBase === 1,
      dropT,
    })),
    airdrops: (w.ad ?? []).map(([id, x, y, hp, fl, flash, swayPhase]) => ({
      id,
      x,
      y,
      hp,
      balloonAlive: Boolean(fl & 1),
      grounded: Boolean(fl & 2),
      flash,
      swayPhase,
    })),
    turrets: (w.tr ?? []).map(([id, ownerId, team, x, y, aim, hp, life, fl, laserEndX, laserEndY]) => ({
      id,
      ownerId,
      team: (team === 1 ? 1 : team === 2 ? 2 : 0) as 0 | 1 | 2,
      x,
      y,
      aim,
      hp,
      life,
      locked: Boolean(fl & 1),
      muzzleT: fl & 2 ? 0.06 : 0,
      flash: fl & 4 ? 0.08 : 0,
      laserEndX,
      laserEndY,
    })),
  };
}
