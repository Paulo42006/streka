import { probeWall, segCircle, segRect } from '../core/Physics';
import { clamp, emptyCommand, rand, type BotDifficulty, type PlayerCommand, type Vec2 } from '../core/types';
import type { World } from '../core/World';
import type { Stickman } from '../entities/Stickman';
import { isPowerWeapon } from '../entities/Weapon';
import { GRENADE_THROW_SPEED, getAirdropBalloonPos } from '../entities/WorldObjects';
import { CROUCH_COVER_HEIGHT, type CoverSpot, type GameMap, type NavEdge } from '../maps/MapBase';

export type BotPersonality =
  | 'aggressive'
  | 'camper'
  | 'strategic'
  | 'crazy'
  | 'scavenger'
  | 'demolition'
  | 'shadow';

export const BOT_PERSONALITIES: BotPersonality[] = [
  'aggressive',
  'camper',
  'strategic',
  'crazy',
  'scavenger',
  'demolition',
  'shadow',
];

export function createShuffledPersonalities(): BotPersonality[] {
  const arr = [...BOT_PERSONALITIES];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

export interface DifficultyTuning {
  reactionMin: number;
  reactionMax: number;
  /** Extra reaction delay when re-acquiring a target that broke LOS or rolled/dashed. */
  reacquireMult: number;
  /** Reaction multiplier when shot from flank/behind (HARD snaps immediately; EASY stays sluggish). */
  hurtSnapMult: number;
  trackRateMin: number;
  trackRateMax: number;
  /** Tracking penalty factor when target is airborne or dodge-rolling (lower = more lag). */
  airTrackMult: number;
  /** Velocity lead prediction factor (0 = none on EASY, 0.95 = full lead on HARD). */
  leadFactor: number;
  /** Max projectile lead horizon in seconds (extended on HARD for RPG/GL/thrown knife). */
  maxLeadSec: number;
  jitterMin: number;
  jitterMax: number;
  /** Extra jitter multiplier when target is moving fast, airborne, or rolling. */
  movingTargetJitterMult: number;
  headshotMin: number;
  headshotMax: number;
  /** Extra headshot bias on precision weapons (sniper/dmr/deagle/revolver) — 0 on EASY! */
  precisionHeadBonus: number;
  burstMin: number;
  burstMax: number;
  burstPauseMin: number;
  burstPauseMax: number;
  /** Distance below which auto weapons spray continuously instead of bursting (0 on EASY so they ALWAYS pause!). */
  closeSprayDist: number;
  semiExtraMin: number;
  semiExtraMax: number;
  /** Hesitation before reloading an empty mag in combat (sec). */
  reloadDelayMin: number;
  reloadDelayMax: number;
  /** Chance to swap cleanly to secondary mid-duel when primary runs dry. */
  secondarySwapChance: number;
  /** Chance to swap to knife for a close melee finisher. */
  meleeFinishChance: number;
  /** Whether bot uses Soft ADS (Right-Click equivalent) at mid/long range for crisp spread. */
  useAds: boolean;
  /** Movement & evasion scaling applied ON TOP of each personality. */
  strafeFreqMult: number;
  kitSpacingStrength: number; // 0 = ignores kit kiting/closing, 1 = strict spacing discipline
  jumpShotMult: number;
  coverUseChance: number;
  rollChance: number;
  gunfireRollChance: number;
  mistakeRate: number;
  /** Tactical utility & objective scaling applied ON TOP of each personality. */
  utilityRateMult: number;
  utilityCdMult: number;
  nadeAngleErr: number;
  lootPriorityMult: number;
  airdropHuntChance: number;
  turretHoldSec: number;
  ctfObjectiveFocus: number;
  /** HARD-only: aggressively punishes reloading enemies & plays smart in LMS/GunGame endgame. */
  punishReloading: boolean;
  endgameCaution: boolean;
}

export const BOT_DIFFICULTY_TUNING: Record<BotDifficulty, DifficultyTuning> = {
  easy: {
    reactionMin: 0.56,
    reactionMax: 0.85,
    reacquireMult: 0.65,
    hurtSnapMult: 0.92,
    trackRateMin: 2.5,
    trackRateMax: 3.6,
    airTrackMult: 0.45,
    leadFactor: 0.0,
    maxLeadSec: 0.0,
    jitterMin: 56,
    jitterMax: 84,
    movingTargetJitterMult: 1.48,
    headshotMin: 0.0,
    headshotMax: 0.025,
    precisionHeadBonus: 0.0,
    burstMin: 0.14,
    burstMax: 0.24,
    burstPauseMin: 0.55,
    burstPauseMax: 0.88,
    closeSprayDist: 0,
    semiExtraMin: 0.36,
    semiExtraMax: 0.62,
    reloadDelayMin: 0.55,
    reloadDelayMax: 0.92,
    secondarySwapChance: 0.0,
    meleeFinishChance: 0.1,
    useAds: false,
    strafeFreqMult: 0.42,
    kitSpacingStrength: 0.15,
    jumpShotMult: 0.06,
    coverUseChance: 0.22,
    rollChance: 0.08,
    gunfireRollChance: 0.04,
    mistakeRate: 0.48,
    utilityRateMult: 0.15,
    utilityCdMult: 2.5,
    nadeAngleErr: 0.34,
    lootPriorityMult: 0.28,
    airdropHuntChance: 0.15,
    turretHoldSec: 8.5,
    ctfObjectiveFocus: 0.45,
    punishReloading: false,
    endgameCaution: false,
  },
  normal: {
    reactionMin: 0.26,
    reactionMax: 0.42,
    reacquireMult: 0.5,
    hurtSnapMult: 0.68,
    trackRateMin: 6.4,
    trackRateMax: 8.8,
    airTrackMult: 0.78,
    leadFactor: 0.48,
    maxLeadSec: 0.18,
    jitterMin: 20,
    jitterMax: 32,
    movingTargetJitterMult: 1.18,
    headshotMin: 0.14,
    headshotMax: 0.22,
    precisionHeadBonus: 0.1,
    burstMin: 0.22,
    burstMax: 0.38,
    burstPauseMin: 0.24,
    burstPauseMax: 0.42,
    closeSprayDist: 280,
    semiExtraMin: 0.1,
    semiExtraMax: 0.22,
    reloadDelayMin: 0.16,
    reloadDelayMax: 0.32,
    secondarySwapChance: 0.68,
    meleeFinishChance: 0.62,
    useAds: false,
    strafeFreqMult: 0.95,
    kitSpacingStrength: 0.72,
    jumpShotMult: 0.65,
    coverUseChance: 0.7,
    rollChance: 0.58,
    gunfireRollChance: 0.36,
    mistakeRate: 0.18,
    utilityRateMult: 0.65,
    utilityCdMult: 1.25,
    nadeAngleErr: 0.11,
    lootPriorityMult: 0.78,
    airdropHuntChance: 0.6,
    turretHoldSec: 3.4,
    ctfObjectiveFocus: 0.8,
    punishReloading: false,
    endgameCaution: false,
  },
  hard: {
    reactionMin: 0.07,
    reactionMax: 0.145,
    reacquireMult: 0.35,
    hurtSnapMult: 0.22,
    trackRateMin: 13.5,
    trackRateMax: 17.5,
    airTrackMult: 0.96,
    leadFactor: 0.95,
    maxLeadSec: 0.55,
    jitterMin: 5,
    jitterMax: 10.5,
    movingTargetJitterMult: 1.04,
    headshotMin: 0.38,
    headshotMax: 0.52,
    precisionHeadBonus: 0.24,
    burstMin: 0.26,
    burstMax: 0.44,
    burstPauseMin: 0.08,
    burstPauseMax: 0.16,
    closeSprayDist: 330,
    semiExtraMin: 0.01,
    semiExtraMax: 0.05,
    reloadDelayMin: 0.0,
    reloadDelayMax: 0.0,
    secondarySwapChance: 1.0,
    meleeFinishChance: 0.96,
    useAds: true,
    strafeFreqMult: 1.38,
    kitSpacingStrength: 1.0,
    jumpShotMult: 1.25,
    coverUseChance: 0.96,
    rollChance: 0.95,
    gunfireRollChance: 0.86,
    mistakeRate: 0.03,
    utilityRateMult: 1.3,
    utilityCdMult: 0.72,
    nadeAngleErr: 0.028,
    lootPriorityMult: 1.35,
    airdropHuntChance: 0.96,
    turretHoldSec: 1.1,
    ctfObjectiveFocus: 1.0,
    punishReloading: true,
    endgameCaution: true,
  },
};

type BotState = 'roam' | 'engage' | 'cover' | 'pursue' | 'loot';

interface BotProfile {
  skill: number; // 0..1 normalized within tier
  reactionBase: number;
  trackRate: number;
  headshotRate: number;
  aimJitter: number;
  strafeFreq: number;
  mistakeRate: number;
}

/**
 * Human-like AI controller for a single bot stickman.
 * Supports 3 difficulty tiers, 7 distinct personalities, active multi-mode objectives,
 * 36px crouch-peeking, dodge rolls, 1-bounce grenades, tactical smoke, knife throws,
 * and crate/airdrop hunting (strictly disabled in Gun Game).
 */
export class BotController {
  readonly id: number;
  readonly difficulty: BotDifficulty;
  readonly personality: BotPersonality;
  private tuning: DifficultyTuning;
  private profile: BotProfile;

  private state: BotState = 'roam';
  private targetId = -1;
  private lastKnownPos: Vec2 | null = null;
  private lostSightT = 0;

  // Reaction & aiming state
  private reactionT = 0;
  private wasTargetVisible = false;
  private lastTargetRolling = false;
  private reloadHesitateT = 0;
  private swapDecisionRoll = -1;
  private aimX = 0;
  private aimY = 0;
  private aimInit = false;
  private swayPhase = rand(0, Math.PI * 2);
  private aimHead = false;
  private aimDecisionT = 0;
  private overflickX = 0;
  private overflickY = 0;

  // Firing & utility cooldowns
  private semiCd = 0;
  private burstT = 0;
  private burstPauseT = 0;
  private lastHp = 100;
  private hurtTimer = 0;
  private delayedRollT = -1;
  private delayedRollDir = 1;
  private grenadeCd = rand(2.5, 6.0);
  private smokeCd = rand(3.5, 7.5);
  private knifeCd = rand(4.0, 8.0);
  private pendingSmokeT = 0;
  private pendingSmokeAim: Vec2 | null = null;
  private pendingKnifeT = 0;
  private pendingFragAim: Vec2 | null = null;
  private jetBurstT = 0;
  private jetBurstCd = rand(1.5, 4.0);
  private turretHoldT = 0;
  private turretDeployRetryCd = 0;

  // Navigation & anti-freeze watchdog
  private path: number[] = [];
  private pathTargetNode = -1;
  private repathT = 0;
  private roamNode = -1;
  private campHoldT = 0;
  private idleT = 0;
  private lastPos: Vec2 = { x: 0, y: 0 };
  private jumpLockT = 0;

  // Combat movement / cover
  private strafeDir = Math.random() < 0.5 ? -1 : 1;
  private strafeT = rand(0.4, 1.1);
  private coverSpot: CoverSpot | null = null;
  private peekT = 0;
  private peeking = false;
  private wrongPeekSide = false;

  // Non-combat crate/balloon target (strictly unused in Gun Game)
  private worldShootTarget: { x: number; y: number; kind: 'balloon' | 'airdrop' | 'crate' } | null = null;

  constructor(botId: number, difficulty: BotDifficulty = 'normal', personality?: BotPersonality) {
    this.id = botId;
    this.difficulty = difficulty;
    this.personality = personality ?? BOT_PERSONALITIES[Math.floor(Math.random() * BOT_PERSONALITIES.length)];
    const t = BOT_DIFFICULTY_TUNING[difficulty];
    this.tuning = t;
    const skill = rand(0.2, 0.85);
    this.profile = {
      skill,
      reactionBase: t.reactionMax - skill * (t.reactionMax - t.reactionMin),
      trackRate: t.trackRateMin + skill * (t.trackRateMax - t.trackRateMin),
      headshotRate: t.headshotMin + skill * (t.headshotMax - t.headshotMin),
      aimJitter: t.jitterMax - skill * (t.jitterMax - t.jitterMin),
      strafeFreq:
        (this.personality === 'crazy' || this.personality === 'aggressive'
          ? rand(1.05, 1.45)
          : this.personality === 'camper'
            ? rand(0.5, 0.8)
            : rand(0.75, 1.15)) * t.strafeFreqMult,
      mistakeRate: t.mistakeRate,
    };
    this.grenadeCd = rand(2.5, 6.0) * t.utilityCdMult;
    this.smokeCd = rand(3.5, 7.5) * t.utilityCdMult;
    this.knifeCd = rand(4.0, 8.0) * t.utilityCdMult;
  }

  update(world: World, dt: number): PlayerCommand {
    const cmd = emptyCommand();
    const bot = world.get(this.id);
    if (!bot || !bot.alive) {
      this.resetTransient();
      return cmd;
    }

    const map = world.map;
    const isGunGame = world.mode === 'gungame';
    const isMirror = world.mode === 'mirror';
    const noUtility = isGunGame || isMirror;
    if (!this.aimInit) {
      this.aimX = bot.x + bot.facing * 200;
      this.aimY = bot.y - 38;
      this.lastPos = { x: bot.x, y: bot.y };
      this.lastHp = bot.hp;
      this.aimInit = true;
    }

    // Track damage taken — HARD snaps instantly when shot from flank/behind; EASY reacts slowly
    if (bot.hp < this.lastHp - 1) {
      this.hurtTimer = 1.65;
      if (bot.lastAttacker >= 0) {
        const attacker = world.get(bot.lastAttacker);
        if (attacker && attacker.alive && world.hostile(bot, attacker)) {
          if (this.targetId !== attacker.id) {
            this.targetId = attacker.id;
            const snapDelay = this.profile.reactionBase * this.tuning.hurtSnapMult;
            this.reactionT =
              this.difficulty === 'hard'
                ? Math.min(this.reactionT, snapDelay)
                : Math.max(this.reactionT, snapDelay);
          } else if (this.difficulty === 'hard') {
            this.reactionT = Math.min(this.reactionT, 0.055);
          }
          this.lastKnownPos = { x: attacker.x, y: attacker.y - attacker.h * 0.5 };
          this.lostSightT = 0;
        }
      }
    }
    this.lastHp = bot.hp;

    // Tick timers
    this.swayPhase += dt * (2.5 + this.profile.skill * 1.4);
    this.reactionT = Math.max(0, this.reactionT - dt);
    this.reloadHesitateT = Math.max(0, this.reloadHesitateT - dt);
    this.semiCd = Math.max(0, this.semiCd - dt);
    this.burstT = Math.max(0, this.burstT - dt);
    this.burstPauseT = Math.max(0, this.burstPauseT - dt);
    this.hurtTimer = Math.max(0, this.hurtTimer - dt);
    this.repathT = Math.max(0, this.repathT - dt);
    this.jumpLockT = Math.max(0, this.jumpLockT - dt);
    this.grenadeCd = Math.max(0, this.grenadeCd - dt);
    this.smokeCd = Math.max(0, this.smokeCd - dt);
    this.knifeCd = Math.max(0, this.knifeCd - dt);
    this.jetBurstT = Math.max(0, this.jetBurstT - dt);
    this.jetBurstCd = Math.max(0, this.jetBurstCd - dt);
    this.campHoldT = Math.max(0, this.campHoldT - dt);
    this.aimDecisionT -= dt;

    // Decay human over-flick impulse smoothly
    const flickDecay = Math.exp(-dt * 9.5);
    this.overflickX *= flickDecay;
    this.overflickY *= flickDecay;
    if (Math.abs(this.overflickX) < 0.4) this.overflickX = 0;
    if (Math.abs(this.overflickY) < 0.4) this.overflickY = 0;

    // 1. Perception: find best visible hostile (bots AND players equally, through one-way platforms, checking head+torso)
    const { target, visible } = this.perceive(world, bot);
    const dist = target ? Math.hypot(target.x - bot.x, target.y - bot.y) : Infinity;

    // 2. Non-Gun-Game loot / crate / airdrop awareness (FFA Mirror only hunts Health & Shield pickups)
    this.worldShootTarget = null;
    const lootGoal = !isGunGame ? this.pickLootGoal(world, bot, visible ? dist : Infinity) : null;
    if (!noUtility && (!visible || (this.personality === 'scavenger' && dist > 300))) {
      this.worldShootTarget = this.pickWorldShootTarget(world, bot);
    }

    // 3. State selection (personality biases preserved; difficulty scales cover/caution discipline)
    const endgameCareful =
      this.tuning.endgameCaution &&
      (world.mode === 'lms' || (isGunGame && !bot.hasPrimary && bot.weapon.isMelee));
    const baseLowHp =
      this.personality === 'strategic' ? 68 : this.personality === 'camper' ? 62 : this.personality === 'aggressive' ? 38 : 52;
    const lowHpThresh = endgameCareful ? Math.max(baseLowHp, 72) : baseLowHp;
    const lowHp = bot.hp < lowHpThresh || (this.hurtTimer > 0 && bot.hp < lowHpThresh + 16);
    const primaryEmpty = bot.weapons[0].ammo === 0 || bot.weapons[0].reloading;
    const secondaryReady = bot.weapons[1].ammo > 0 && !bot.weapons[1].reloading;
    const camperWantsCover = this.personality === 'camper' && dist > 200;

    if (visible && target) {
      this.lostSightT = 0;
      this.lastKnownPos = { x: target.x, y: target.y - target.h * 0.5 };
      // EASY rarely uses 36px crouch-peek cover; HARD uses cover reliably when low HP or reloading
      const wantsCover = lowHp || camperWantsCover || (primaryEmpty && !secondaryReady);
      if (wantsCover && (this.coverSpot !== null || Math.random() < this.tuning.coverUseChance)) {
        const spot = this.findCover(map, bot, target);
        if (spot) {
          this.coverSpot = spot;
          this.state = 'cover';
        } else {
          this.coverSpot = null;
          this.state = 'engage';
        }
      } else {
        this.coverSpot = null;
        this.state = 'engage';
      }
    } else if (lootGoal && (this.personality === 'scavenger' || lowHp || lootGoal.urgent)) {
      this.coverSpot = null;
      this.state = 'loot';
    } else if (this.lastKnownPos && this.lostSightT < (this.difficulty === 'easy' ? 2.4 : this.difficulty === 'hard' ? 5.2 : 4.0)) {
      this.lostSightT += dt;
      this.coverSpot = null;
      this.state = 'pursue';
    } else if (lootGoal) {
      this.coverSpot = null;
      this.state = 'loot';
    } else {
      this.targetId = -1;
      this.lastKnownPos = null;
      this.coverSpot = null;
      this.state = 'roam';
    }

    // 4. Utility & gadget decisions (smoke, 1-bounce frag, knife throw — disabled in Gun Game & FFA Mirror)
    this.pendingFragAim = null;
    if (!noUtility) {
      this.updateTacticalUtility(world, bot, target, visible, dist, dt, cmd);
    } else {
      this.pendingSmokeT = 0;
      this.pendingKnifeT = 0;
    }

    // 5. Weapon management (unless mid smoke/knife utility throw)
    if (this.pendingSmokeT <= 0 && this.pendingKnifeT <= 0) {
      this.manageWeapons(bot, visible ? target : null, dist, cmd);
    }

    // 6. Movement & Navigation (always has an active objective across all 5 modes)
    const ctfGoal = world.mode === 'ctf' ? this.pickCtfObjective(world, bot) : null;
    const dangerRolled = this.checkDangerDodgeRoll(world, bot, map, dt, cmd);

    if (!dangerRolled) {
      const ctfDistThresh =
        this.difficulty === 'hard'
          ? this.personality === 'strategic'
            ? 200
            : 300
          : this.difficulty === 'easy'
            ? 560
            : this.personality === 'strategic'
              ? 240
              : 380;
      if (
        ctfGoal &&
        (bot.carryingFlag !== 0 ||
          (!visible && Math.random() < this.tuning.ctfObjectiveFocus + 0.35) ||
          dist > ctfDistThresh)
      ) {
        this.navigateTo(bot, map, ctfGoal.x, ctfGoal.y, dt, cmd);
      } else if (this.state === 'loot' && lootGoal) {
        this.navigateTo(bot, map, lootGoal.x, lootGoal.y, dt, cmd);
      } else if (this.state === 'cover' && this.coverSpot && target) {
        this.moveCover(bot, map, this.coverSpot, target, dt, cmd);
      } else if (this.state === 'engage' && target) {
        this.moveEngage(bot, map, target, dist, dt, cmd);
      } else if (this.state === 'pursue' && this.lastKnownPos) {
        this.navigateTo(bot, map, this.lastKnownPos.x, this.lastKnownPos.y + 26, dt, cmd);
      } else {
        this.moveRoam(world, bot, map, dt, cmd);
      }
    }

    // Crazy / tactical jetpack burst in combat
    if (!noUtility && bot.hasJetpack && !bot.jetpackOverheated) {
      if (this.personality === 'crazy' && visible && target && this.jetBurstCd <= 0 && bot.jetpackHeat < 0.55) {
        this.jetBurstT = rand(0.45, 0.95);
        this.jetBurstCd = rand(2.2, 4.4);
      }
      if (this.jetBurstT > 0 && bot.y > 220) {
        if (bot.grounded) cmd.jump = true;
        cmd.jumpHeld = true;
        cmd.spaceHeld = true;
      }
    }

    // 7. Lava hazard safety override (never casually walk, roll, or fall into the pit)
    this.avoidLava(bot, map, cmd);

    // 8. Aiming & Firing (combat target OR non-combat crate/balloon)
    this.updateAimAndFire(world, bot, visible ? target : null, dist, dt, cmd);

    // 9. Global anti-freeze watchdog: catches ANY stalled state regardless of cmd.moveX!
    const moved = Math.hypot(bot.x - this.lastPos.x, bot.y - this.lastPos.y);
    const intentionalHold =
      (this.state === 'cover' && visible && !this.wrongPeekSide) ||
      (this.personality === 'camper' && this.campHoldT > 0 && !visible);
    if (!intentionalHold && moved < 14 * dt) {
      this.idleT += dt;
      if (this.idleT > 0.65) {
        this.unstuck(world, bot, map, cmd);
      }
    } else {
      this.idleT = 0;
    }
    this.lastPos.x = bot.x;
    this.lastPos.y = bot.y;

    return cmd;
  }

  private resetTransient(): void {
    this.targetId = -1;
    this.lastKnownPos = null;
    this.lostSightT = 0;
    this.path = [];
    this.coverSpot = null;
    this.aimInit = false;
    this.idleT = 0;
    this.hurtTimer = 0;
    this.pendingSmokeT = 0;
    this.pendingSmokeAim = null;
    this.pendingKnifeT = 0;
    this.pendingFragAim = null;
    this.turretHoldT = 0;
    this.turretDeployRetryCd = 0;
    this.delayedRollT = -1;
    this.wasTargetVisible = false;
    this.lastTargetRolling = false;
    this.reloadHesitateT = 0;
    this.swapDecisionRoll = -1;
    this.worldShootTarget = null;
    this.overflickX = 0;
    this.overflickY = 0;
  }

  // ============================================================== LOS & perception
  /** Bullet-matching LOS: ignores one-way platforms (bullets pass through them!), blocks on walls/crates/smoke. */
  private hasSight(world: World, x0: number, y0: number, x1: number, y1: number): boolean {
    const solids = world.getSolids();
    for (let i = 0; i < solids.length; i++) {
      const s = solids[i];
      if (s.oneWay) continue;
      if (segRect(x0, y0, x1, y1, s)) return false;
    }
    for (let i = 0; i < world.smokes.length; i++) {
      const sc = world.smokes[i];
      if (sc.life <= 0.35) continue;
      const grow = Math.min(1, (sc.maxLife - sc.life) / 0.36);
      const curR = sc.r * (0.35 + 0.65 * grow) * 0.82;
      if (segCircle(x0, y0, x1, y1, sc.x, sc.y, curR) >= 0) return false;
    }
    return true;
  }

  private perceive(world: World, bot: Stickman): { target: Stickman | null; visible: boolean } {
    const sh = bot.shoulder();
    let best: Stickman | null = null;
    let bestScore = Infinity;

    for (const other of world.players) {
      if (!other.alive || other.disconnected || !world.hostile(bot, other)) continue;
      const center = other.center();
      const d = Math.hypot(center.x - sh.x, center.y - sh.y);
      if (d > 1600) continue;

      const hd = other.head();
      const canSeeCenter = this.hasSight(world, sh.x, sh.y, center.x, center.y);
      const canSeeHead = hd ? this.hasSight(world, sh.x, sh.y, hd.x, hd.y) : false;
      if (!canSeeCenter && !canSeeHead) continue;

      // Equal perception of bots AND players (zero artificial bot-vs-bot blindness)
      const inFront = Math.sign(center.x - bot.x) === bot.facing;
      let score = d;
      if (!inFront) score += 220;
      if (other.id === this.targetId) score -= 200;
      if (other.hp < 45) score -= this.personality === 'aggressive' ? 220 : 120;
      if (other.carryingFlag !== 0) score -= 240;

      if (score < bestScore) {
        bestScore = score;
        best = other;
      }
    }

    if (best) {
      const targetSwitched = best.id !== this.targetId;
      const reacquiredAfterLos = !targetSwitched && !this.wasTargetVisible;
      const targetJustRolled = !targetSwitched && best.rolling && !this.lastTargetRolling;
      const behind = Math.sign(best.x - bot.x) !== bot.facing;

      if (targetSwitched) {
        this.targetId = best.id;
        this.swapDecisionRoll = -1;
        this.reactionT = this.profile.reactionBase * (behind ? 1.35 : 1.0) + rand(-0.02, 0.06);

        // Realistic human mistake: occasional initial over-flick when acquiring a new target
        if (Math.random() < this.profile.mistakeRate) {
          const dirX = Math.sign(best.x - bot.x) || 1;
          const flickMag = this.difficulty === 'easy' ? rand(55, 115) : rand(26, 66);
          this.overflickX = dirX * flickMag;
          this.overflickY = rand(-flickMag * 0.55, flickMag * 0.55);
        }
      } else if (reacquiredAfterLos) {
        // Re-peeking from cover triggers realistic re-acquisition delay (huge on EASY, snappy on HARD)
        this.reactionT = Math.max(
          this.reactionT,
          this.profile.reactionBase * this.tuning.reacquireMult * (behind ? 1.25 : 1.0),
        );
      } else if (targetJustRolled && this.difficulty !== 'hard') {
        // EASY/NORMAL bots briefly lose lock when a player dodge-rolls past or away from them
        this.reactionT = Math.max(
          this.reactionT,
          this.profile.reactionBase * (this.difficulty === 'easy' ? 0.55 : 0.28),
        );
      }

      this.wasTargetVisible = true;
      this.lastTargetRolling = best.rolling;
      return { target: best, visible: true };
    }

    this.wasTargetVisible = false;
    this.lastTargetRolling = false;
    const prev = this.targetId >= 0 ? world.get(this.targetId) : undefined;
    if (prev && prev.alive && !prev.disconnected) return { target: prev, visible: false };
    return { target: null, visible: false };
  }

  // ============================================================== loot & crate/balloon hunting
  private pickLootGoal(world: World, bot: Stickman, enemyDist: number): { x: number; y: number; urgent: boolean } | null {
    if (world.mode === 'gungame') return null;
    const isMirror = world.mode === 'mirror';

    const wantHeal = bot.hp < (this.personality === 'strategic' ? 74 : 62);
    const wantShield = bot.shield < 40;
    const hasPower = bot.hasPrimary && isPowerWeapon(bot.weapons[0].def.id) && bot.weapons[0].ammo > 0;
    const isScav = this.personality === 'scavenger';
    const lootScale = this.tuning.lootPriorityMult;

    let best: { x: number; y: number; score: number; urgent: boolean } | null = null;

    for (const pk of world.pickups) {
      if (pk.damaged) continue;
      if (isMirror && pk.kind !== 'medkit' && pk.kind !== 'shield') continue;
      if (pk.pickupCd > 0 && pk.dropOwnerId === bot.id) continue;
      const d = Math.hypot(pk.x - bot.x, pk.y - bot.y);
      const baseMaxD = isScav ? 960 : pk.kind === 'turret' || pk.kind === 'rare_weapon' ? 680 : 520;
      const maxD = baseMaxD * clamp(lootScale, 0.4, 1.35);
      if (d > maxD) continue;

      let priority = -1;
      let urgent = false;
      if (pk.kind === 'medkit' && wantHeal) {
        priority = d - (100 - bot.hp) * 6 * lootScale;
        urgent = bot.hp < (this.difficulty === 'hard' ? 62 : 48);
      } else if (pk.kind === 'shield' && wantShield) {
        priority = d - (isScav || this.personality === 'strategic' ? 220 : 110) * lootScale;
        urgent = (isScav || this.difficulty === 'hard') && d < 340;
      } else if (pk.kind === 'rare_weapon' && pk.weaponId && isPowerWeapon(pk.weaponId) && !hasPower) {
        if (typeof pk.weaponAmmo === 'number' && pk.weaponAmmo <= 0) continue;
        // EASY bots rarely race for power weapons; HARD bots prioritize RPG/GL/Flamer heavily
        if (this.difficulty === 'easy' && d > 210) continue;
        priority = d - (isScav ? 460 : 300) * lootScale;
        urgent = d < (isScav || this.difficulty === 'hard' ? 620 : 280);
      } else if (pk.kind === 'turret' && !bot.hasTurret) {
        if (this.difficulty === 'easy' && d > 220) continue;
        priority = d - (isScav || this.personality === 'strategic' ? 480 : 390) * lootScale;
        urgent = d < (isScav || this.difficulty === 'hard' ? 580 : 400);
      } else if (pk.kind === 'jetpack' && !bot.hasJetpack) {
        priority = d - (isScav || this.personality === 'crazy' ? 320 : 120) * lootScale;
        urgent = (isScav || this.personality === 'crazy' || this.difficulty === 'hard') && d < 380;
      } else if (pk.kind === 'grenade' && bot.grenades < 2 && (this.personality === 'demolition' || this.personality === 'shadow' || isScav || this.difficulty === 'hard')) {
        priority = d - 160 * lootScale;
      }

      if (priority >= 0 && (!best || priority < best.score)) {
        best = { x: pk.x, y: pk.y, score: priority, urgent };
      }
    }

    // Scavenger (and HARD bots when safe) also roam toward nearby unpopped crates/airdrops (disabled in FFA Mirror)
    if (!isMirror && !best && (isScav || this.difficulty === 'hard') && enemyDist > (this.difficulty === 'hard' ? 280 : 340)) {
      if (this.difficulty !== 'easy') {
        for (const a of world.airdrops) {
          const d = Math.hypot(a.x - bot.x, a.y - bot.y);
          if (d < 920 && (!best || d < best.score)) {
            best = { x: a.x, y: Math.min(a.y, bot.y), score: d, urgent: true };
          }
        }
      }
      if (!best && isScav) {
        for (const c of world.crates) {
          if (!c.alive) continue;
          const d = Math.hypot(c.x - bot.x, c.y - bot.y);
          if (d < 620 && (!best || d < best.score)) {
            best = { x: c.x + c.w / 2, y: c.y + c.h, score: d, urgent: false };
          }
        }
      }
    }

    return best ? { x: best.x, y: best.y, urgent: best.urgent } : null;
  }

  private pickWorldShootTarget(
    world: World,
    bot: Stickman,
  ): { x: number; y: number; kind: 'balloon' | 'airdrop' | 'crate' } | null {
    if (world.mode === 'gungame' || world.mode === 'mirror' || bot.weapon.isMelee || bot.weapon.def.powerWeapon) return null;
    if (this.difficulty === 'easy' && this.personality !== 'scavenger') return null;
    const sh = bot.shoulder();
    const isScav = this.personality === 'scavenger';
    const isHard = this.difficulty === 'hard';

    // 1. Shoot down visible blue airdrop balloons (HARD & Scavenger hunt them reliably; EASY mostly ignores them)
    if (this.difficulty !== 'easy' || isScav) {
      for (const a of world.airdrops) {
        if (a.hp <= 0) continue;
        if (a.balloonAlive) {
          const bp = getAirdropBalloonPos(a, world.time);
          const d = Math.hypot(bp.x - sh.x, bp.y - sh.y);
          if (d < (isScav || isHard ? 840 : 520) && this.hasSight(world, sh.x, sh.y, bp.x, bp.y)) {
            return { x: bp.x, y: bp.y, kind: 'balloon' };
          }
        } else {
          const cx = a.x;
          const cy = a.y - a.h * 0.5;
          const d = Math.hypot(cx - sh.x, cy - sh.y);
          if (d < (isScav || isHard ? 660 : 420) && this.hasSight(world, sh.x, sh.y, cx, cy)) {
            return { x: cx, y: cy, kind: 'airdrop' };
          }
        }
      }
    }

    // 2. Break nearby wooden loot crates
    const crateRange = isScav ? 460 : 250;
    let bestCrate: { x: number; y: number; d: number } | null = null;
    for (const c of world.crates) {
      if (!c.alive) continue;
      const cx = c.x + c.w / 2;
      const cy = c.y + c.h / 2;
      const d = Math.hypot(cx - sh.x, cy - sh.y);
      if (d > crateRange || d < 32) continue;
      // Check LOS up to crate surface
      const tx = cx - Math.sign(cx - sh.x) * (c.w * 0.55);
      if (this.hasSight(world, sh.x, sh.y, tx, cy)) {
        if (!bestCrate || d < bestCrate.d) bestCrate = { x: cx, y: cy, d };
      }
    }
    return bestCrate ? { x: bestCrate.x, y: bestCrate.y, kind: 'crate' } : null;
  }

  // ============================================================== tactical utility (frag, smoke, knife)
  private updateTacticalUtility(
    world: World,
    bot: Stickman,
    target: Stickman | null,
    visible: boolean,
    dist: number,
    dt: number,
    cmd: PlayerCommand,
  ): void {
    const sh = bot.shoulder();

    // Deploy carried Automatic Sentry Turret:
    // HARD drops rapidly in high-value central/elevated lanes; EASY holds it long before deploying.
    if (bot.hasTurret) {
      this.turretHoldT += dt;
      this.turretDeployRetryCd = Math.max(0, this.turretDeployRetryCd - dt);
      const midLane = Math.abs(bot.x - world.map.width * 0.5) < world.map.width * 0.34;
      const hardPrimeSpot = this.difficulty === 'hard' && midLane && this.turretHoldT >= 0.6;
      const combatDeploy = this.difficulty !== 'easy' && ((visible && dist < 680) || this.hurtTimer > 0);
      if (
        bot.grounded &&
        bot.ground !== null &&
        !bot.rolling &&
        !bot.onLadder &&
        bot.onWall === 0 &&
        !world.map.isInLava(bot.x, bot.y + 4) &&
        this.turretDeployRetryCd <= 0 &&
        (hardPrimeSpot || combatDeploy || this.turretHoldT >= this.tuning.turretHoldSec)
      ) {
        cmd.deployTurret = true;
        this.turretDeployRetryCd = 0.35;
      }
    } else {
      this.turretHoldT = 0;
      this.turretDeployRetryCd = 0;
    }

    // Complete queued tactical smoke throw
    if (this.pendingSmokeT > 0) {
      this.pendingSmokeT = Math.max(0, this.pendingSmokeT - dt);
      if (bot.smokeGrenades <= 0 || bot.rolling || bot.holstered) {
        this.pendingSmokeT = 0;
        this.pendingSmokeAim = null;
      } else if (bot.slot !== 4) {
        cmd.switchSlot = 4;
      } else if (bot.switchT <= 0) {
        cmd.firePressed = true;
        this.pendingSmokeT = 0;
        this.smokeCd = (this.personality === 'shadow' ? rand(5.5, 9.0) : rand(8.5, 13.5)) * this.tuning.utilityCdMult;
      }
      return;
    }

    // Complete queued knife throw
    if (this.pendingKnifeT > 0) {
      this.pendingKnifeT = Math.max(0, this.pendingKnifeT - dt);
      if (!bot.hasKnife || bot.rolling || bot.holstered || !target || !visible) {
        this.pendingKnifeT = 0;
      } else if (bot.slot !== 2) {
        cmd.switchSlot = 2;
      } else if (bot.switchT <= 0) {
        cmd.throwKnife = true;
        this.pendingKnifeT = 0;
        this.knifeCd =
          (this.personality === 'crazy' || this.personality === 'shadow' ? rand(5.5, 9.5) : rand(9.0, 14.0)) *
          this.tuning.utilityCdMult;
      }
      return;
    }

    if (bot.rolling || bot.holstered) return;

    const uRate = this.tuning.utilityRateMult;

    // 1. Tactical Smoke Grenade (Shadow flanks, Strategic crossings/CTF, or low-HP retreat)
    if (bot.smokeGrenades > 0 && this.smokeCd <= 0 && (this.difficulty !== 'easy' || Math.random() < 0.12)) {
      const lowRetreat = bot.hp < 54 && this.hurtTimer > 0.5 && visible && target;
      const shadowPush = this.personality === 'shadow' && visible && target && dist > 180 && dist < 560;
      const stratCross =
        (this.personality === 'strategic' || this.difficulty === 'hard') &&
        ((bot.carryingFlag !== 0 && visible && target) || (visible && target && dist > 320 && bot.hp < 78));
      if ((lowRetreat || shadowPush || stratCross) && target && Math.random() < uRate) {
        const midX = bot.x + (target.x - bot.x) * (lowRetreat ? 0.35 : 0.52);
        const midY = bot.y - 36 + (target.y - bot.y) * 0.35;
        this.pendingSmokeAim = { x: midX, y: midY };
        this.pendingSmokeT = 0.45;
        cmd.switchSlot = 4;
        return;
      }
    }

    // 2. 1-Bounce Frag Grenade (Demolition loves clusters & cover banks; HARD leads & punishes cover; EASY rarely throws & wide error)
    if (bot.grenades > 0 && this.grenadeCd <= 0) {
      let fragTarget: Vec2 | null = null;
      let wantFrag = false;

      // Check for clustered enemies (2+ hostiles within 160 px of each other)
      if (target && visible && dist >= 165 && dist <= 580) {
        let clusterCount = 1;
        for (const o of world.players) {
          if (o.id === target.id || !o.alive || !world.hostile(bot, o)) continue;
          if (Math.hypot(o.x - target.x, o.y - target.y) < 160) clusterCount++;
        }
        const fragTrigger =
          clusterCount >= 2 ||
          this.personality === 'demolition' ||
          (this.difficulty === 'hard' && target.hp <= 75) ||
          (this.personality === 'crazy' && Math.random() < 0.35);
        if (fragTrigger && Math.random() < Math.min(1, uRate * 0.85)) {
          const leadScale = this.tuning.leadFactor * 0.42;
          fragTarget = { x: target.x + target.vx * leadScale, y: target.y - 12 };
          wantFrag = true;
        }
      } else if (!visible && this.lastKnownPos) {
        // Enemy ducked behind cover -> bank a 1-bounce frag around/over the obstacle
        const ld = Math.hypot(this.lastKnownPos.x - sh.x, this.lastKnownPos.y - sh.y);
        const fragChance =
          (this.personality === 'demolition' ? 0.85 : this.personality === 'crazy' ? 0.55 : 0.38) * uRate;
        if (ld >= 150 && ld <= 520 && Math.random() < fragChance * dt * 3.5) {
          fragTarget = { x: this.lastKnownPos.x, y: this.lastKnownPos.y + 8 };
          wantFrag = true;
        }
      }

      if (wantFrag && fragTarget) {
        const dx = fragTarget.x - sh.x;
        const dy = fragTarget.y - sh.y;
        const d = Math.max(80, Math.hypot(dx, dy));
        const baseAng = Math.atan2(dy - Math.min(180, d * 0.24), dx);
        const err = rand(-this.tuning.nadeAngleErr, this.tuning.nadeAngleErr);
        const ang = baseAng + err;
        this.pendingFragAim = { x: sh.x + Math.cos(ang) * 260, y: sh.y + Math.sin(ang) * 260 };
        cmd.throwGrenade = true;
        this.grenadeCd =
          (this.personality === 'demolition' ? rand(3.2, 5.5) : this.personality === 'crazy' ? rand(4.5, 7.5) : rand(6.5, 11.0)) *
          this.tuning.utilityCdMult;
        return;
      }
    }

    // 3. Tactical Knife Throw (disabled on EASY except rare Crazy fluke; sharp finishers on HARD)
    if (bot.hasKnife && this.knifeCd <= 0 && visible && target) {
      if (this.difficulty === 'easy' && this.personality !== 'crazy') return;
      const crazyShot = this.personality === 'crazy' && dist >= 130 && dist <= 440 && Math.random() < dt * 1.4 * uRate;
      const shadowFinisher = this.personality === 'shadow' && target.hp <= 75 && dist >= 85 && dist <= 320 && Math.random() < uRate;
      const dryFinisher =
        this.difficulty !== 'easy' &&
        target.hp <= 65 &&
        dist >= 75 &&
        dist <= 280 &&
        bot.weapons[0].ammo === 0 &&
        bot.weapons[1].ammo === 0;
      if (crazyShot || shadowFinisher || dryFinisher) {
        this.pendingKnifeT = 0.42;
        cmd.switchSlot = 2;
      }
    }
  }

  // ============================================================== danger dodge roll
  private checkDangerDodgeRoll(world: World, bot: Stickman, map: GameMap, dt: number, cmd: PlayerCommand): boolean {
    if (bot.rollCd > 0 || !bot.grounded || bot.onLadder || bot.onWall !== 0 || bot.rolling) {
      this.delayedRollT = -1;
      return false;
    }

    // Execute a delayed human-mistake dodge roll if pending
    if (this.delayedRollT >= 0) {
      this.delayedRollT -= dt;
      if (this.delayedRollT <= 0) {
        this.delayedRollT = -1;
        if (this.isSafeStep(map, bot.x + this.delayedRollDir * 115, bot.y)) {
          cmd.moveX = this.delayedRollDir;
          cmd.roll = true;
          return true;
        }
      }
      return false;
    }

    let dangerX: number | null = null;
    // Incoming enemy frag grenades
    for (const g of world.grenades) {
      if (g.kind !== 'frag') continue;
      if (Math.hypot(g.x - bot.x, g.y - (bot.y - 24)) < 165) {
        dangerX = g.x;
        break;
      }
    }
    // Incoming enemy RPG / GL explosives or close Flamer jets
    if (dangerX === null) {
      for (const pr of world.projectiles) {
        if (pr.ownerId === bot.id) continue;
        if ((world.mode === 'tdm' || world.mode === 'ctf') && pr.team === bot.team) continue;
        const isBig = pr.weaponId === 'rpg' || pr.weaponId === 'gl';
        const isFlame = pr.weaponId === 'flamer';
        if (!isBig && !isFlame) continue;
        const d = Math.hypot(pr.x - bot.x, pr.y - (bot.y - 28));
        if ((isBig && d < 185) || (isFlame && d < 220)) {
          dangerX = pr.x;
          break;
        }
      }
    }

    if (dangerX !== null) {
      const away = Math.sign(bot.x - dangerX) || this.strafeDir;
      const rollDir = this.isSafeStep(map, bot.x + away * 115, bot.y)
        ? away
        : this.isSafeStep(map, bot.x - away * 115, bot.y)
          ? -away
          : 0;
      if (rollDir !== 0 && Math.random() < this.tuning.rollChance) {
        // Human mistake: occasional slightly late dodge roll on Easy/Normal
        if (Math.random() < this.profile.mistakeRate) {
          this.delayedRollT = rand(0.14, 0.28);
          this.delayedRollDir = rollDir;
          return false;
        }
        cmd.moveX = rollDir;
        cmd.roll = true;
        return true;
      }
    }
    return false;
  }

  // =========================================================== weapon logic
  private manageWeapons(bot: Stickman, visibleTarget: Stickman | null, dist: number, cmd: PlayerCommand): void {
    const primary = bot.weapons[0];
    const secondary = bot.weapons[1];
    const current = bot.weapon;

    if (bot.mirrorWeapon !== null) {
      const lockedSlot = bot.mirrorWeapon === 'knife' ? 2 : 0;
      if (bot.slot !== lockedSlot) {
        cmd.switchSlot = lockedSlot;
        return;
      }
      if (current.isMelee) return;
      if (visibleTarget) {
        if (current.ammo === 0 && !current.reloading && current.canReload()) {
          if (this.reloadHesitateT <= 0 && this.tuning.reloadDelayMax > 0) {
            this.reloadHesitateT = rand(this.tuning.reloadDelayMin, this.tuning.reloadDelayMax);
            return;
          }
          if (this.reloadHesitateT <= 0.02) cmd.reload = true;
        }
      } else {
        const reloadThreshold = this.difficulty === 'easy' ? 0.25 : this.difficulty === 'hard' ? 0.72 : 0.5;
        if (current.ammo < current.def.mag * reloadThreshold && current.canReload()) {
          cmd.reload = true;
        }
      }
      return;
    }

    if (bot.gunGame) {
      if (!bot.hasPrimary) {
        if (bot.slot !== 2) cmd.switchSlot = 2;
        return;
      }
      if (visibleTarget) {
        if (this.swapDecisionRoll < 0) this.swapDecisionRoll = Math.random();
        if (dist < 46 && visibleTarget.hp <= 55 && bot.slot !== 2 && this.swapDecisionRoll < this.tuning.meleeFinishChance) {
          cmd.switchSlot = 2;
          return;
        }
        if (!current.isMelee && current.ammo === 0 && !current.reloading && current.canReload()) {
          if (this.reloadHesitateT <= 0 && this.tuning.reloadDelayMax > 0) {
            this.reloadHesitateT = rand(this.tuning.reloadDelayMin, this.tuning.reloadDelayMax);
            return;
          }
          if (this.reloadHesitateT <= 0.02) cmd.reload = true;
        }
      } else {
        this.swapDecisionRoll = -1;
      }
      if (bot.slot !== 0 && (!visibleTarget || dist > 78)) {
        cmd.switchSlot = 0;
        return;
      }
      const reloadThreshold = this.difficulty === 'easy' ? 0.25 : this.difficulty === 'hard' ? 0.72 : 0.5;
      if (!visibleTarget && !current.isMelee && current.ammo < current.def.mag * reloadThreshold && current.canReload()) {
        cmd.reload = true;
      }
      return;
    }

    // Never get stuck holding a grenade slot when not actively throwing smoke
    if (bot.isHoldingGrenade) {
      cmd.switchSlot = bot.hasPrimary && !(primary.def.powerWeapon && primary.ammo <= 0) ? 0 : 1;
      return;
    }

    // If holding a depleted non-reloadable Power Weapon, switch cleanly to Secondary or Knife
    if (bot.slot === 0 && primary.def.powerWeapon && primary.ammo <= 0) {
      cmd.switchSlot = secondary.ammo > 0 || secondary.reserve > 0 ? 1 : 2;
      return;
    }

    const primaryUsable = bot.hasPrimary && !(primary.def.powerWeapon && primary.ammo <= 0);

    if (visibleTarget) {
      if (this.swapDecisionRoll < 0) this.swapDecisionRoll = Math.random();
      // Melee finisher (rare on EASY, sharp on HARD)
      if (
        dist < 56 &&
        (!primaryUsable || primary.ammo === 0 || visibleTarget.hp <= 55) &&
        bot.hasKnife &&
        bot.slot !== 2 &&
        this.swapDecisionRoll < this.tuning.meleeFinishChance
      ) {
        cmd.switchSlot = 2;
        return;
      }
      // Mid-duel secondary swap when primary mag runs dry (EASY hesitates & reloads instead of cleanly swapping!)
      if (bot.slot === 0 && (!primaryUsable || primary.ammo === 0 || primary.reloading)) {
        if (secondary.ammo > 0 && dist < 640 && this.swapDecisionRoll < this.tuning.secondarySwapChance) {
          cmd.switchSlot = 1;
          return;
        }
        // EASY/NORMAL hesitation before starting reload on empty mag
        if (primaryUsable && primary.ammo === 0 && !primary.reloading && primary.canReload()) {
          if (this.reloadHesitateT <= 0 && this.tuning.reloadDelayMax > 0) {
            this.reloadHesitateT = rand(this.tuning.reloadDelayMin, this.tuning.reloadDelayMax);
            return;
          }
          if (this.reloadHesitateT <= 0.02) {
            cmd.reload = true;
          }
        }
        return;
      }
      if (bot.slot === 2 && dist > 95) {
        cmd.switchSlot = primaryUsable && primary.ammo > 0 ? 0 : secondary.ammo > 0 ? 1 : primaryUsable ? 0 : 1;
        return;
      }
      if (bot.slot === 1 && secondary.ammo === 0 && primaryUsable && primary.ammo > 0) {
        cmd.switchSlot = 0;
        return;
      }
    } else {
      this.swapDecisionRoll = -1;
      if (bot.slot !== 0 && primaryUsable && (primary.ammo > 0 || primary.reserve > 0)) {
        cmd.switchSlot = 0;
        return;
      }
      const reloadThreshold = this.difficulty === 'easy' ? 0.25 : this.difficulty === 'hard' ? 0.72 : 0.55;
      if (!current.isMelee && current.ammo < current.def.mag * reloadThreshold && current.canReload()) {
        cmd.reload = true;
      }
    }
  }

  private pickCtfObjective(world: World, bot: Stickman): Vec2 | null {
    if (world.flags.length < 2 || bot.team === 0) return null;
    const ownFlag = world.flags.find((f) => f.team === bot.team);
    const enemyFlag = world.flags.find((f) => f.team !== bot.team);
    if (!ownFlag || !enemyFlag) return null;

    if (bot.carryingFlag !== 0) return { x: ownFlag.homeX, y: ownFlag.homeY };
    if (!ownFlag.atBase && ownFlag.carrierId < 0) return { x: ownFlag.x, y: ownFlag.y };
    if (ownFlag.carrierId >= 0) {
      const carrier = world.get(ownFlag.carrierId);
      if (carrier && carrier.alive) return { x: carrier.x, y: carrier.y };
    }
    if (enemyFlag.carrierId >= 0) {
      const mate = world.get(enemyFlag.carrierId);
      if (mate && mate.alive && mate.id !== bot.id) {
        return { x: mate.x + (bot.id % 2 === 0 ? 75 : -75), y: mate.y };
      }
    }
    return { x: enemyFlag.x, y: enemyFlag.y };
  }

  // ============================================================ combat move
  private preferredRange(bot: Stickman): [number, number] {
    if (bot.weapon.def.id === 'flamer') return [75, 460];
    if (bot.weapon.def.id === 'gl') return [220, 560];
    if (bot.weapon.def.id === 'rpg') return [280, 720];
    if (bot.gunGame || bot.mirrorWeapon !== null) {
      const k = bot.weapon.def.kind;
      if (k === 'knife') return [0, 42];
      if (k === 'sniper') return [420, 860];
      if (k === 'shotgun') return [70, 220];
      if (k === 'smg' || k === 'pistol') return [130, 340];
      return [220, 480];
    }

    let minR = 220;
    let maxR = 500;
    switch (bot.kit.id) {
      case 'sniper':
        minR = 460;
        maxR = 900;
        break;
      case 'marksman':
        minR = 320;
        maxR = 700;
        break;
      case 'heavy':
        minR = 200;
        maxR = 470;
        break;
      case 'breacher':
        minR = 85;
        maxR = 255;
        break;
      case 'flanker':
      case 'recon':
        minR = 150;
        maxR = 365;
        break;
    }

    if (this.personality === 'aggressive' || this.personality === 'crazy') {
      minR *= 0.72;
      maxR *= 0.78;
    } else if (this.personality === 'camper') {
      minR *= 1.18;
      maxR *= 1.2;
    } else if (this.personality === 'shadow') {
      minR *= 0.85;
      maxR *= 0.88;
    }
    return [minR, maxR];
  }

  private moveEngage(bot: Stickman, map: GameMap, target: Stickman, dist: number, dt: number, cmd: PlayerCommand): void {
    const [minR, maxR] = this.preferredRange(bot);
    const dx = target.x - bot.x;
    const dy = target.y - bot.y;

    // Evasive dodge roll when taking active gunfire (almost never on EASY, crisp on HARD)
    if (this.hurtTimer > 1.2 && bot.rollCd <= 0 && bot.grounded && !bot.onLadder && bot.onWall === 0) {
      const rollDir = dist < 240 ? -Math.sign(dx || 1) : this.strafeDir;
      if (this.isSafeStep(map, bot.x + rollDir * 115, bot.y) && Math.random() < this.tuning.gunfireRollChance) {
        cmd.moveX = rollDir;
        cmd.roll = true;
        return;
      }
    }

    // HARD punishes reloading enemies immediately by pressing forward
    const punishReload = this.tuning.punishReloading && target.weapon.reloading && dist > 110 && dist < 520;
    const rushWounded = (this.personality === 'aggressive' || this.personality === 'crazy') && target.hp < 50 && dist > 110;
    if (punishReload || rushWounded || dist > maxR + 130 || (Math.abs(dy) > 180 && dist > maxR * 0.85)) {
      this.navigateTo(bot, map, target.x, target.y, dt, cmd);
      return;
    }

    this.strafeT -= dt;
    if (this.strafeT <= 0) {
      this.strafeT = rand(0.35, 0.95) / Math.max(0.25, this.profile.strafeFreq);
      this.strafeDir = Math.random() < 0.5 ? -1 : 1;
    }

    // Kit spacing discipline: HARD strictly kites with sniper/dmr & closes gaps with breacher/flamer;
    // EASY walks predictably without smart kiting or micro-strafing.
    let desiredX = 0;
    if (this.difficulty === 'easy') {
      if (dist > maxR + 40) desiredX = Math.sign(dx || 1);
      else if (dist < 75) desiredX = -Math.sign(dx || 1);
      else desiredX = this.strafeT > 0.7 ? this.strafeDir : 0;
    } else if (dist < minR && this.tuning.kitSpacingStrength >= 0.5) {
      desiredX = -Math.sign(dx || 1);
    } else if (dist > maxR) {
      desiredX = Math.sign(dx || 1);
    } else if ((bot.kit.id === 'sniper' || this.personality === 'camper' || this.personality === 'shadow') && bot.grounded && this.hurtTimer <= 0) {
      cmd.down = true;
      desiredX = this.personality === 'shadow' ? this.strafeDir : 0;
    } else {
      desiredX = this.strafeDir;
    }

    if (desiredX !== 0 && bot.grounded && !this.isSafeStep(map, bot.x + desiredX * 48, bot.y)) {
      this.strafeDir = -desiredX;
      desiredX = this.isSafeStep(map, bot.x + this.strafeDir * 48, bot.y) ? this.strafeDir : 0;
    }
    cmd.moveX = desiredX;

    if (desiredX !== 0 && bot.grounded) {
      const blocked = probeWall(bot, desiredX, map.solids, false, 8, 2);
      if (blocked && blocked.kind === 'crate') {
        cmd.jump = true;
        cmd.jumpHeld = true;
      } else {
        const baseJumpRate =
          this.personality === 'crazy' ? 1.8 : this.personality === 'aggressive' || bot.kit.id === 'flanker' ? 0.85 : 0.28;
        const jumpRate = baseJumpRate * this.tuning.jumpShotMult;
        if (Math.random() < dt * jumpRate && dist < 420) {
          cmd.jump = true;
          cmd.jumpHeld = true;
        }
      }
    }
  }

  private findCover(map: GameMap, bot: Stickman, threat: Stickman): CoverSpot | null {
    let best: CoverSpot | null = null;
    let bestScore = Infinity;
    const maxCoverDist = this.personality === 'camper' ? 420 : 320;
    for (const c of map.cover) {
      if ((c.height ?? CROUCH_COVER_HEIGHT) > CROUCH_COVER_HEIGHT + 2) continue;
      if (Math.abs(c.y - bot.y) > 28) continue;
      if (!map.sameSurface(bot.x, c.x, c.y)) continue;
      const threatDir = Math.sign(threat.x - c.x);
      if (threatDir !== 0 && threatDir !== c.side) continue;
      const d = Math.abs(c.x - bot.x);
      if (d > maxCoverDist) continue;
      if (d < bestScore) {
        bestScore = d;
        best = c;
      }
    }
    return best;
  }

  private moveCover(bot: Stickman, map: GameMap, spot: CoverSpot, threat: Stickman, dt: number, cmd: PlayerCommand): void {
    const dx = spot.x - bot.x;
    if (Math.abs(dx) > 12) {
      const dir = Math.sign(dx);
      if (bot.grounded && !this.isSafeStep(map, bot.x + dir * 36, bot.y)) {
        cmd.moveX = 0;
        return;
      }
      cmd.moveX = dir;
      if (
        this.hurtTimer > 0.8 &&
        Math.abs(dx) > 75 &&
        bot.rollCd <= 0 &&
        bot.grounded &&
        Math.random() < this.tuning.gunfireRollChance &&
        this.isSafeStep(map, bot.x + dir * 120, bot.y)
      ) {
        cmd.roll = true;
      }
      const blocked = probeWall(bot, dir, map.solids, false, 8, 2);
      if (blocked && blocked.kind === 'crate' && bot.grounded) {
        cmd.jump = true;
        cmd.jumpHeld = true;
      }
      return;
    }

    // At 36px crouch-peek cover: crouch to shield full hitbox, stand to fire over the rim
    this.peekT -= dt;
    const mustHide = bot.weapon.reloading || bot.hp < 36;
    if (mustHide) {
      this.peeking = false;
      this.wrongPeekSide = false;
      this.peekT = rand(0.35, 0.75);
    } else if (this.peekT <= 0) {
      this.peeking = !this.peeking;
      // Human mistake: briefly peeking out the wrong side of cover on Easy/Normal
      this.wrongPeekSide = this.peeking && Math.random() < this.profile.mistakeRate * 0.65;
      const holdMult = this.personality === 'camper' ? 1.35 : 1.0;
      this.peekT = this.peeking ? rand(0.5, 0.95) * holdMult : rand(0.4, 0.82) * holdMult;
    }

    if (!this.peeking) {
      cmd.down = true;
    } else {
      cmd.down = false;
      if (this.wrongPeekSide) {
        const slipDir = -spot.side;
        if (this.isSafeStep(map, bot.x + slipDir * 36, bot.y)) cmd.moveX = slipDir;
      }
      if (Math.abs(threat.x - bot.x) > 40 && bot.weapon.canReload() && bot.weapon.ammo === 0) {
        cmd.reload = true;
      }
    }
  }

  // ============================================================== active roaming & hotspot seeking
  private moveRoam(world: World, bot: Stickman, map: GameMap, dt: number, cmd: PlayerCommand): void {
    if (this.roamNode < 0 || this.roamNode >= map.nodes.length) {
      this.pickRoamNode(world, bot, map);
    }
    const target = map.nodes[this.roamNode];
    const dist = Math.hypot(target.x - bot.x, target.y - bot.y);

    if (dist < 42) {
      // Only Camper briefly holds a high-ground vantage (2.0-3.2s) while scanning; all other bots immediately keep pushing!
      if (this.personality === 'camper') {
        if (this.campHoldT <= 0) {
          this.campHoldT = rand(2.0, 3.2);
          cmd.down = true;
          return;
        }
        cmd.down = true;
        if (this.campHoldT <= dt * 2) {
          this.pickRoamNode(world, bot, map);
        }
        return;
      }
      this.pickRoamNode(world, bot, map);
    }

    const goal = map.nodes[this.roamNode];
    this.navigateTo(bot, map, goal.x, goal.y, dt, cmd);
  }

  private pickRoamNode(world: World, bot: Stickman, map: GameMap): void {
    // Find nearest alive hostile (bot or player) so bots actively converge on fights instead of wandering empty corners!
    let nearestHostile: Stickman | null = null;
    let bestHostileDist = Infinity;
    for (const o of world.players) {
      if (!o.alive || o.disconnected || !world.hostile(bot, o)) continue;
      const d = Math.hypot(o.x - bot.x, o.y - bot.y);
      if (d < bestHostileDist) {
        bestHostileDist = d;
        nearestHostile = o;
      }
    }

    if (nearestHostile) {
      if (this.personality === 'aggressive' || this.personality === 'crazy' || this.personality === 'demolition') {
        // Push directly toward the enemy's neighborhood!
        const enemyNode = map.nearestNode(nearestHostile.x, nearestHostile.y);
        if (enemyNode !== this.roamNode && Math.hypot(map.nodes[enemyNode].x - bot.x, map.nodes[enemyNode].y - bot.y) > 90) {
          this.roamNode = enemyNode;
          this.path = [];
          return;
        }
      } else if (this.personality === 'camper' || bot.kit.id === 'sniper') {
        // Pick a high-ground vantage within sightline range of the action
        const high = map.nodes.filter(
          (n) =>
            n.y <= 620 &&
            Math.hypot(n.x - bot.x, n.y - bot.y) > 140 &&
            Math.hypot(n.x - nearestHostile!.x, n.y - nearestHostile!.y) < 920,
        );
        if (high.length > 0) {
          this.roamNode = high[Math.floor(Math.random() * high.length)].id;
          this.path = [];
          return;
        }
      } else if (this.personality === 'shadow') {
        // Pick an alternate-elevation flank node near the enemy
        const flank = map.nodes.filter(
          (n) =>
            Math.hypot(n.x - bot.x, n.y - bot.y) > 140 &&
            Math.hypot(n.x - nearestHostile!.x, n.y - nearestHostile!.y) < 650 &&
            Math.abs(n.y - nearestHostile!.y) > 80,
        );
        if (flank.length > 0) {
          this.roamNode = flank[Math.floor(Math.random() * flank.length)].id;
          this.path = [];
          return;
        }
      } else if (Math.random() < 0.72) {
        // Strategic & Scavenger converge toward action ~72% of the time
        const nearAction = map.nodes.filter(
          (n) =>
            Math.hypot(n.x - bot.x, n.y - bot.y) > 130 &&
            Math.hypot(n.x - nearestHostile!.x, n.y - nearestHostile!.y) < 580,
        );
        if (nearAction.length > 0) {
          this.roamNode = nearAction[Math.floor(Math.random() * nearAction.length)].id;
          this.path = [];
          return;
        }
      }
    }

    const candidates = map.nodes.filter((n) => Math.hypot(n.x - bot.x, n.y - bot.y) > 180);
    const list = candidates.length > 0 ? candidates : map.nodes;
    this.roamNode = list[Math.floor(Math.random() * list.length)].id;
    this.path = [];
  }

  private navigateTo(bot: Stickman, map: GameMap, tx: number, ty: number, _dt: number, cmd: PlayerCommand): void {
    if (Math.abs(ty - bot.y) < 28 && map.sameSurface(bot.x, tx, bot.y)) {
      const dx = tx - bot.x;
      if (Math.abs(dx) > 14) {
        const dir = Math.sign(dx);
        cmd.moveX = dir;
        const blocked = probeWall(bot, dir, map.solids, false, 8, 2);
        if (blocked && blocked.kind === 'crate' && bot.grounded) {
          cmd.jump = true;
          cmd.jumpHeld = true;
        }
      }
      return;
    }

    const goalNode = map.nearestNode(tx, ty);
    if (this.repathT <= 0 || this.pathTargetNode !== goalNode || this.path.length === 0) {
      const startNode = map.nearestNode(bot.x, bot.y);
      this.path = map.findPath(startNode, goalNode);
      if (this.path.length === 0 && startNode !== goalNode) {
        this.path = [goalNode];
      }
      this.pathTargetNode = goalNode;
      this.repathT = 0.65;
    }

    while (this.path.length > 0) {
      const wp = map.nodes[this.path[0]];
      const d = Math.hypot(wp.x - bot.x, wp.y - bot.y);
      if (d < 34) {
        this.path.shift();
      } else {
        break;
      }
    }

    if (this.path.length === 0) {
      if (Math.abs(tx - bot.x) > 16) {
        const dir = Math.sign(tx - bot.x);
        if (!bot.grounded || this.isSafeStep(map, bot.x + dir * 36, bot.y)) {
          cmd.moveX = dir;
        }
      }
      return;
    }

    const curNodeId = map.nearestNode(bot.x, bot.y);
    const nextNodeId = this.path[0];
    const next = map.nodes[nextNodeId];
    const edge: NavEdge | undefined = map.edgeBetween(curNodeId, nextNodeId);

    this.followEdge(bot, map, next, edge, cmd);
  }

  private followEdge(bot: Stickman, map: GameMap, next: Vec2, edge: NavEdge | undefined, cmd: PlayerCommand): void {
    const dx = next.x - bot.x;
    const dy = next.y - bot.y;
    const type = edge?.type ?? (dy < -70 ? 'jump' : dy > 70 ? 'drop' : 'walk');

    if (type === 'ladder') {
      if (Math.abs(dx) > 12 && !bot.onLadder) {
        cmd.moveX = Math.sign(dx);
      } else {
        cmd.moveX = Math.abs(dx) > 4 && !bot.onLadder ? Math.sign(dx) * 0.5 : 0;
        if (dy < -8) cmd.up = true;
        else if (dy > 8) {
          cmd.down = true;
          // If standing on a one-way platform above the ladder top, tap drop-through cleanly to enter descending ladder
          if (bot.grounded && bot.ground?.oneWay && !bot.onLadder) {
            cmd.dropDown = true;
          }
        }
      }
      return;
    }

    if (type === 'climb') {
      const wallDir = next.x < map.width / 2 ? -1 : 1;
      if (bot.onWall === wallDir) {
        cmd.moveX = wallDir;
        cmd.up = true;
      } else if (Math.abs(dx) > 18) {
        cmd.moveX = Math.sign(dx);
      } else {
        cmd.moveX = wallDir;
        cmd.up = true;
        if (bot.grounded && this.jumpLockT <= 0) {
          cmd.jump = true;
          cmd.jumpHeld = true;
          this.jumpLockT = 0.2;
        }
      }
      return;
    }

    if (type === 'drop') {
      if (Math.abs(dx) > 22) {
        const dir = Math.sign(dx);
        if (!bot.grounded || this.isSafeStep(map, bot.x + dir * 34, bot.y)) {
          cmd.moveX = dir;
        }
      } else if (bot.grounded && bot.ground?.oneWay) {
        cmd.down = true;
        cmd.dropDown = true;
      } else {
        const dir = Math.sign(dx || (bot.x < map.width / 2 ? 1 : -1));
        if (!bot.grounded || !this.isAboveLavaGap(map, bot.x + dir * 32, bot.y)) {
          cmd.moveX = dir;
        }
      }
      return;
    }

    if (type === 'jump') {
      const dir = Math.sign(dx || 1);
      cmd.moveX = dir;
      if (bot.grounded && this.jumpLockT <= 0) {
        const nearGap = !this.isSafeStep(map, bot.x + dir * 52, bot.y);
        if (nearGap || dy < -36) {
          cmd.jump = true;
          cmd.jumpHeld = true;
          this.jumpLockT = 0.18;
        }
      } else if (!bot.grounded) {
        cmd.jumpHeld = bot.vy < 0;
        if (bot.jumpsUsed < 2 && bot.vy > -60 && (bot.y > next.y - 20 || Math.abs(dx) > 80)) {
          cmd.jump = true;
          cmd.jumpHeld = true;
        }
      }
      return;
    }

    if (Math.abs(dx) > 10) {
      const dir = Math.sign(dx);
      if (bot.grounded && this.isAboveLavaGap(map, bot.x + dir * 38, bot.y)) {
        cmd.moveX = 0;
        return;
      }
      cmd.moveX = dir;
      if (bot.grounded) {
        const blocked = probeWall(bot, dir, map.solids, false, 8, 2);
        if (blocked && blocked.kind === 'crate') {
          cmd.jump = true;
          cmd.jumpHeld = true;
        }
      }
    }
  }

  // ============================================================== lava avoidance (preserved intact)
  private isSafeStep(map: GameMap, x: number, y: number): boolean {
    if (x < 52 || x > map.width - 52) return false;
    return map.sameSurface(x - 4, x + 4, y);
  }

  private isAboveLavaGap(map: GameMap, x: number, y: number): boolean {
    if (!map.hasLava) return false;
    const lv = map.lava;
    if (x <= lv.x - 16 || x >= lv.x + lv.w + 16) return false;
    return !map.sameSurface(x - 4, x + 4, y);
  }

  private hasSurfaceBelow(map: GameMap, x: number, y: number): boolean {
    const lavaY = map.hasLava ? map.lava.y : map.height;
    for (const s of map.solids) {
      if (s.kind === 'crate' || s.kind === 'pillar' || s.kind === 'wall' || s.kind === 'ceiling') continue;
      if (s.y >= y - 6 && s.y < lavaY - 20 && x >= s.x + 6 && x <= s.x + s.w - 6) {
        return true;
      }
    }
    return false;
  }

  private nearestSafeLedgeX(map: GameMap, x: number, y: number): number {
    const lavaY = map.hasLava ? map.lava.y : map.height;
    let bestX = x < map.width / 2 ? 120 : map.width - 120;
    let bestScore = Infinity;
    for (const s of map.solids) {
      if (s.kind === 'crate' || s.kind === 'pillar' || s.kind === 'wall' || s.kind === 'ceiling') continue;
      if (s.y >= lavaY - 40) continue;
      if (s.y < y - 220) continue;
      const clampedX = clamp(x, s.x + 28, s.x + s.w - 28);
      const dx = Math.abs(clampedX - x);
      const dyPenalty = Math.max(0, y - s.y) * 1.4;
      const score = dx + dyPenalty;
      if (score < bestScore) {
        bestScore = score;
        bestX = clampedX;
      }
    }
    return bestX;
  }

  private avoidLava(bot: Stickman, map: GameMap, cmd: PlayerCommand): void {
    if (!map.hasLava) return;
    const lv = map.lava;
    const overLavaX = bot.x > lv.x - 16 && bot.x < lv.x + lv.w + 16;

    if (bot.grounded) {
      const moveDir = cmd.moveX !== 0 ? Math.sign(cmd.moveX) : Math.abs(bot.vx) > 90 ? Math.sign(bot.vx) : 0;
      if (moveDir !== 0) {
        const aheadX = bot.x + moveDir * (cmd.roll ? 120 : 44);
        if (this.isAboveLavaGap(map, aheadX, bot.y)) {
          if (cmd.roll) {
            cmd.roll = false;
            cmd.moveX = 0;
          } else if (!cmd.jump) {
            cmd.moveX = Math.abs(bot.vx) > 120 || this.isAboveLavaGap(map, bot.x + moveDir * 22, bot.y) ? -moveDir : 0;
          }
        }
      }
      return;
    }

    if (!bot.onLadder && overLavaX && !this.hasSurfaceBelow(map, bot.x, bot.y)) {
      const safeX = this.nearestSafeLedgeX(map, bot.x, bot.y);
      const steer = Math.sign(safeX - bot.x);
      if (steer !== 0) cmd.moveX = steer;

      if (cmd.down && bot.y > 720) cmd.down = false;

      const fallingTowardPit = bot.y > 900 && bot.vy > 40;
      const belowDeck = bot.y > 985;
      if ((fallingTowardPit || belowDeck) && bot.jumpsUsed < 2) {
        cmd.jump = true;
        cmd.jumpHeld = true;
      } else if (bot.vy < 0) {
        cmd.jumpHeld = true;
      }
    }
  }

  private unstuck(world: World, bot: Stickman, map: GameMap, cmd: PlayerCommand): void {
    this.idleT = 0;
    this.campHoldT = 0;
    if (bot.onWall !== 0) {
      const away = -bot.onWall;
      if (!this.isAboveLavaGap(map, bot.x + away * 60, bot.y)) {
        cmd.jump = true;
        cmd.jumpHeld = true;
        cmd.moveX = away;
      } else {
        cmd.up = true;
      }
    } else if (bot.grounded) {
      const nudgeDir = this.isSafeStep(map, bot.x + this.strafeDir * 56, bot.y)
        ? this.strafeDir
        : this.isSafeStep(map, bot.x - this.strafeDir * 56, bot.y)
          ? -this.strafeDir
          : 0;
      if (nudgeDir !== 0) {
        cmd.moveX = nudgeDir;
        if (!this.isAboveLavaGap(map, bot.x + nudgeDir * 44, bot.y)) {
          cmd.jump = true;
          cmd.jumpHeld = true;
        }
      }
    }
    this.strafeDir = -this.strafeDir;
    this.path = [];
    this.repathT = 0;
    this.pickRoamNode(world, bot, map);
  }

  // ========================================================== aiming & fire
  private updateAimAndFire(
    world: World,
    bot: Stickman,
    target: Stickman | null,
    dist: number,
    dt: number,
    cmd: PlayerCommand,
  ): void {
    // Immediate ballistic aim overrides for queued frag or smoke grenades
    if (this.pendingFragAim) {
      cmd.aimX = this.pendingFragAim.x;
      cmd.aimY = this.pendingFragAim.y;
      return;
    }
    if (this.pendingSmokeAim && (this.pendingSmokeT > 0 || bot.slot === 4)) {
      this.aimX = this.pendingSmokeAim.x;
      this.aimY = this.pendingSmokeAim.y;
      cmd.aimX = this.aimX;
      cmd.aimY = this.aimY;
      return;
    }

    let goalX = bot.x + (cmd.moveX || bot.facing) * 240;
    let goalY = bot.y - 38;
    const t = this.tuning;
    let targetAirOrRolling = false;

    if (target) {
      const targetSpeed = Math.abs(target.vx);
      targetAirOrRolling = !target.grounded || target.rolling;
      const isPrecisionWeapon =
        bot.weapon.def.id === 'sniper' ||
        bot.weapon.def.id === 'dmr' ||
        bot.weapon.def.id === 'revolver' ||
        bot.weapon.def.id === 'deagle';

      if (this.aimDecisionT <= 0) {
        this.aimDecisionT = rand(0.35, 0.82);
        const stillBonus = this.difficulty === 'normal' && targetSpeed < 45 ? 0.08 : 0;
        const weaponHeadBonus = isPrecisionWeapon ? t.precisionHeadBonus : 0;
        this.aimHead = Math.random() < this.profile.headshotRate + weaponHeadBonus + stillBonus;
      }

      const projSpeed = bot.weapon.def.id === 'knife' ? 1180 : bot.weapon.def.speed || 2500;
      const leadT =
        t.leadFactor > 0
          ? clamp((dist / projSpeed) * t.leadFactor, 0, t.maxLeadSec)
          : 0;
      const hd = target.head();
      const sh = bot.shoulder();
      const center = target.center();
      const centerClear = this.hasSight(world, sh.x, sh.y, center.x, center.y);
      // On EASY, never deliberately lock onto heads unless the body is completely hidden
      const useHead = Boolean(hd && ((this.aimHead && !targetAirOrRolling) || (!centerClear && this.difficulty !== 'easy')));

      const baseX = (useHead && hd ? hd.x : target.x) + target.vx * leadT;
      let baseY = (useHead && hd ? hd.y : target.y - target.h * 0.58) + target.vy * leadT * (this.difficulty === 'hard' ? 0.65 : 0.35);

      // Slight arcing lift when firing GL at distance
      if (bot.weapon.def.id === 'gl') {
        baseY -= clamp(dist * (this.difficulty === 'hard' ? 0.16 : 0.12), 10, 92);
      }

      const distScale = clamp(dist / 400, this.difficulty === 'easy' ? 0.72 : 0.45, 2.2);
      const motionMult = targetAirOrRolling || targetSpeed > 220 ? t.movingTargetJitterMult : 1.0;
      // Extra beginner-protection sway on one-tap / heavy precision guns on EASY so beginners aren't randomly deleted
      const easyPrecisionGuard =
        this.difficulty === 'easy' && (isPrecisionWeapon || bot.weapon.def.id === 'lmg') ? 1.32 : 1.0;
      const crouchScale = bot.crouching ? (this.difficulty === 'easy' ? 0.92 : 0.65) : 1.0;
      const jitter = this.profile.aimJitter * distScale * motionMult * easyPrecisionGuard * crouchScale;

      goalX = baseX + Math.sin(this.swayPhase * 1.3) * jitter + this.overflickX;
      goalY = baseY + Math.cos(this.swayPhase * 1.9 + 1.1) * jitter * 0.88 + this.overflickY;

      // HARD uses real Soft ADS (same mechanic as players!) at mid/long range for tighter spread & burst control
      if (t.useAds && bot.canAds() && dist > 230 && this.reactionT <= 0.08) {
        cmd.ads = true;
      }
    } else if (this.worldShootTarget) {
      goalX = this.worldShootTarget.x;
      goalY = this.worldShootTarget.y;
    } else if (this.lastKnownPos) {
      goalX = this.lastKnownPos.x;
      goalY = this.lastKnownPos.y;
    }

    const baseTrack = target ? this.profile.trackRate : this.worldShootTarget ? this.profile.trackRate * 0.9 : 5.5;
    const trackRate = target && targetAirOrRolling ? baseTrack * t.airTrackMult : baseTrack;
    const k = 1 - Math.exp(-dt * trackRate);
    this.aimX += (goalX - this.aimX) * k;
    this.aimY += (goalY - this.aimY) * k;
    cmd.aimX = this.aimX;
    cmd.aimY = this.aimY;

    if (bot.rolling || bot.isHoldingGrenade) return;

    // Non-combat shooting: pop airdrop balloons and break wooden loot crates (strictly non-Gun Game)
    if (!target && this.worldShootTarget && world.mode !== 'gungame' && world.mode !== 'mirror') {
      const sh = bot.shoulder();
      const wt = this.worldShootTarget;
      const desiredAng = Math.atan2(wt.y - sh.y, wt.x - sh.x);
      const curAng = Math.atan2(this.aimY - sh.y, this.aimX - sh.x);
      let angErr = Math.abs(desiredAng - curAng);
      if (angErr > Math.PI) angErr = Math.PI * 2 - angErr;
      if (angErr < 0.14 && !bot.weapon.isMelee && !bot.weapon.reloading && bot.weapon.ammo > 0) {
        if (bot.weapon.def.auto) {
          cmd.fire = true;
          cmd.firePressed = true;
        } else if (this.semiCd <= 0) {
          cmd.fire = true;
          cmd.firePressed = true;
          this.semiCd = bot.weapon.def.interval + 0.12;
        }
      }
      return;
    }

    // Combat firing
    if (!target || this.reactionT > 0) return;
    if (this.state === 'cover' && !this.peeking) return;

    const sh = bot.shoulder();
    const hd = target.head();
    const targetPt = this.hasSight(world, sh.x, sh.y, target.center().x, target.center().y)
      ? target.center()
      : hd
        ? { x: hd.x, y: hd.y }
        : target.center();

    const desiredAng = Math.atan2(targetPt.y - sh.y, targetPt.x - sh.x);
    const curAng = Math.atan2(this.aimY - sh.y, this.aimX - sh.x);
    let angErr = Math.abs(desiredAng - curAng);
    if (angErr > Math.PI) angErr = Math.PI * 2 - angErr;

    const w = bot.weapon;
    const def = w.def;

    if (w.isMelee) {
      if (dist <= def.range + 6) {
        cmd.fire = true;
        cmd.firePressed = true;
      }
      return;
    }

    if (dist > def.range * 0.94) return;
    if (def.kind === 'shotgun' && dist > (this.difficulty === 'easy' ? 320 : 460)) return;

    if (!this.hasSight(world, sh.x, sh.y, targetPt.x, targetPt.y)) return;

    // EASY fires slightly loosely even when aim is still off-target (misses naturally); HARD waits until aim is razor-locked
    const baseTol =
      def.id === 'sniper' ? 0.075 : def.kind === 'shotgun' || def.id === 'flamer' ? 0.24 : 0.16;
    const tolerance = this.difficulty === 'easy' ? baseTol * 1.65 : this.difficulty === 'hard' ? baseTol * 0.88 : baseTol;
    if (angErr > tolerance) return;

    if (def.auto) {
      // On EASY, closeSprayDist = 0 so auto weapons & flamethrower ALWAYS burst with generous breathing pauses!
      const allowContinuous =
        t.closeSprayDist > 0 && ((def.id === 'flamer' && this.difficulty !== 'easy') || dist <= t.closeSprayDist);
      if (allowContinuous) {
        cmd.fire = true;
        cmd.firePressed = true;
      } else {
        if (this.burstPauseT > 0) return;
        if (this.burstT <= 0) {
          this.burstT = rand(t.burstMin, t.burstMax) * (def.id === 'flamer' ? 1.25 : 1.0);
        }
        cmd.fire = true;
        cmd.firePressed = true;
        if (this.burstT <= dt * 1.5) {
          this.burstPauseT = rand(t.burstPauseMin, t.burstPauseMax);
        }
      }
    } else if (this.semiCd <= 0) {
      cmd.fire = true;
      cmd.firePressed = true;
      const precisionSlowdown =
        this.difficulty === 'easy' &&
        (def.id === 'sniper' || def.id === 'dmr' || def.id === 'deagle' || def.id === 'revolver' || def.kind === 'shotgun')
          ? 1.55
          : def.id === 'sniper'
            ? 1.2
            : 1.0;
      const extra = rand(t.semiExtraMin, t.semiExtraMax) * precisionSlowdown;
      this.semiCd = def.interval + extra;
    }
  }
}

// Re-export GRENADE_THROW_SPEED reference check not needed externally; keep clean unused-free imports
void GRENADE_THROW_SPEED;
