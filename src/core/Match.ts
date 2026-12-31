import type { GameMap } from '../maps/MapBase';
import { BODY_W, STAND_H, type Stickman } from '../entities/Stickman';
import { pointInSolid, rectFree } from './Physics';
import { TEAM_NAMES, rand, type GameMode, type MatchDuration, type TeamId, type Vec2 } from './types';
import type { World } from './World';

export type MatchPhase = 'countdown' | 'live' | 'ended';

export interface MatchResult {
  mode: GameMode;
  draw: boolean;
  winnerTeam: TeamId; // tdm / ctf
  winnerId: number; // ffa / lms / gungame (-1 if none)
  title: string;
  mvpId: number;
  invalidMatch?: boolean;
  nextMatchAt?: number;
}

export const ROUND_TIME: MatchDuration = 120;
/** Mode intro banner window (sec) before the 3-2-1 countdown begins. */
export const MATCH_INTRO_SEC = 1.6;
/** 3-2-1 countdown duration (1.0s per tick) before movement unlocks and FIGHT! plays. */
export const MATCH_COUNTDOWN_SEC = 3.0;
const RESPAWN_TIME = 2.2;

/** Round rules: timer, scoring, respawns, smart spawns, win conditions. */
export class Match {
  mode: GameMode;
  duration: MatchDuration;
  phase: MatchPhase = 'countdown';
  countdown = MATCH_INTRO_SEC + MATCH_COUNTDOWN_SEC;
  timeLeft: number;
  teamScore: Record<1 | 2, number> = { 1: 0, 2: 0 };
  result: MatchResult | null = null;
  waitingForPlayers = false;
  endT = 0;
  round = 1;

  constructor(mode: GameMode, duration: MatchDuration = ROUND_TIME) {
    this.mode = mode;
    this.duration = duration;
    this.timeLeft = duration;
  }

  get isTeamMode(): boolean {
    return this.mode === 'tdm' || this.mode === 'ctf';
  }

  update(world: World, dt: number): void {
    if (this.phase === 'countdown') {
      this.countdown -= dt;
      if (this.countdown <= 0) this.phase = 'live';
      return;
    }
    if (this.phase === 'ended') {
      this.endT += dt;
      return;
    }

    const activeFighters = world.players.filter((p) => !p.disconnected).length;
    if (activeFighters < 2) {
      // Hold timer frozen at 2:00 (120s) in ALL modes until at least 2 active fighters are present
      this.waitingForPlayers = true;
      this.timeLeft = this.duration;
      return;
    }
    this.waitingForPlayers = false;

    this.timeLeft -= dt;

    if (this.mode !== 'lms') {
      for (const p of world.players) {
        if (p.alive || p.disconnected) continue;
        p.respawnT -= dt;
        if (p.respawnT <= 0) {
          const s = this.pickSpawn(world, p);
          p.spawn(s.x, s.y);
          world.events.push({ type: 'spawn', id: p.id });
        }
      }
    } else {
      const alive = world.players.filter((p) => p.alive && !p.disconnected);
      if (alive.length <= 1) {
        this.end(world);
        return;
      }
    }
    if (this.timeLeft <= 0) {
      this.timeLeft = 0;
      this.end(world);
    }
  }

  onKill(killer: Stickman | undefined, victim: Stickman): void {
    victim.respawnT = RESPAWN_TIME;
    // In CTF, only flag captures increment teamScore; in TDM, kills score
    if (this.mode === 'tdm' && killer && killer.team !== victim.team && killer.team !== 0) {
      this.teamScore[killer.team as 1 | 2]++;
    }
  }

  /**
   * Returns strictly own-side safe CTF spawn points for `team` (never neutral mid-map or enemy territory).
   * Anchored to the team's actual flag base half on every CTF map.
   */
  private getCtfTeamSpawns(map: GameMap, team: TeamId): Vec2[] {
    const midX = map.width / 2;
    const base = team === 1 || team === 2 ? map.flagBases?.[team] : undefined;
    const onLeft = base ? base.x < midX : team === 1;
    // Strict safe base zone: at least 250px clear of center line on own flag side
    const safeZone = map.spawns.filter((s) => (onLeft ? s.x <= midX - 250 : s.x >= midX + 250));
    if (safeZone.length > 0) return safeZone;
    // Secondary fallback: strictly own half (still never neutral mid or enemy half)
    const ownHalf = map.spawns.filter((s) => (onLeft ? s.x < midX - 40 : s.x > midX + 40));
    if (ownHalf.length > 0) return ownHalf;
    // Ultimate fallback: team's own flag base coordinate
    if (base) return [{ x: base.x, y: base.y }];
    return [map.spawns[0]];
  }

  /**
   * If a chosen CTF own-side spawn already has an alive player nearby, finds a small collision-free
   * horizontal offset strictly within the team's own half and above solid ground.
   */
  private applySafeOwnSideOffset(world: World, base: Vec2, team: TeamId, who?: Stickman): Vec2 {
    const map = world.map;
    const isCrowded = (x: number, y: number) =>
      world.players.some((o) => o.alive && o !== who && Math.hypot(o.x - x, o.y - y) < 42);
    if (!isCrowded(base.x, base.y)) return base;

    const midX = map.width / 2;
    const flag = team === 1 || team === 2 ? map.flagBases?.[team] : undefined;
    const onLeft = flag ? flag.x < midX : team === 1;
    const offsets = onLeft ? [28, -28, 52, -52] : [-28, 28, -52, 52];

    for (const dx of offsets) {
      const nx = base.x + dx;
      // Never cross out of own safe half or outside map walls
      if (nx < 50 || nx > map.width - 50) continue;
      if (onLeft ? nx > midX - 180 : nx < midX + 180) continue;
      const box = { x: nx - BODY_W / 2, y: base.y - STAND_H, w: BODY_W, h: STAND_H };
      if (!rectFree(box, map.solids)) continue;
      // Ensure solid ground or platform directly under feet so player never spawns over a pit
      if (!pointInSolid(map.solids, nx, base.y + 4, false)) continue;
      if (!isCrowded(nx, base.y)) return { x: nx, y: base.y };
    }
    return base;
  }

  spawnAll(world: World): void {
    const map = world.map;
    const used = new Set<number>();
    const usedCtf = new Map<TeamId, Set<number>>([
      [1, new Set<number>()],
      [2, new Set<number>()],
    ]);
    const order = (pts: Vec2[]) => pts.map((p, i) => ({ p, i })).sort(() => Math.random() - 0.5);

    for (const pl of world.players) {
      if (this.mode === 'ctf' && (pl.team === 1 || pl.team === 2)) {
        const ownPts = this.getCtfTeamSpawns(map, pl.team);
        const teamUsed = usedCtf.get(pl.team)!;
        const shuffled = order(ownPts);
        let chosen = shuffled.find(({ i }) => !teamUsed.has(i));
        if (!chosen) {
          // Team has more players than distinct own-side spawn points -> wrap strictly within own-side spawns
          teamUsed.clear();
          chosen = shuffled[0];
        }
        teamUsed.add(chosen.i);
        const safePt = this.applySafeOwnSideOffset(world, chosen.p, pl.team, pl);
        pl.spawn(safePt.x, safePt.y);
        pl.spawnProtect = 0;
        continue;
      }

      let candidates = order(map.spawns);
      if (this.isTeamMode) {
        const side = candidates.filter(({ p }) => (pl.team === 1 ? p.x < map.width / 2 - 100 : p.x > map.width / 2 + 100));
        if (side.length) candidates = [...side, ...candidates];
      }
      const pick = candidates.find(({ i }) => !used.has(i)) ?? candidates[0];
      used.add(pick.i);
      pl.spawn(pick.p.x, pick.p.y);
      pl.spawnProtect = 0;
    }
  }

  /** Smart spawn: far from enemies, out of their sightlines, and strictly own-side in CTF. */
  pickSpawn(world: World, who: Stickman): Vec2 {
    const map: GameMap = world.map;
    const isCtfTeam = this.mode === 'ctf' && (who.team === 1 || who.team === 2);
    const pool = isCtfTeam ? this.getCtfTeamSpawns(map, who.team) : map.spawns;

    let best = pool[0];
    let bestScore = -Infinity;
    for (const s of pool) {
      let minD = 1600;
      let seen = false;
      let crowded = false;
      let tooClose = false;
      for (const o of world.players) {
        if (!o.alive || o === who) continue;
        const d = Math.hypot(o.x - s.x, o.y - s.y);
        if (d < 90) crowded = true;
        if (!world.hostile(who, o)) continue;
        if (d < 340) tooClose = true;
        minD = Math.min(minD, d);
        const h = o.head();
        if (h && d < 1400 && world.lineOfSight(h.x, h.y, s.x, s.y - 40)) seen = true;
      }
      let score =
        minD -
        (seen ? (isCtfTeam ? 900 : 800) : 0) -
        (crowded ? (isCtfTeam ? 260 : 450) : 0) -
        (tooClose ? (isCtfTeam ? 420 : 320) : 0) +
        rand(0, 100);
      if (!isCtfTeam && this.isTeamMode) {
        const own = who.team === 1 ? s.x < map.width / 2 : s.x > map.width / 2;
        if (own) score += 320;
      }
      if (score > bestScore) {
        bestScore = score;
        best = s;
      }
    }
    return isCtfTeam ? this.applySafeOwnSideOffset(world, best, who.team, who) : best;
  }

  forceEnd(world: World): void {
    if (this.phase === 'ended') return;
    this.timeLeft = 0;
    this.end(world);
  }

  /** Instant victory in Gun Game when a player completes the final knife tier. */
  endWithWinner(_world: World, winner: Stickman): void {
    if (this.phase === 'ended') return;
    this.phase = 'ended';
    this.waitingForPlayers = false;
    this.endT = 0;
    this.result = {
      mode: this.mode,
      draw: false,
      winnerTeam: winner.team,
      winnerId: winner.id,
      title: `${winner.name.toUpperCase()} WINS GUN GAME`,
      mvpId: winner.id,
    };
  }

  private end(world: World): void {
    this.phase = 'ended';
    this.waitingForPlayers = false;
    this.endT = 0;
    const players = world.players;
    if (players.length < 2) {
      this.result = {
        mode: this.mode,
        draw: true,
        winnerTeam: 0,
        winnerId: -1,
        title: 'WAITING FOR PLAYERS',
        mvpId: -1,
        invalidMatch: true,
      };
      return;
    }
    const byPerf =
      this.mode === 'gungame'
        ? [...players].sort((a, b) => b.gunTier - a.gunTier || b.kills - a.kills || a.deaths - b.deaths || b.damageDealt - a.damageDealt)
        : [...players].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || b.damageDealt - a.damageDealt);
    const mvp = byPerf[0];
    let res: MatchResult;
    if (this.isTeamMode) {
      const r = this.teamScore[1];
      const b = this.teamScore[2];
      const draw = r === b;
      const winnerTeam: TeamId = draw ? 0 : r > b ? 1 : 2;
      res = {
        mode: this.mode,
        draw,
        winnerTeam,
        winnerId: -1,
        title: draw ? 'DRAW' : `${TEAM_NAMES[winnerTeam]} TEAM WINS`,
        mvpId: mvp?.id ?? -1,
      };
    } else if (this.mode === 'gungame') {
      const top = byPerf[0];
      const second = byPerf[1];
      const draw = !!second && top.gunTier === second.gunTier && top.kills === second.kills && top.deaths === second.deaths;
      res = {
        mode: this.mode,
        draw,
        winnerTeam: 0,
        winnerId: draw ? -1 : top.id,
        title: draw ? 'DRAW' : `${top.name.toUpperCase()} WINS GUN GAME`,
        mvpId: mvp?.id ?? -1,
      };
    } else if (this.mode === 'ffa' || this.mode === 'mirror') {
      const top = byPerf[0];
      const second = byPerf[1];
      const draw = !!second && top.kills === second.kills && top.deaths === second.deaths;
      res = {
        mode: this.mode,
        draw,
        winnerTeam: 0,
        winnerId: draw ? -1 : top.id,
        title: draw ? 'DRAW' : `${top.name.toUpperCase()} WINS`,
        mvpId: mvp?.id ?? -1,
      };
    } else {
      const alive = players.filter((p) => p.alive).sort((a, b) => b.kills - a.kills || b.hp - a.hp);
      const w = alive[0];
      res = {
        mode: this.mode,
        draw: !w,
        winnerTeam: 0,
        winnerId: w ? w.id : -1,
        title: w ? `${w.name.toUpperCase()} SURVIVES` : 'NO SURVIVORS',
        mvpId: w ? w.id : mvp?.id ?? -1,
      };
    }
    this.result = res;
  }
}
