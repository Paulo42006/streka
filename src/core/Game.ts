import { BotChatManager } from '../ai/BotChat';
import { BotController, createShuffledPersonalities } from '../ai/BotController';
import { Announcer } from '../audio/Announcer';
import { BunkerEditorController } from '../bunker/BunkerEditorController';
import { BunkerHUD } from '../bunker/BunkerHUD';
import { BunkerScene } from '../bunker/BunkerScene';
import type { BunkerEnterRequest } from '../bunker/bunkerTypes';
import { KITS, getKit } from '../data/kits';
import type { AchievementDef, AchievementMetric } from '../data/achievements';
import { type MissionMetric } from '../data/missions';
import { BOT_NAMES, randomSkin } from '../data/skins';
import { Profile } from '../data/storage';
import { ParticleSystem } from '../entities/Particle';
import { Ragdoll } from '../entities/Ragdoll';
import { computePose, drawNameTag, drawStickman, drawStickmanGhost, type Stickman } from '../entities/Stickman';
import { MIRROR_WEAPON_POOL, WEAPONS, isValidMirrorWeapon, pickMirrorWeaponOptions } from '../entities/Weapon';
import {
  GRENADE_THROW_SPEED,
  TURRET_HEAD_Y_OFF,
  drawAirdropCrate,
  drawBreakableCrate,
  drawFlagBase,
  drawGrenade,
  drawNukeBomb,
  drawPickup,
  drawSentryTurret,
  drawSmokeCloud,
  drawThrownKnife,
  drawWorldFlag,
} from '../entities/WorldObjects';
import { createMap } from '../maps/ExtraMaps';
import { CROUCH_COVER_HEIGHT, CROUCH_COVER_WIDTH, CTF_MAPS, MAP_LIST, PLAYABLE_MAPS, type GameMap } from '../maps/MapBase';
import { EntityInterpBuffer } from '../network/EntityInterp';
import { BunkerNetClient } from '../network/BunkerNetClient';
import {
  NetworkClient,
  type MatchRosterEntry,
  type NetWorldSnapshot,
  type OnlineMember,
  type OnlineRoom,
} from '../network/NetworkClient';
import { SessionTracker } from '../services/analytics';
import { AchievementToast, evaluateAchievements, recordAchievementMetric } from '../services/achievements';
import { flushCloudProfileSync, syncCareerStatsToCloud } from '../services/supabase';
import { AdminPanel } from '../ui/AdminPanel';
import { AdminBroadcastBanner } from '../ui/BroadcastBanner';
import { BunkerPreviewModal } from '../ui/BunkerPreviewModal';
import { Chat } from '../ui/Chat';
import { HUD, type CoinBreakdown, type HudPlayerClickInfo } from '../ui/HUD';
import { InboxModal } from '../ui/InboxModal';
import { Menu } from '../ui/Menu';
import { ProfileModal } from '../ui/ProfileModal';
import { AudioSys } from './Audio';
import { BestKillReplay } from './BestKillReplay';
import { Camera } from './Camera';
import { GamepadManager } from './GamepadInput';
import { Input, isEditableTarget } from './Input';
import { PerfGovernor, resolveEffectiveDpr } from './PerfGovernor';
import { pointInSolid, raycast } from './Physics';
import { clamp, emptyCommand, pick, type BotDifficulty, type GameEvent, type KitId, type MapId, type PlayableMapId, type PlayerCommand, type TeamId, type WeaponId } from './types';
import { World } from './World';

type AppState = 'menu' | 'playing' | 'paused' | 'bunker';
type NetRole = 'offline' | 'host' | 'client';

const FIXED_DT = 1 / 60;
/** Host snapshot broadcast rate (30 Hz ≈ 33.3 ms) — crisp over WebRTC P2P while matching server relay cap. */
const HOST_SNAPSHOT_HZ = 30;
/** Max upstream non-host continuous input send rate when aim/held keys are changing. */
const CLIENT_INPUT_HZ = 45;
/**
 * Skill-based Strekas & XP economy (crates cost 150 Strekas):
 * - Time played: 1 Streka per 30 full active seconds (capped at 4 Strekas for 120s); 0 for spectators.
 * - Combat kills & headshots drive the bulk of earnings; positive K/D (>= 3 kills) grants a tiered bonus.
 * - Win bonus is modest and strictly requires a valid match (>= 2 fighters & >= 15s active play).
 * - Solo bot-only matches use 50% combat/K/D rate and 0 win Strekas to prevent bot-farm exploits.
 */
const COIN_KILL = 10;
const COIN_HS = 6;
const COIN_WIN_PVP = 12;
const COIN_TIME_PER_30S = 1;
const COIN_TIME_MAX = 4;
const BOT_ONLY_MULT = 0.5;
const MIN_VALID_MATCH_SEC = 15;
const BOT_DIFF_REWARD_MULT: Record<BotDifficulty, number> = {
  easy: 0.5,
  normal: 1.0,
  hard: 1.35,
};

const XP_MATCH_COMPLETE = 80;
const XP_KILL = 35;
const XP_HS = 25;
const XP_MULTIKILL = 40;
const XP_PICKUP = 15;
const XP_WIN = 120;
const XP_TIME_PER_30S = 10;

const POST_MATCH_VOTE_SEC = 15;

/**
 * Top-level game runner: owns the canvas, fixed-timestep loop, FX/ragdolls,
 * audio, menu, HUD, and bot controllers.
 */
interface HostRemoteQueue {
  queue: PlayerCommand[];
  lastCmd: PlayerCommand;
  pendingEdges: PlayerCommand;
  lastReceivedSeq: number;
  lastProcessedSeq: number;
  creditTicks: number;
}

function mergeCommandEdges(dst: PlayerCommand, src: PlayerCommand): void {
  dst.jump = dst.jump || src.jump;
  dst.dropDown = dst.dropDown || src.dropDown;
  dst.upPressed = dst.upPressed || src.upPressed;
  dst.roll = dst.roll || src.roll;
  dst.firePressed = dst.firePressed || src.firePressed;
  dst.cancelGadget = dst.cancelGadget || src.cancelGadget;
  dst.reload = dst.reload || src.reload;
  dst.throwKnife = dst.throwKnife || src.throwKnife;
  dst.throwGrenade = dst.throwGrenade || src.throwGrenade;
  dst.dropWeapon = dst.dropWeapon || src.dropWeapon;
  dst.deployTurret = dst.deployTurret || src.deployTurret;
  dst.callNuke = dst.callNuke || src.callNuke;
  if (src.switchSlot >= 0) dst.switchSlot = src.switchSlot;
  if (src.clientNonce && src.clientNonce > 0) dst.clientNonce = src.clientNonce;
}

function stripCommandEdges(c: PlayerCommand): PlayerCommand {
  return {
    ...c,
    clientNonce: undefined,
    jump: false,
    dropDown: false,
    upPressed: false,
    roll: false,
    firePressed: false,
    cancelGadget: false,
    reload: false,
    switchSlot: -1,
    throwKnife: false,
    throwGrenade: false,
    dropWeapon: false,
    deployTurret: false,
    callNuke: false,
  };
}

export class Game {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private cssW = 1280;
  private cssH = 720;

  private audio = new AudioSys();
  private announcer = new Announcer();
  private profile = new Profile();
  private net = new NetworkClient();
  private netRole: NetRole = 'offline';
  private socketToPlayerId = new Map<string, number>();
  private playerLevels = new Map<number, number>();
  private remoteQueues = new Map<number, HostRemoteQueue>();
  private netSnapTimer = 0;
  private netInputTimer = 0;
  private netIdleTimer = 0;
  private clientInputSeq = 0;
  private clientActionNonce = 0;
  private lastSentCmd: PlayerCommand | null = null;
  private clientEdges: PlayerCommand = emptyCommand();
  private clientFirstSnap = true;
  private lastClientSnapTime = -1;
  private remoteInterp = new EntityInterpBuffer();
  private bgWorker: Worker | null = null;
  private bgTimerActive = false;
  private input: Input;
  private gamepad = new GamepadManager();
  private gpTabHeld = false;
  private mobileCompact = false;
  private portraitDismissed = false;
  private rotateOverlayEl: HTMLDivElement;
  private camera = new Camera();
  private map: GameMap;
  private particles: ParticleSystem;
  private ragdolls: Ragdoll[] = [];
  private hud: HUD;
  private potg: BestKillReplay;
  private perf: PerfGovernor;
  private lastRawDt = FIXED_DT;
  private menuRenderAcc = 0;
  private lastChX = -9999;
  private lastChY = -9999;
  private cmdScratch = new Map<number, PlayerCommand>();
  private panVolScratch = { vol: 0, pan: 0 };
  private hudInputState = {
    gamepadConnected: false,
    inputMode: 'kbm' as 'kbm' | 'gamepad',
    glyphs: null as unknown as GamepadManager['glyphs'],
    compactMobile: false,
  };
  private menu: Menu;
  private profileModal: ProfileModal;
  private bunkerPreviewModal: BunkerPreviewModal;
  private bunkerScene: BunkerScene;
  private bunkerEditor: BunkerEditorController;
  private bunkerHud: BunkerHUD;
  private bunkerNet: BunkerNetClient;
  private bunkerUnlockedAchIds: string[] = [];
  private inboxModal: InboxModal;
  private achToast: AchievementToast;
  private adminPanel: AdminPanel;
  private broadcastBanner: AdminBroadcastBanner;
  private tracker: SessionTracker;
  private telemetryTimer = 0;
  private soloBridged = false;
  private activeRoster: MatchRosterEntry[] = [];
  private pendingMovedBanner = '';
  private chat: Chat;
  private pickupXp = 0;
  private matchMultiKills = 0;
  private activePlaySec = 0;
  private matchBotDifficulty: BotDifficulty = 'normal';
  private matchNukes = 0;
  private flushedKills = 0;
  private flushedDeaths = 0;
  private flushedHeadshots = 0;
  private flushedNukes = 0;
  private flushedTimeSec = 0;
  private flushedKitPlay = false;
  private statCheckpointTimer = 0;
  private matchKitUsed: KitId = 'assault';
  private dropHintT = 7;
  private isSpectating = false;
  private isGhostSpectating = false;

  private world: World;
  private bots: BotController[] = [];
  private botChat = new BotChatManager();
  private botMultiKill = new Map<number, { count: number; at: number }>();
  private localId = -1;
  private state: AppState = 'menu';
  private endedHandled = false;
  /** Wall-clock UTC epoch ms when the next match launches after the 15s map vote (tab-throttle proof). */
  private nextMatchAt = 0;
  private mapVoteActive = false;
  private mapVotes = new Map<string, MapId>();
  private mapVoteCounts: Partial<Record<MapId, number>> = {};
  private localMapVote: MapId | null = null;
  private mapVoteTotalVoters = 1;
  private mapVoteWinning: PlayableMapId | null = null;
  private weaponVoteOptions: WeaponId[] = [];
  private weaponVotes = new Map<string, WeaponId>();
  private weaponVoteCounts: Partial<Record<WeaponId, number>> = {};
  private localWeaponVote: WeaponId | null = null;
  private weaponVoteWinning: WeaponId | null = null;
  private matchIntroAnnounced = false;
  private fightAnnounced = false;
  private lastCountdownBeep = 0;
  private announced30s = false;
  private announced10s = false;
  private matchFirstBloodDone = false;
  private localMultiKillCount = 0;
  private localMultiKillAt = -99;
  private localKillStreak = 0;
  private playerStreaks = new Map<number, number>();
  private lastFlagCueKey = '';
  private lastFlagCueAt = -99;
  private hitstop = 0;
  private renderDirty = true;

  private lastTime = 0;
  private acc = 0;
  private raf = 0;
  private round = 1;

  // Always-visible smoothed FPS + workMs counter (~3 updates/sec, dirty-checked)
  private fpsEl: HTMLDivElement;
  private fpsAccum = 0;
  private fpsFrames = 0;
  private lastFpsText = '';

  // Death camera spectating & hold-Tab scoreboard
  private spectateId = -1;
  private tabHeld = false;
  private tabUpdateT = 0;
  private beforeUnloadAttached = false;
  private keyboardLocked = false;

  private readonly onBeforeUnload = (e: BeforeUnloadEvent): void => {
    if (this.state === 'playing' || this.state === 'paused') {
      e.preventDefault();
      e.returnValue = '';
    }
  };

  private readonly onFullscreenChange = (): void => {
    this.syncKeyboardLock();
  };

  // Zero-lag GPU-composited DOM crosshair
  private chEl: HTMLDivElement;
  private chHitEl: SVGSVGElement;
  private chActive = false;
  private lastChGap = -1;
  private lastChLocked = false;
  private lastChAssist = false;
  private lastChAds = false;
  private lastChPeak = false;
  private lastChHitAlpha = -1;
  private lastChHitRed = false;

  constructor(canvas: HTMLCanvasElement, overlay: HTMLElement) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false })!;
    this.map = createMap(this.profile.data.map ?? 'industrial');
    this.perf = new PerfGovernor(this.profile.data.graphics);
    this.perf.mountDevOverlay(overlay);
    this.camera.shakeEnabled = this.profile.data.graphics.cameraShake;
    this.particles = new ParticleSystem(this.map.solids, this.map.width, this.map.height);
    this.particles.applyBudget(this.perf.budget);
    this.syncAudioSettings();
    this.announcer.preload();

    this.input = new Input(canvas);
    this.input.onKbmActivity = () => {
      this.gamepad.notifyKbmActivity();
    };
    this.input.onEscape = () => {
      if (this.inboxModal?.isOpen) {
        this.inboxModal.close();
        return;
      }
      if (this.bunkerPreviewModal?.isOpen) {
        this.bunkerPreviewModal.close();
        return;
      }
      if (this.profileModal?.isOpen) {
        this.profileModal.close();
        return;
      }
      if (this.adminPanel?.isOpen) {
        this.adminPanel.close();
        return;
      }
      if (this.potg?.active) {
        this.potg.trySkip();
        return;
      }
      if (this.state === 'bunker') {
        const snap = this.bunkerScene.getHudSnapshot();
        if (snap.inspecting) {
          this.bunkerScene.closeInspect();
          return;
        }
        if (this.bunkerEditor.editing) {
          if (this.bunkerEditor.handleKeyDown('Escape')) {
            this.syncBunkerEditorToScene();
            return;
          }
          this.bunkerEditor.setEditing(false);
          this.syncBunkerEditorToScene();
          return;
        }
        return;
      }
      if (this.state === 'playing' && this.world.match.phase !== 'ended') this.pause();
      else if (this.state === 'paused') this.resume();
    };

    // Dismissible mobile portrait -> rotate-to-landscape overlay (never shown on desktop)
    this.rotateOverlayEl = document.createElement('div');
    this.rotateOverlayEl.className = 'rotate-landscape-overlay';
    this.rotateOverlayEl.innerHTML = `
      <div class="rotate-card" role="dialog" aria-label="Rotate to Landscape">
        <div class="rotate-icon" aria-hidden="true">
          <svg viewBox="0 0 64 64" width="54" height="54" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
            <rect x="20" y="8" width="24" height="44" rx="4" />
            <circle cx="32" cy="46" r="1.8" fill="currentColor" stroke="none" />
            <path d="M50 18a20 20 0 0 1 4 22" stroke="#f5b942" />
            <polyline points="50,36 54,40 58,36" stroke="#f5b942" />
          </svg>
        </div>
        <div class="rotate-title">ROTATE TO LANDSCAPE</div>
        <div class="rotate-sub">Turn your device sideways for the best widescreen arena view with your controller.</div>
        <button type="button" class="rotate-dismiss-btn" data-act="dismiss-rotate">Continue in Portrait</button>
      </div>
    `;
    this.rotateOverlayEl.querySelector('[data-act="dismiss-rotate"]')?.addEventListener('click', () => {
      this.portraitDismissed = true;
      this.rotateOverlayEl.classList.remove('active');
    });
    overlay.appendChild(this.rotateOverlayEl);

    this.hud = new HUD(overlay);
    this.potg = new BestKillReplay(overlay);
    this.broadcastBanner = new AdminBroadcastBanner();
    this.hud.onNukeClick = () => {
      this.audio.unlock();
      this.input.requestHudNuke();
    };
    this.hud.onSpectateBack = () => {
      this.audio.unlock();
      this.toLobby();
    };
    this.hud.onPlayerClick = (info) => {
      this.openMatchPlayerProfile(info);
    };
    this.potg.onKillerClick = (meta) => {
      this.openMatchPlayerProfile({
        playerId: meta.killerId,
        name: meta.killerName,
        isBot: meta.killerIsBot,
        isAdmin: meta.killerIsAdmin,
      });
    };
    this.chat = new Chat(overlay, {
      getPlayerName: () => this.profile.data.name || 'Player_1',
      getPlayerLevel: () => this.profile.level,
      isPlayerAdmin: () => this.menu.isAdmin(),
      onTypingChange: () => {
        this.syncInteractiveUiState();
      },
      onAuthorClick: (msg) => {
        this.openMatchPlayerProfile({
          name: msg.author,
          isBot: msg.isBot,
          level: msg.level,
          isAdmin: msg.isAdmin,
        });
      },
      onSend: (msg) => {
        if (this.net.inRoom) {
          this.net.sendChat(msg);
          return true; // Server broadcasts to everyone including sender
        }
        return false;
      },
    });
    this.menu = new Menu(overlay, this.profile, this.net, {
      onPlay: () => this.startMatch(true),
      onStartOnline: () => this.startOnlineAsHost(true),
      onToggleMute: () => {
        this.audio.unlock();
        this.profile.data.muted = !this.profile.data.muted;
        this.syncAudioSettings();
        return this.profile.data.muted;
      },
      onAudioSettingsChange: () => {
        this.audio.unlock();
        this.syncAudioSettings();
      },
      onPerfModeChange: () => {
        const resChanged = this.perf.setGraphics(this.profile.data.graphics);
        this.camera.shakeEnabled = this.profile.data.graphics.cameraShake;
        this.applyPerfBudget(resChanged);
      },
      onAnnouncerPreview: () => {
        this.audio.unlock();
        this.syncAudioSettings();
        this.announcer.preview();
      },
      onUiSound: () => {
        this.audio.unlock();
        this.audio.ui();
      },
      onCoinSound: () => {
        this.audio.unlock();
        this.audio.coin();
      },
      onRouletteTick: (progress) => {
        this.audio.unlock();
        this.audio.rouletteTick(progress);
      },
      onCrateReveal: (rarity) => {
        this.audio.unlock();
        this.audio.crateReveal(rarity === 'mythic' ? 'legendary' : rarity);
      },
      onOpenAdmin: () => {
        this.adminPanel.open();
      },
      onOpenInbox: () => {
        this.inboxModal.open();
      },
      onIdentityChanged: () => {
        this.tracker.onIdentityChanged();
        if (!this.menu.isAdmin() && this.adminPanel.isOpen) {
          this.adminPanel.close();
        }
        // Silently sync retroactive achievements from hydrated career stats without login popup spam
        evaluateAchievements(this.profile);
        void this.inboxModal.refreshUnreadCount();
      },
      onOpenPlayerProfile: (target) => {
        this.profileModal.open(target);
      },
    });

    this.achToast = new AchievementToast();

    this.inboxModal = new InboxModal(overlay, {
      profile: this.profile,
      getAccessToken: () => this.menu.getFreshAccessToken(),
      onUiSound: () => {
        this.audio.unlock();
        this.audio.ui();
      },
      onCoinSound: () => {
        this.audio.unlock();
        this.audio.coin();
      },
      onUnreadChanged: (count) => {
        this.menu.setInboxUnreadCount(count);
      },
      onBalanceChanged: () => {
        this.menu.refresh();
      },
      onGiftClaimed: () => {
        this.advanceAchievement('gifts_claimed', 1);
      },
      onUpdatesRead: () => {
        this.advanceAchievement('updates_read', 1);
      },
      onOpenChange: () => {
        this.syncInteractiveUiState();
      },
    });

    this.bunkerEditor = new BunkerEditorController();

    this.bunkerNet = new BunkerNetClient(() => this.net.getRawSocket());

    this.bunkerScene = new BunkerScene({
      profile: this.profile,
      audio: this.audio,
      getViewport: () => ({ cssW: this.cssW, cssH: this.cssH }),
      onLocalStateSync: (pkt) => {
        this.bunkerNet.sendState({
          x: pkt.x,
          y: pkt.y,
          vx: pkt.vx,
          vy: pkt.vy,
          aim: pkt.aim,
          facing: pkt.facing,
          floor: pkt.floor,
          crouching: pkt.crouching,
          grounded: pkt.grounded,
          rollT: pkt.rollT,
          onWall: pkt.onWall,
          onLadder: pkt.onLadder,
          elevatorY: pkt.elevatorY,
          weaponId: pkt.weaponId,
          hp: pkt.hp,
          alive: pkt.alive,
          sparring: pkt.sparring,
        });
      },
      onLocalShot: (pkt) => {
        this.bunkerNet.sendShot({
          floor: pkt.floor,
          x: pkt.x,
          y: pkt.y,
          angle: pkt.angle,
          weaponId: pkt.weaponId,
        });
      },
      onSparHit: (pkt) => {
        this.bunkerNet.sendSparHit(pkt);
      },
      onExitRequested: () => {
        this.exitBunker();
      },
    });

    this.bunkerNet.setHandlers({
      onVisitorJoined: (visitor) => {
        this.bunkerScene.onVisitorJoined(visitor);
      },
      onVisitorLeft: (socketId) => {
        this.bunkerScene.onVisitorLeft(socketId);
      },
      onRemoteState: (state) => {
        this.bunkerScene.onRemoteState(state);
      },
      onRemoteShot: (shot) => {
        this.bunkerScene.onRemoteShot(shot);
      },
      onSparStateChanged: (socketId, sparring) => {
        this.bunkerScene.onRemoteSparState(socketId, sparring);
      },
      onSparDamaged: (evt) => {
        this.bunkerScene.onRemoteSparDamaged(evt);
      },
      onLayoutUpdated: (_ownerUserId, bunker) => {
        this.bunkerScene.applyLayoutUpdate(bunker);
        if (!this.bunkerEditor.dirty) {
          this.bunkerEditor.loadFromBunker(
            bunker,
            this.bunkerScene.getHudSnapshot().isOwner,
            this.bunkerUnlockedAchIds,
            this.bunkerScene.getHudSnapshot().ownerLevel,
          );
          this.syncBunkerEditorToScene();
        }
      },
    });

    this.bunkerHud = new BunkerHUD(overlay, {
      editor: this.bunkerEditor,
      onSwitchFloor: (floor) => {
        this.bunkerScene.requestElevatorFloor(floor);
      },
      onCallElevator: () => {
        this.bunkerScene.callElevatorToCurrentFloor();
      },
      onToggleSparring: (enabled) => {
        this.bunkerScene.setLocalSparring(enabled);
        void this.bunkerNet.setSparring(enabled);
      },
      onExitBunker: () => {
        this.exitBunker();
      },
      onTriggerInteract: () => {
        this.bunkerScene.triggerInteract();
      },
      onCloseInspect: () => {
        this.bunkerScene.closeInspect();
      },
      onResetRangeStats: () => {
        this.bunkerScene.resetRangeStats();
      },
      onLayoutSaved: (bunker) => {
        this.bunkerScene.applyLayoutUpdate(bunker);
        this.bunkerNet.broadcastLayout(bunker.userId, bunker);
        this.syncBunkerEditorToScene();
        this.bunkerScene.showToast('Bunker layout saved!', 'ok');
      },
      onBalanceChanged: () => {
        this.menu.refresh();
      },
      onUiSound: () => {
        this.audio.unlock();
        this.audio.ui();
      },
      onEditorChanged: () => {
        this.syncBunkerEditorToScene();
      },
    });

    this.bunkerPreviewModal = new BunkerPreviewModal(overlay, {
      profile: this.profile,
      onUiSound: () => {
        this.audio.unlock();
        this.audio.ui();
      },
      onOpenChange: () => {
        this.syncInteractiveUiState();
      },
      onBalanceChanged: () => {
        this.menu.refresh();
      },
      getUnlockedAchievements: () => Object.keys(this.profile.data.unlockedAchievements || {}),
      onEnterBunker: (req) => {
        this.enterBunker(req);
      },
    });

    // Canvas & keyboard listeners for Phase 2 Bunker Build/Edit Mode
    this.canvas.addEventListener('mousedown', (e) => {
      if (this.state !== 'bunker' || !this.bunkerEditor.editing) return;
      const rect = this.canvas.getBoundingClientRect();
      const world = this.bunkerScene.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
      if (this.bunkerEditor.handlePointerDown(world.x, world.y, this.bunkerScene.getCurrentFloor(), e.button)) {
        this.audio.unlock();
        this.audio.ui();
        this.syncBunkerEditorToScene();
      }
    });
    window.addEventListener(
      'mousemove',
      (e) => {
        if (this.state !== 'bunker' || !this.bunkerEditor.editing) return;
        const rect = this.canvas.getBoundingClientRect();
        const world = this.bunkerScene.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
        this.bunkerEditor.handlePointerMove(world.x, world.y, this.bunkerScene.getCurrentFloor());
        this.syncBunkerEditorToScene();
      },
      { passive: true },
    );
    window.addEventListener('mouseup', () => {
      if (this.state !== 'bunker' || !this.bunkerEditor.editing) return;
      this.bunkerEditor.handlePointerUp();
      this.syncBunkerEditorToScene();
    });
    window.addEventListener('keydown', (e) => {
      if (this.state !== 'bunker' || !this.bunkerEditor.editing) return;
      if (isEditableTarget(e.target)) return;
      if (e.code === 'Escape') return; // Handled in Input.onEscape
      if (this.bunkerEditor.handleKeyDown(e.code)) {
        e.preventDefault();
        this.audio.unlock();
        this.audio.ui();
        this.syncBunkerEditorToScene();
      }
    });

    this.profileModal = new ProfileModal(overlay, {
      profile: this.profile,
      net: this.net,
      getFriendships: () => this.menu.getFriendships(),
      isUserOnline: (uid) => this.menu.isUserOnline(uid),
      refreshFriends: () => this.menu.refreshFriends(),
      onUiSound: () => {
        this.audio.unlock();
        this.audio.ui();
      },
      onCoinSound: () => {
        this.audio.unlock();
        this.audio.coin();
      },
      onOpenChange: () => {
        this.syncInteractiveUiState();
      },
      isViewerAdmin: () => this.menu.isAdmin(),
      getAdminAccessToken: () => this.menu.getFreshAccessToken(),
      getAccessToken: () => this.menu.getFreshAccessToken(),
      onGiftSent: ({ amount }) => {
        this.menu.refresh();
        this.advanceAchievement('gifts_sent', 1);
        this.advanceAchievement('strekas_gifted', amount);
        this.advanceAchievement('bunker_social_actions', 1);
        void this.inboxModal.refreshUnreadCount();
      },
      onVisitBunker: (target) => {
        this.bunkerPreviewModal.open(target);
        this.advanceAchievement('bunkers_visited', 1);
        this.advanceAchievement('bunker_social_actions', 1);
      },
    });

    this.net.setInboxHandlers({
      onGiftReceived: ({ gift }) => {
        void this.inboxModal.refreshUnreadCount();
        this.audio.coin();
        const amtStr = Number(gift.amount || 0).toLocaleString();
        const sender = String(gift.senderName || 'Someone');
        if (this.state === 'menu') {
          this.menu.showInboxToast(`🎁 ${sender} sent you +${amtStr} Strekas! Claim it in your Inbox.`);
        } else {
          this.hud.pushCallout('GIFT RECEIVED', `+${amtStr} STREKAS FROM ${sender.toUpperCase()}`, '#f5b942');
        }
      },
      onUpdatePublished: ({ update }) => {
        void this.inboxModal.refreshUnreadCount();
        if (this.state === 'menu') {
          this.menu.showInboxToast(`📰 New Dev Update: ${String(update.title || 'Patch Notes')}`);
        }
      },
    });
    void this.inboxModal.refreshUnreadCount();

    this.tracker = new SessionTracker(this.profile);
    this.tracker.start();

    this.adminPanel = new AdminPanel(overlay, this.profile, this.net, {
      getAccount: () => this.menu.getAccount(),
      getFreshAccessToken: () => this.menu.getFreshAccessToken(),
      rehydrateSelf: () => this.menu.rehydrateAccount(),
      onUiSound: () => {
        this.audio.unlock();
        this.audio.ui();
      },
      onOpenChange: (open) => {
        if (this.state === 'playing' && this.world.match.phase !== 'ended') {
          this.input.enabled = !open && !this.chat.typing;
          this.canvas.classList.toggle('playing', !open);
        }
      },
      onLocalMatchCmd: (cmd) => {
        if (this.state === 'playing' || this.state === 'paused') {
          if (cmd === 'nuke') this.world.adminTriggerNuke();
          else this.world.adminForceEndRound();
          this.consumeEvents();
        }
      },
      onOpenPlayerProfile: (target) => {
        this.profileModal.open(target);
      },
    });

    this.net.setHandlers({
      onRoomUpdate: (room) => this.menu.onRoomUpdated(room),
      onHostMigrated: ({ room, previousHostId, newHostId, newHostName, inMatch }) => {
        this.handleHostMigrated(room, previousHostId, newHostId, newHostName, inMatch);
      },
      onMatchStarted: ({ room, resolvedMap, roster, ghost, mirrorWeapon }) => {
        if (!this.net.isHost) {
          this.startOnlineAsClient(room, resolvedMap, roster, Boolean(ghost), mirrorWeapon);
        }
      },
      onWorldState: (snap) => {
        if (this.netRole === 'client' && (this.state === 'playing' || this.state === 'paused')) {
          this.applyClientSnapshot(snap);
        }
      },
      onWorldEvents: (events) => {
        if (this.netRole === 'client' && (this.state === 'playing' || this.state === 'paused')) {
          for (const e of events) {
            // Skip local shooter's shot & movement events already predicted at 0ms on the non-host client
            if (e.type === 'shot' && e.shooterId === this.localId) continue;
            // Skip echoed bullet wall-impacts for local shots (already triggered by advanceCosmeticProjectiles);
            // keep knife stick impacts since thrown knives are not cosmetically predicted.
            if (e.type === 'impact' && e.weaponId !== 'knife' && e.shooterId === this.localId) continue;
            if (
              (e.type === 'reload' ||
                e.type === 'dryfire' ||
                e.type === 'jump' ||
                e.type === 'wallpush' ||
                e.type === 'roll' ||
                e.type === 'rollend' ||
                e.type === 'land' ||
                e.type === 'slash' ||
                e.type === 'knifethrow' ||
                e.type === 'switch' ||
                e.type === 'jetpack') &&
              e.id === this.localId
            ) {
              continue;
            }
            this.handleEvent(e, true);
          }
        }
      },
      onRemoteInput: (socketId, cmd) => {
        const pid = this.socketToPlayerId.get(socketId);
        if (pid === undefined) return;
        let st = this.remoteQueues.get(pid);
        if (!st) {
          st = {
            queue: [],
            lastCmd: emptyCommand(),
            pendingEdges: emptyCommand(),
            lastReceivedSeq: 0,
            lastProcessedSeq: 0,
            creditTicks: 0,
          };
          this.remoteQueues.set(pid, st);
        }
        // Guard unordered UDP `state` inputs: never let an older out-of-order packet rewind aim/movement,
        // but still salvage any edge flags (e.g. reliable `events` packet retransmitted slightly late).
        if (cmd.seq && st.lastReceivedSeq > 0 && cmd.seq <= st.lastReceivedSeq) {
          mergeCommandEdges(st.pendingEdges, cmd);
          return;
        }
        if (cmd.seq && cmd.seq > st.lastReceivedSeq) {
          st.lastReceivedSeq = cmd.seq;
        }
        // If host already simulated 1 tick ahead on credit during brief jitter, absorb this packet's tick
        // while preserving any edge flags onto pendingEdges so zero jumps/rolls/shots are ever dropped!
        if (st.creditTicks > 0 && st.queue.length === 0) {
          st.creditTicks--;
          if (cmd.seq && cmd.seq > st.lastProcessedSeq) st.lastProcessedSeq = cmd.seq;
          mergeCommandEdges(st.pendingEdges, cmd);
          st.lastCmd = stripCommandEdges(cmd);
          return;
        }
        st.queue.push(cmd);
        // Cap queue to 4 ticks (~66 ms) to prevent lag-spike buffer buildup while preserving every edge
        while (st.queue.length > 4) {
          const dropped = st.queue.shift()!;
          mergeCommandEdges(st.queue[0], dropped);
        }
      },
      onChatMessage: (msg) => {
        this.chat.push(msg);
        this.menu.pushRoomChat(msg);
      },
      onMapVote: (socketId, mapId) => {
        this.handleRemoteMapVote(socketId, mapId);
      },
      onWeaponVote: (socketId, weaponId) => {
        this.handleRemoteWeaponVote(socketId, weaponId);
      },
      onMapVoteState: (voteState) => {
        if (this.netRole !== 'client') return;
        this.mapVoteCounts = voteState.counts ?? {};
        this.mapVoteTotalVoters = Math.max(1, voteState.totalVoters || 1);
        if (voteState.nextMatchAt > 0) this.nextMatchAt = voteState.nextMatchAt;
        this.mapVoteWinning = voteState.winningMap ?? null;
        this.hud.updateMapVoteUI(
          this.mapVoteCounts,
          this.localMapVote,
          this.mapVoteTotalVoters,
          this.mapVoteWinning,
        );
        if (Array.isArray(voteState.weaponOptions) && voteState.weaponOptions.length > 0) {
          this.weaponVoteOptions = voteState.weaponOptions.filter((w) => isValidMirrorWeapon(w));
        }
        if (voteState.weaponCounts) {
          this.weaponVoteCounts = voteState.weaponCounts;
        }
        if (voteState.winningWeapon !== undefined) {
          this.weaponVoteWinning = voteState.winningWeapon ?? null;
        }
        if (this.world.mode === 'mirror' && this.weaponVoteOptions.length > 0) {
          this.hud.updateWeaponVoteUI(
            this.weaponVoteOptions,
            this.weaponVoteCounts,
            this.localWeaponVote,
            this.mapVoteTotalVoters,
            this.weaponVoteWinning,
          );
        }
        if (this.nextMatchAt > 0) {
          this.hud.updateEndCountdown(Math.max(0, Math.ceil((this.nextMatchAt - Date.now()) / 1000)));
        }
      },
      onMatchAborted: (reason) => {
        this.returnToLobbyWithMsg(reason);
      },
      onReturnToRoom: (room) => {
        this.returnToLobbyWithMsg('Returned to room lobby.');
        if (room) this.menu.openWaitingRoomWithBanner('');
      },
      onPlayerLeft: (socketId) => {
        const pid = this.socketToPlayerId.get(socketId);
        if (pid !== undefined) {
          this.socketToPlayerId.delete(socketId);
          this.remoteQueues.delete(pid);
          const pl = this.world.get(pid);
          if (pl) {
            pl.disconnected = true;
            if (pl.alive) this.world.kill(pl, -1, 'lava', false, 0, -1, 100);
          }
        }
        if (this.netRole === 'host' && this.endedHandled && this.mapVoteActive) {
          this.mapVotes.delete(socketId);
          this.weaponVotes.delete(socketId);
          this.refreshAndBroadcastMapVotes();
        }
      },
      onDisconnect: () => {
        this.returnToLobbyWithMsg('Disconnected from server. Switched to offline lobby.');
      },
      onAdminAnnounce: (message) => {
        this.broadcastBanner.show(message);
        this.audio.broadcastChime();
        if (this.state === 'playing' || this.state === 'paused') {
          this.chat.push({
            level: 0,
            author: 'MESSAGE FROM ADMIN',
            text: `MESSAGE FROM ADMIN: ${message}`,
            color: '#f5b942',
            system: true,
          });
        }
      },
      onAdminKicked: (reason) => {
        this.returnToLobbyWithMsg(`Removed from room: ${reason}`);
      },
      onAdminMoved: ({ room, reason, banner, inMatch }) => {
        this.handleAdminMoved(room, banner || reason, Boolean(inMatch));
      },
      onAdminMatchCmd: (cmd) => {
        if ((this.netRole === 'host' || this.soloBridged) && (this.state === 'playing' || this.state === 'paused')) {
          if (cmd === 'nuke') this.world.adminTriggerNuke();
          else if (cmd === 'end_round') this.world.adminForceEndRound();
          if (this.world.events.length > 0) this.net.sendWorldEvents(this.world.events);
          this.consumeEvents();
          this.net.sendWorldState(this.world.serializeNet());
        }
      },
      onAdminRefreshProfile: () => {
        void this.menu.rehydrateAccount();
      },
      onHostSpawnMidmatch: (member) => {
        if (this.netRole === 'host' && (this.state === 'playing' || this.state === 'paused')) {
          this.spawnMidmatchPlayer(member);
        }
      },
      onRosterPlayerAdded: (entry) => {
        if (this.netRole === 'client' && (this.state === 'playing' || this.state === 'paused')) {
          if (!this.world.get(entry.id)) {
            const p = this.world.addPlayer(entry.name, entry.team, entry.isBot, { ...entry.skin }, getKit(entry.kit));
            p.id = entry.id;
            p.isAdmin = Boolean(entry.isAdmin);
            p.alive = true;
            this.playerLevels.set(entry.id, entry.level);
          }
        }
      },
      onSoloBridgeStart: ({ silent, room, spawnMember }) => {
        if (this.state !== 'playing' && this.state !== 'paused') return;
        this.soloBridged = true;
        if (!silent && room) {
          // Promote local solo match cleanly into a live online host match!
          this.netRole = 'host';
          this.socketToPlayerId.set(this.net.socketId, this.localId);
          this.syncBackgroundHostTick();
          if (spawnMember) {
            this.spawnMidmatchPlayer(spawnMember);
          }
        }
        this.net.sendWorldState(this.world.serializeNet());
      },
      onSoloBridgeStop: () => {
        this.soloBridged = false;
      },
    });

    this.world = this.createWorld('tdm', true);
    this.gamepad.onConnectionChange = () => {
      this.menu.setGamepadStatus(this.gamepad.connected, this.gamepad.brand, this.gamepad.controllerName);
      this.updateMobileLayout();
      this.resize();
    };
    this.gamepad.onModeChange = () => {
      this.renderDirty = true;
    };
    this.menu.setGamepadStatus(this.gamepad.connected, this.gamepad.brand, this.gamepad.controllerName);
    this.updateMobileLayout();
    this.resize();
    window.addEventListener('resize', () => {
      this.updateMobileLayout();
      this.resize();
    });
    window.addEventListener('orientationchange', () => {
      this.updateMobileLayout();
      this.resize();
    });

    this.canvas.addEventListener('mousedown', (e) => {
      this.audio.unlock();
      if (e.button === 0 && this.potg.active) {
        this.potg.trySkip();
      }
    }, { passive: true });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Tab') {
        this.tabHeld = false;
        this.hud.setTabBoard(false);
        this.syncInteractiveUiState();
      }
    });
    window.addEventListener('blur', () => {
      if (this.tabHeld) {
        this.tabHeld = false;
        this.hud.setTabBoard(false);
        this.syncInteractiveUiState();
      }
    });
    window.addEventListener('keydown', (e) => {
      this.audio.unlock();
      if (e.code === 'F9' && !e.repeat && this.menu.isAdmin()) {
        e.preventDefault();
        this.audio.ui();
        this.adminPanel.toggle();
        return;
      }
      if (isEditableTarget(e.target) || this.chat.typing || this.adminPanel.isOpen || this.bunkerPreviewModal.isOpen || this.profileModal.isOpen || this.inboxModal.isOpen) return;
      if (e.code === 'Tab' && this.state === 'playing') {
        e.preventDefault();
        if (!this.tabHeld) {
          this.tabHeld = true;
          this.hud.setTabBoard(
            true,
            this.world,
            this.localId,
            this.profile.level,
            this.netRole === 'offline' ? 0 : this.net.activePingMs,
            this.playerLevels,
            this.netRole === 'offline' ? 'local' : this.net.transportMode,
            this.netRole === 'host',
          );
          this.syncInteractiveUiState();
        }
        return;
      }
      if (e.repeat) return;
      if (this.potg.active) {
        if (e.code === 'Space' || e.code === 'Enter' || e.code === 'Escape') {
          e.preventDefault();
          this.potg.trySkip();
        }
        return;
      }
      if (this.state === 'playing' && (e.code === 'Enter' || e.code === 'KeyY')) {
        e.preventDefault();
        this.chat.openInput();
        return;
      }
      // Strictly Left/Right arrow keys cycle spectated player while dead or in pure spectator mode (no A/D, clicks, or scroll)
      const local = this.world.get(this.localId);
      const canSpectate = (!local && this.netRole !== 'offline') || (!!local && !local.alive && this.world.match.phase === 'live');
      if (this.state === 'playing' && canSpectate) {
        if (e.code === 'ArrowRight') this.cycleSpectate(1);
        else if (e.code === 'ArrowLeft') this.cycleSpectate(-1);
      }
      // Open Sandbox convenience hotkeys: [B] spawn breakable crate, [M] respawn bots ([N] is reserved for Tactical Nuke)
      if (this.state === 'playing' && this.map.id === 'sandbox') {
        if (e.code === 'KeyB' && local && local.alive) {
          this.world.spawnCrate(
            local.x + local.facing * 64 - CROUCH_COVER_WIDTH / 2,
            local.y - CROUCH_COVER_HEIGHT,
          );
          this.audio.ui();
        } else if (e.code === 'KeyM') {
          this.world.respawnAllBots();
          this.audio.ui();
        }
      }
    });

    this.menu.show();

    // Always-visible minimal FPS counter (top-left)
    this.fpsEl = document.createElement('div');
    this.fpsEl.className = 'fps-counter';
    this.fpsEl.textContent = '-- FPS';
    document.body.appendChild(this.fpsEl);

    // Zero-lag GPU-composited crosshair positioned straight from mousemove
    this.chEl = document.createElement('div');
    this.chEl.className = 'dom-crosshair';
    this.chEl.innerHTML =
      '<div class="ch-tick ch-t"></div><div class="ch-tick ch-b"></div><div class="ch-tick ch-l"></div><div class="ch-tick ch-r"></div><div class="ch-dot"></div>' +
      '<svg class="ch-hit" viewBox="0 0 24 24"><path d="M3 3l5 5M21 3l-5 5M3 21l5-5M21 21l-5-5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>';
    this.chHitEl = this.chEl.querySelector('.ch-hit') as SVGSVGElement;
    document.body.appendChild(this.chEl);
    window.addEventListener(
      'mousemove',
      (e) => {
        if (this.chActive && this.gamepad.activeMode === 'kbm') {
          this.chEl.style.transform = `translate3d(${e.clientX}px, ${e.clientY}px, 0)`;
        }
      },
      { passive: true },
    );

    this.lastTime = performance.now();
    this.raf = requestAnimationFrame(this.loop);

    // Keep host authoritative simulation ticking at 60 Hz even when the host tab is in the background,
    // flush partial career stats on tab hide/close so early leaves never lose timePlayed/nukes,
    // and immediately sync wall-clock post-match countdown on tab refocus
    document.addEventListener('visibilitychange', () => {
      this.syncBackgroundHostTick();
      if (document.hidden && (this.state === 'playing' || this.state === 'paused')) {
        this.flushMatchStats({ finalize: false });
      }
      if (!document.hidden && this.endedHandled && this.nextMatchAt > 0) {
        this.hud.updateEndCountdown(Math.max(0, Math.ceil((this.nextMatchAt - Date.now()) / 1000)));
      }
    });
    window.addEventListener('pagehide', () => {
      if (this.state === 'playing' || this.state === 'paused') {
        this.flushMatchStats({ finalize: false });
      }
    });
    document.addEventListener('fullscreenchange', this.onFullscreenChange);
  }

  /** Enables/disables in-match shortcut blocking, `beforeunload` confirmation, and fullscreen keyboard lock. */
  private setMatchProtection(inMatch: boolean): void {
    this.input.matchActive = inMatch && this.state === 'playing';
    if (inMatch && !this.beforeUnloadAttached) {
      window.addEventListener('beforeunload', this.onBeforeUnload);
      this.beforeUnloadAttached = true;
    } else if (!inMatch && this.beforeUnloadAttached) {
      window.removeEventListener('beforeunload', this.onBeforeUnload);
      this.beforeUnloadAttached = false;
    }
    this.syncKeyboardLock();
  }

  /** Captures system/browser keys in Chromium fullscreen during active gameplay; releases cleanly on exit. */
  private syncKeyboardLock(): void {
    const kb = (
      navigator as Navigator & {
        keyboard?: { lock?: (keys?: string[]) => Promise<void>; unlock?: () => void };
      }
    ).keyboard;
    if (!kb) return;
    const shouldLock =
      (this.state === 'playing' || this.state === 'paused') && Boolean(document.fullscreenElement);
    if (shouldLock && !this.keyboardLocked) {
      try {
        const p = kb.lock?.(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'Tab', 'Escape']);
        if (p) {
          this.keyboardLocked = true;
          p.catch(() => {
            this.keyboardLocked = false;
          });
        }
      } catch {
        this.keyboardLocked = false;
      }
    } else if (!shouldLock && this.keyboardLocked) {
      this.keyboardLocked = false;
      try {
        kb.unlock?.();
      } catch {
        /* ignore */
      }
    }
  }

  private syncBackgroundHostTick(): void {
    const needBg =
      document.hidden && this.netRole === 'host' && (this.state === 'playing' || this.state === 'paused');
    if (needBg && !this.bgTimerActive) {
      this.bgTimerActive = true;
      if (!this.bgWorker) {
        try {
          const blob = new Blob(['setInterval(() => postMessage(0), 16);'], { type: 'application/javascript' });
          const workerUrl = URL.createObjectURL(blob);
          this.bgWorker = new Worker(workerUrl);
          URL.revokeObjectURL(workerUrl);
          this.bgWorker.onmessage = () => {
            if (
              this.bgTimerActive &&
              this.netRole === 'host' &&
              (this.state === 'playing' || this.state === 'paused')
            ) {
              this.fixedUpdate(FIXED_DT);
            }
          };
        } catch {
          this.bgWorker = null;
        }
      }
    } else if (!needBg && this.bgTimerActive) {
      this.bgTimerActive = false;
      this.lastTime = performance.now();
    }
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.state = 'menu';
    this.setMatchProtection(false);
    document.removeEventListener('fullscreenchange', this.onFullscreenChange);
    this.bgTimerActive = false;
    this.bgWorker?.terminate();
    this.bgWorker = null;
    this.adminPanel.close();
    this.profileModal.close();
    this.inboxModal.close();
    this.achToast.destroy();
    this.broadcastBanner.destroy();
    this.resetMatchAnnouncerState();
    this.tracker.destroy();
    this.net.destroy();
    this.fpsEl.remove();
    this.chEl.remove();
    this.rotateOverlayEl.remove();
    this.potg.destroy();
    this.perf.destroy();
    this.chat.destroy();
  }

  private detectMobileViewport(): boolean {
    const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    const touchCapable = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    const minSide = Math.min(window.innerWidth, window.innerHeight);
    return coarse || (touchCapable && minSide <= 920);
  }

  private updateMobileLayout(): void {
    const mobile = this.detectMobileViewport();
    const portrait = window.innerHeight > window.innerWidth;
    const mobileCtrl = mobile && this.gamepad.connected;
    const compact = mobile && (this.gamepad.connected || window.innerWidth <= 960);

    if (!portrait) this.portraitDismissed = false;

    this.mobileCompact = compact;

    document.body.classList.toggle('mobile-device', mobile);
    document.body.classList.toggle('mobile-controller', mobileCtrl);
    document.body.classList.toggle('mobile-portrait', mobile && portrait);
    this.rotateOverlayEl.classList.toggle('active', mobile && portrait && !this.portraitDismissed);
  }

  private syncAudioSettings(): void {
    const d = this.profile.data;
    this.audio.setVolumes(d.masterVolume, d.sfxVolume);
    this.audio.setMuted(d.muted);
    this.announcer.setVolumes(d.masterVolume, d.announcerVolume);
    this.announcer.setMuted(d.muted);
  }

  /** True only during an active player match / active spectate — never during the idle lobby bot backdrop. */
  private get canAnnounce(): boolean {
    return this.state === 'playing' || this.state === 'paused';
  }

  /** True strictly when the local user is an active fighter (not spectating or ghost-spectating). */
  private get isActiveLocalPlayer(): boolean {
    return this.localId >= 0 && !this.isSpectating && !this.isGhostSpectating;
  }

  private syncInteractiveUiState(): void {
    const uiOpen = Boolean(this.chat?.typing || this.adminPanel?.isOpen || this.bunkerPreviewModal?.isOpen || this.profileModal?.isOpen || this.inboxModal?.isOpen);
    if (!uiOpen && this.state === 'menu') {
      this.renderDirty = true;
    }
    const cursorUnlocked = uiOpen || this.tabHeld || this.gpTabHeld || this.world?.match.phase === 'ended';
    if (this.state === 'playing' && this.world?.match.phase !== 'ended') {
      this.input.enabled = !uiOpen && !this.isSpectating;
      this.canvas.classList.toggle('playing', !cursorUnlocked && !this.isSpectating);
    }
    this.hud?.setKillFeedInteractive(this.state === 'playing' && cursorUnlocked);
  }

  private openMatchPlayerProfile(info: HudPlayerClickInfo & { level?: number; isAdmin?: boolean }): void {
    const cleanName = info.name.trim();
    if (!cleanName || cleanName === 'LAVA' || cleanName === 'SYSTEM') return;

    // If opened from TAB scoreboard, release TAB cleanly so player can read the profile comfortably
    if (this.tabHeld) {
      this.tabHeld = false;
      this.hud.setTabBoard(false);
    }

    const pl =
      info.playerId !== undefined && info.playerId >= 0
        ? this.world.get(info.playerId)
        : this.world.players.find((p) => p.name.toLowerCase() === cleanName.toLowerCase());

    const isSelf = Boolean(pl && pl.id === this.localId && !this.isSpectating && !this.isGhostSpectating);
    const isBot = pl ? pl.isBot : Boolean(info.isBot);
    const botCtrl = pl && pl.isBot ? this.bots.find((b) => b.id === pl.id) : undefined;
    const lv = pl
      ? pl.id === this.localId
        ? this.profile.level
        : this.playerLevels.get(pl.id) ?? info.level ?? 1
      : info.level;

    this.profileModal.open({
      name: pl?.name ?? cleanName,
      level: lv,
      isBot,
      isAdmin: pl ? pl.isAdmin : Boolean(info.isAdmin),
      isSelf,
      skin: pl ? { ...pl.skin } : undefined,
      statusLabel:
        this.state === 'playing' && !isBot
          ? `IN MATCH • ${this.world.mode.toUpperCase()}`
          : undefined,
      botPersonality: botCtrl?.personality,
      matchStats: pl
        ? {
            kills: pl.kills,
            deaths: pl.deaths,
            headshots: pl.headshots,
            streak: Math.max(pl.killStreak, this.playerStreaks.get(pl.id) ?? 0),
            weaponName: pl.weapons[0]?.def.name ?? WEAPONS[pl.kit.primary]?.name ?? pl.kit.name,
            kitName: pl.kit.name,
          }
        : undefined,
    });
  }

  private getBotLevel(botId: number): number {
    return this.playerLevels.get(botId) ?? Math.max(1, ((botId * 5) % 14) + 1);
  }

  private resetMatchAnnouncerState(): void {
    this.announcer.reset();
    this.matchIntroAnnounced = false;
    this.fightAnnounced = false;
    this.lastCountdownBeep = 0;
    this.announced30s = false;
    this.announced10s = false;
    this.matchFirstBloodDone = false;
    this.localMultiKillCount = 0;
    this.localMultiKillAt = -99;
    this.localKillStreak = 0;
    this.matchMultiKills = 0;
    this.playerStreaks.clear();
    this.lastFlagCueKey = '';
    this.lastFlagCueAt = -99;
  }

  /** Applies user-chosen GraphicsSettings cleanly (only resizes canvas when Resolution Scale changes). */
  private applyPerfBudget(allowResize = false): void {
    const b = this.perf.budget;
    this.particles.applyBudget(b);
    if (this.ragdolls.length > b.maxRagdolls) {
      this.ragdolls.splice(0, this.ragdolls.length - b.maxRagdolls);
    }
    if (allowResize) this.resize();
  }

  private countActiveFighters(): number {
    let n = 0;
    const pl = this.world.players;
    for (let i = 0; i < pl.length; i++) {
      if (!pl[i].disconnected) n++;
    }
    return n;
  }

  private resize(): void {
    // Strictly obeys the user's Resolution Scale setting (75% / 100% / 125% / Native HD up to 2.0x)
    this.dpr = resolveEffectiveDpr(this.perf ? this.perf.budget.resolution : '100', window.devicePixelRatio || 1);
    this.cssW = window.innerWidth;
    this.cssH = window.innerHeight;
    const targetW = Math.max(320, Math.round(this.cssW * this.dpr));
    const targetH = Math.max(180, Math.round(this.cssH * this.dpr));
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
    this.input?.syncRect();

    // Desktop keeps exact 1050 world-unit width; mobile + controller tightens framing for crisp phone readability
    if (this.mobileCompact && this.cssH > 0) {
      const aspect = this.cssW / this.cssH;
      if (aspect < 1) {
        this.camera.setViewWidth(780);
      } else {
        this.camera.setViewWidth(Math.round(clamp(860 + Math.max(0, aspect - 1.65) * 140, 840, 960)));
      }
    } else {
      this.camera.setViewWidth(1050);
    }

    this.camera.resize(this.canvas.width, this.canvas.height, this.cssW, this.cssH);
    this.renderDirty = true;
  }

  private createWorld(mode: World['mode'], attract: boolean, overrideMap?: PlayableMapId, overrideMirrorWeapon?: WeaponId): World {
    this.gamepad.resetMatchState(0);
    const rawMapId: MapId = attract ? 'industrial' : overrideMap ?? this.profile.data.map ?? 'industrial';
    const targetMapId =
      mode === 'ctf' && (rawMapId === 'sandbox' || rawMapId === 'random')
        ? rawMapId === 'random'
          ? pick(CTF_MAPS)
          : 'industrial'
        : rawMapId;
    this.map = createMap(targetMapId);
    this.particles = new ParticleSystem(this.map.solids, this.map.width, this.map.height);
    this.particles.applyBudget(this.perf.budget);
    const dur = 120;
    const mirrorWep =
      mode === 'mirror'
        ? isValidMirrorWeapon(overrideMirrorWeapon)
          ? overrideMirrorWeapon
          : pick(MIRROR_WEAPON_POOL)
        : undefined;
    const world = new World(this.map, mode, dur, mirrorWep);
    world.match.round = this.round;
    this.bots = [];
    this.ragdolls = [];
    this.particles.clear();
    this.hud.reset();
    this.potg.reset();
    this.endedHandled = false;
    this.localId = -1;

    const names = [...BOT_NAMES].sort(() => Math.random() - 0.5);
    const personalities = createShuffledPersonalities();
    const diff = this.profile.data.botDifficulty ?? 'normal';
    this.matchBotDifficulty = diff;
    const botKitPool = KITS;
    this.botChat.reset();
    this.botMultiKill.clear();

    if (attract) {
      // Live bots-only skirmish behind the main menu
      for (let i = 0; i < 6; i++) {
        const team: TeamId = i < 3 ? 1 : 2;
        const skin = randomSkin();
        skin.color = team === 1 ? '#ff4d4f' : '#3d8bff';
        const b = world.addPlayer(names[i], team, true, skin, pick(botKitPool));
        this.bots.push(new BotController(b.id, 'normal', personalities[i % personalities.length]));
      }
      world.start();
      world.match.countdown = 0;
      world.match.phase = 'live';
      return world;
    }

    const total = 6;
    const isTeam = mode === 'tdm' || mode === 'ctf';
    const pTeam: TeamId = isTeam ? 1 : 0;
    const localKit = getKit(this.profile.data.kit);
    const local = world.addPlayer(this.profile.data.name || 'Player_1', pTeam, false, { ...this.profile.data.equipped }, localKit);
    local.isAdmin = this.menu.isAdmin();
    this.localId = local.id;

    for (let i = 1; i < total; i++) {
      let team: TeamId = 0;
      if (isTeam) team = i < 3 ? 1 : 2;
      const skin = randomSkin();
      if (isTeam) skin.color = team === 1 ? '#ff4d4f' : '#3d8bff';
      const b = world.addPlayer(names[i % names.length], team, true, skin, pick(botKitPool));
      this.bots.push(new BotController(b.id, diff, personalities[(i - 1) % personalities.length]));
      this.playerLevels.set(b.id, Math.max(1, ((b.id * 5 + i * 3) % 14) + 1));
    }

    world.start();
    this.botChat.onMatchStart(world, (id) => this.getBotLevel(id));
    this.camera.x = local.x;
    this.camera.y = local.y - 60;
    this.world = world;
    this.spectateId = -1;
    this.hud.setDeathTint(false);
    this.hud.setTabBoard(false);
    this.tabHeld = false;
    return world;
  }

  private startMatch(resetRound: boolean, overrideMap?: PlayableMapId, overrideMirrorWeapon?: WeaponId): void {
    this.netRole = 'offline';
    this.soloBridged = false;
    this.socketToPlayerId.clear();
    this.remoteQueues.clear();
    this.remoteInterp.clear();
    this.playerLevels.clear();
    this.audio.unlock();
    if (resetRound) this.round = 1;
    else this.round++;
    this.menu.hide();
    this.hud.hideModal();
    this.pickupXp = 0;
    this.activePlaySec = 0;
    this.resetMapVoteState();
    this.resetMatchAnnouncerState();
    this.resetMatchStatFlushes();
    this.dropHintT = 7;
    this.isSpectating = false;
    this.isGhostSpectating = false;
    this.matchKitUsed = this.profile.data.kit;
    this.chat.clear();
    this.chat.setVisible(true);
    this.world = this.createWorld(this.profile.data.mode, false, overrideMap, overrideMirrorWeapon);
    this.state = 'playing';
    this.input.enabled = !this.adminPanel.isOpen;
    this.setMatchProtection(true);
    this.canvas.classList.toggle('playing', !this.adminPanel.isOpen);
    this.tracker.onMatchStart(this.world.mode, this.map.id, this.matchKitUsed);

    // Silently register a hidden solo/bot room on streka-server (0% Render CPU unless Admin bridges in)
    const roster: MatchRosterEntry[] = this.world.players.map((pl) => ({
      id: pl.id,
      socketId: pl.isBot ? null : this.net.socketId || null,
      name: pl.name,
      level: pl.isBot ? Math.max(1, ((pl.id * 3) % 7) + 1) : this.profile.level,
      team: pl.team,
      isBot: pl.isBot,
      isAdmin: pl.isAdmin,
      kit: pl.kit.id,
      skin: { ...pl.skin },
    }));
    this.activeRoster = roster;
    this.net.registerHiddenSolo({
      mode: this.world.mode,
      map: this.map.id,
      duration: 120,
      name: this.profile.data.name || 'Player_1',
      level: this.profile.level,
      kit: this.matchKitUsed,
      skin: { ...this.profile.data.equipped },
      roster,
    });
  }

  private spawnMidmatchPlayer(member: OnlineMember): void {
    if (this.socketToPlayerId.has(member.socketId)) return;
    const wasWaiting = this.world.match.waitingForPlayers;
    const isTeam = this.world.mode === 'tdm' || this.world.mode === 'ctf';
    let team: TeamId = 0;
    if (isTeam) {
      const rCount = this.world.players.filter((p) => p.team === 1 && !p.disconnected).length;
      const bCount = this.world.players.filter((p) => p.team === 2 && !p.disconnected).length;
      team = rCount <= bCount ? 1 : 2;
    }
    const p = this.world.addPlayer(member.name, team, false, { ...member.skin }, getKit(member.kit));
    p.isAdmin = Boolean(member.isAdmin);
    const sp = this.world.match.pickSpawn(this.world, p);
    p.spawn(sp.x, sp.y);
    this.socketToPlayerId.set(member.socketId, p.id);
    this.playerLevels.set(p.id, member.level);
    this.world.events.push({ type: 'spawn', id: p.id });

    // If the match was frozen at 2:00 waiting for a 2nd fighter, unfreeze cleanly at full 2:00
    if (wasWaiting && this.world.players.filter((pl) => !pl.disconnected).length >= 2) {
      this.world.match.waitingForPlayers = false;
      this.world.match.timeLeft = this.world.match.duration;
      this.activePlaySec = 0;
      for (const pl of this.world.players) {
        if (!pl.disconnected && !pl.alive) {
          const rsp = this.world.match.pickSpawn(this.world, pl);
          pl.spawn(rsp.x, rsp.y);
        }
      }
    }

    const entry: MatchRosterEntry = {
      id: p.id,
      socketId: member.socketId,
      name: member.name,
      level: member.level,
      team,
      isBot: false,
      isAdmin: Boolean(member.isAdmin),
      kit: member.kit,
      skin: { ...member.skin },
    };
    this.activeRoster = [...this.activeRoster, entry];
    this.net.confirmMidmatchSpawn(member.socketId, entry, this.activeRoster);
    this.net.sendWorldState(this.world.serializeNet());
  }

  private startOnlineAsHost(resetRound: boolean, overrideMap?: PlayableMapId, overrideMirrorWeapon?: WeaponId): void {
    const room = this.net.room;
    if (!room || !this.net.isHost) return;
    this.audio.unlock();
    this.netRole = 'host';
    if (resetRound) this.round = 1;
    else this.round++;

    const resolvedMap: PlayableMapId = overrideMap
      ? room.mode === 'ctf' && overrideMap === 'sandbox'
        ? pick(CTF_MAPS)
        : overrideMap
      : room.mode === 'ctf'
        ? room.map === 'random'
          ? pick(CTF_MAPS)
          : room.map === 'sandbox'
            ? 'industrial'
            : room.map
        : room.map === 'random'
          ? pick(PLAYABLE_MAPS)
          : room.map;
    this.map = createMap(resolvedMap);
    this.particles = new ParticleSystem(this.map.solids, this.map.width, this.map.height);
    this.particles.applyBudget(this.perf.budget);
    const resolvedMirrorWeapon =
      room.mode === 'mirror'
        ? isValidMirrorWeapon(overrideMirrorWeapon)
          ? overrideMirrorWeapon
          : pick(MIRROR_WEAPON_POOL)
        : undefined;
    const world = new World(this.map, room.mode, 120, resolvedMirrorWeapon);
    world.match.round = this.round;
    this.bots = [];
    this.ragdolls = [];
    this.particles.clear();
    this.hud.reset();
    this.potg.reset();
    this.endedHandled = false;
    this.socketToPlayerId.clear();
    this.remoteQueues.clear();
    this.remoteInterp.clear();
    this.playerLevels.clear();

    const roster: MatchRosterEntry[] = [];
    // Promote all regular (non-ghost) spectators into active fighters on every new match start;
    // server excludes Admin Ghost Spectators from `room.players`, keeping them hidden & spectating.
    for (const m of room.players) {
      if (m.spectator) m.spectator = false;
    }
    const activePlayers = room.players;
    const totalTarget = room.fillBots ? Math.max(6, activePlayers.length) : activePlayers.length;
    const isTeam = room.mode === 'tdm' || room.mode === 'ctf';

    // Add active (non-spectator) human players from the room
    this.localId = -1;
    this.soloBridged = false;
    activePlayers.forEach((m, i) => {
      const team: TeamId = isTeam ? ((i % 2 === 0 ? 1 : 2) as TeamId) : 0;
      const p = world.addPlayer(m.name, team, false, { ...m.skin }, getKit(m.kit));
      p.isAdmin = Boolean(m.isAdmin);
      this.socketToPlayerId.set(m.socketId, p.id);
      this.playerLevels.set(p.id, m.level);
      if (m.socketId === this.net.socketId) this.localId = p.id;
      roster.push({
        id: p.id,
        socketId: m.socketId,
        name: m.name,
        level: m.level,
        team,
        isBot: false,
        isAdmin: Boolean(m.isAdmin),
        kit: m.kit,
        skin: { ...m.skin },
      });
    });

    // Optional Fill with Bots
    const botNames = [...BOT_NAMES].sort(() => Math.random() - 0.5);
    const botPersonalities = createShuffledPersonalities();
    const diff = this.profile.data.botDifficulty ?? 'normal';
    this.matchBotDifficulty = diff;
    this.botChat.reset();
    this.botMultiKill.clear();
    let botIdx = 0;
    for (let i = activePlayers.length; i < totalTarget; i++) {
      const team: TeamId = isTeam ? ((i % 2 === 0 ? 1 : 2) as TeamId) : 0;
      const skin = randomSkin();
      if (isTeam) skin.color = team === 1 ? '#ff4d4f' : '#3d8bff';
      const kit = pick(KITS);
      const bName = botNames[botIdx % botNames.length];
      const b = world.addPlayer(bName, team, true, skin, kit);
      this.bots.push(new BotController(b.id, diff, botPersonalities[botIdx % botPersonalities.length]));
      botIdx++;
      const bLv = Math.max(1, ((b.id * 5 + botIdx * 3) % 14) + 1);
      this.playerLevels.set(b.id, bLv);
      roster.push({ id: b.id, socketId: null, name: bName, level: bLv, team, isBot: true, isAdmin: false, kit: kit.id, skin });
    }
    this.activeRoster = roster;

    world.start();
    this.botChat.onMatchStart(world, (id) => this.getBotLevel(id));
    const local = world.get(this.localId);
    if (local) {
      this.camera.x = local.x;
      this.camera.y = local.y - 60;
    }
    this.world = world;
    this.spectateId = -1;
    this.pickupXp = 0;
    this.activePlaySec = 0;
    this.resetMapVoteState();
    this.resetMatchAnnouncerState();
    this.resetMatchStatFlushes();
    this.dropHintT = 7;
    this.isSpectating = this.localId < 0;
    this.isGhostSpectating = false;
    const myHostMember = room.players.find((m) => m.socketId === this.net.socketId);
    this.matchKitUsed = myHostMember?.kit ?? this.profile.data.kit;
    this.hud.setDeathTint(false);
    this.hud.setTabBoard(false);
    this.tabHeld = false;
    this.menu.hide();
    this.hud.hideModal();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    this.chat.setVisible(true);
    this.state = 'playing';
    this.input.enabled = !this.adminPanel.isOpen;
    this.setMatchProtection(true);
    this.canvas.classList.toggle('playing', !this.adminPanel.isOpen);
    this.syncBackgroundHostTick();
    this.tracker.onMatchStart(room.mode, resolvedMap, this.matchKitUsed);

    this.net.startMatch(resolvedMap, roster, world.mirrorWeapon ?? undefined);
    this.net.sendWorldState(world.serializeNet());
  }

  private startOnlineAsClient(
    room: OnlineRoom,
    resolvedMap: World['map']['id'],
    roster: MatchRosterEntry[],
    ghost = false,
    mirrorWeapon?: WeaponId,
  ): void {
    this.audio.unlock();
    this.netRole = 'client';
    this.clientFirstSnap = true;
    this.lastClientSnapTime = -1;
    this.clientInputSeq = 0;
    this.clientActionNonce = 0;
    this.clientEdges = emptyCommand();
    this.lastSentCmd = null;
    this.netInputTimer = 0;
    this.netIdleTimer = 0;
    this.map = createMap(resolvedMap);
    this.particles = new ParticleSystem(this.map.solids, this.map.width, this.map.height);
    this.particles.applyBudget(this.perf.budget);
    const world = new World(this.map, room.mode, 120, mirrorWeapon);
    world.resetClientPrediction();
    this.bots = [];
    this.ragdolls = [];
    this.particles.clear();
    this.hud.reset();
    this.potg.reset();
    this.endedHandled = false;
    this.remoteInterp.clear();
    this.playerLevels.clear();
    this.localId = -1;

    for (const r of roster) {
      const p = world.addPlayer(r.name, r.team, r.isBot, { ...r.skin }, getKit(r.kit));
      p.id = r.id;
      p.isAdmin = Boolean(r.isAdmin);
      this.playerLevels.set(r.id, r.level);
      if (!ghost && r.socketId === this.net.socketId) this.localId = r.id;
    }
    this.activeRoster = roster;
    this.isGhostSpectating = ghost;
    this.isSpectating = ghost || this.localId < 0;
    world.start();
    this.world = world;
    this.spectateId = -1;
    this.pickupXp = 0;
    this.activePlaySec = 0;
    this.resetMapVoteState();
    this.resetMatchAnnouncerState();
    this.resetMatchStatFlushes();
    this.dropHintT = 7;
    const myClientEntry = roster.find((r) => r.socketId === this.net.socketId);
    this.matchKitUsed = myClientEntry?.kit ?? this.profile.data.kit;
    this.hud.setDeathTint(false);
    this.hud.setTabBoard(false);
    this.hud.setSpectateBackVisible(this.isSpectating);
    this.tabHeld = false;
    this.menu.hide();
    this.hud.hideModal();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    this.chat.setVisible(true);
    this.state = 'playing';
    this.input.enabled = !this.adminPanel.isOpen && !this.isSpectating;
    this.setMatchProtection(true);
    this.canvas.classList.toggle('playing', !this.adminPanel.isOpen && !this.isSpectating);
    this.tracker.onMatchStart(room.mode, resolvedMap, this.matchKitUsed);
    if (this.pendingMovedBanner) {
      const banner = this.pendingMovedBanner;
      this.pendingMovedBanner = '';
      this.audio.nukeReady();
      this.hud.announceNuke(`⚡ ${banner}`, true);
      this.chat.push({ level: 0, author: 'ADMIN', text: banner, system: true });
    }
  }

  private applyClientSnapshot(snap: NetWorldSnapshot): void {
    const first = this.clientFirstSnap;
    // Drop out-of-order / duplicate snapshots arriving over the unordered UDP `state` channel
    if (!first && snap.phase !== 'ended' && snap.t <= this.lastClientSnapTime) {
      return;
    }
    this.lastClientSnapTime = snap.t;
    this.clientFirstSnap = false;
    this.world.applyNetSnapshot(snap, this.localId, first);
    this.remoteInterp.pushSnapshot(snap.t, snap.players, this.localId);
    if (first) {
      // Mid-match join / late snapshot safety: never retroactively fire First Blood or start banners
      if (snap.players.some((p) => p.kills > 0)) {
        this.matchFirstBloodDone = true;
      }
      if (snap.phase === 'live') {
        this.matchIntroAnnounced = true;
        this.fightAnnounced = true;
        if (snap.timeLeft <= 30) this.announced30s = true;
        if (snap.timeLeft <= 10) this.announced10s = true;
      }
      const local = this.world.get(this.localId);
      if (local) {
        local.switchT = 0;
        this.camera.x = local.x;
        this.camera.y = local.y - 60;
      }
    }
  }

  private returnToLobbyWithMsg(msg: string): void {
    this.netRole = 'offline';
    this.toLobby();
    this.menu.setRoomMessage(msg);
  }

  /**
   * Automatic Host Migration (arrival order):
   * - If the match is live and WE became the new host, seamlessly take over authoritative simulation,
   *   bot AI, socket-to-player mappings, and background host ticking without interrupting gameplay.
   * - Remaining non-host clients reset prediction history while NetworkClient renegotiates WebRTC to the new host.
   */
  private handleHostMigrated(
    room: OnlineRoom,
    previousHostId: string,
    newHostId: string,
    newHostName: string,
    inMatch: boolean,
  ): void {
    const inLiveMatch = inMatch && (this.state === 'playing' || this.state === 'paused');
    if (!inLiveMatch) return;

    this.hud.announceNuke(`★ ${newHostName.toUpperCase()} IS NOW HOST`, false);

    if (newHostId === this.net.socketId) {
      this.netRole = 'host';
      this.soloBridged = false;
      this.remoteInterp.clear();
      this.remoteQueues.clear();
      this.world.resetClientPrediction();
      this.socketToPlayerId.clear();

      const connectedSockets = new Set(room.players.map((m) => m.socketId));
      for (const r of this.activeRoster) {
        if (!r.socketId) continue;
        if (r.socketId === previousHostId || !connectedSockets.has(r.socketId)) {
          const departed = this.world.get(r.id);
          if (departed) {
            departed.disconnected = true;
            if (departed.alive) this.world.kill(departed, -1, 'lava', false, 0, -1, 100);
          }
        } else {
          this.socketToPlayerId.set(r.socketId, r.id);
        }
      }

      // Restore projectile team ownership metadata & bot AI controllers on the new host
      for (const pr of this.world.projectiles) {
        const owner = this.world.get(pr.ownerId);
        if (owner) pr.team = owner.team;
      }
      const migPersonalities = createShuffledPersonalities();
      const migDiff = this.profile.data.botDifficulty ?? 'normal';
      this.bots = this.world.players
        .filter((p) => p.isBot && !p.disconnected)
        .map((p, idx) => new BotController(p.id, migDiff, migPersonalities[idx % migPersonalities.length]));

      this.syncBackgroundHostTick();
      if (this.endedHandled && this.mapVoteActive) {
        if (this.nextMatchAt <= 0) this.nextMatchAt = Date.now() + POST_MATCH_VOTE_SEC * 1000;
        if (this.localMapVote) this.mapVotes.set(this.net.socketId || 'host', this.localMapVote);
        if (this.world.mode === 'mirror') {
          if (this.weaponVoteOptions.length === 0) {
            this.weaponVoteOptions = pickMirrorWeaponOptions(this.world.mirrorWeapon, 4);
          }
          if (this.localWeaponVote) this.weaponVotes.set(this.net.socketId || 'host', this.localWeaponVote);
        }
        this.refreshAndBroadcastMapVotes();
      }
      this.net.sendWorldState(this.world.serializeNet());
    } else {
      // Remaining non-host client: flush stale command deltas while WebRTC reconnects to the new host
      this.clientEdges = emptyCommand();
      this.lastSentCmd = null;
      this.lastClientSnapTime = -1;
      this.world.resetClientPrediction();
      this.remoteInterp.clear();
    }
  }

  /** Transitions cleanly when an admin pulls/moves this player (Waiting Room OR Live Match flow). */
  private handleAdminMoved(_room: OnlineRoom, banner: string, inMatch: boolean): void {
    if (this.state === 'playing' || this.state === 'paused') {
      this.flushMatchStats({ finalize: false });
    }
    this.net.closeHiddenSolo();
    this.soloBridged = false;
    this.netRole = 'offline';
    this.isSpectating = false;
    this.isGhostSpectating = false;
    this.resetMapVoteState();
    this.resetMatchAnnouncerState();
    this.syncBackgroundHostTick();
    if (inMatch) {
      // Destination match is already live — match_started arrives right after spawn/spectate handoff
      this.pendingMovedBanner = banner;
      this.state = 'menu';
      this.input.enabled = false;
      this.setMatchProtection(false);
      this.canvas.classList.remove('playing');
      this.hud.setDeathTint(false);
      this.hud.setTabBoard(false);
      this.hud.setNetBadgeVisible(false);
      this.tabHeld = false;
      this.hud.hideModal();
      this.menu.show();
      this.menu.openWaitingRoomWithBanner(banner);
      return;
    }
    this.state = 'menu';
    this.input.enabled = false;
    this.setMatchProtection(false);
    this.canvas.classList.remove('playing');
    this.chat.setVisible(false);
    this.hud.setDeathTint(false);
    this.hud.setTabBoard(false);
    this.hud.setKillFeedInteractive(false);
    this.hud.setNetBadgeVisible(false);
    this.tabHeld = false;
    this.profileModal.close();
    this.inboxModal.close();
    this.potg.reset();
    this.hud.hideModal();
    this.round = 1;
    this.world = this.createWorld('tdm', true);
    this.notifyAchievements(evaluateAchievements(this.profile));
    void this.inboxModal.refreshUnreadCount();
    this.menu.show();
    this.menu.openWaitingRoomWithBanner(banner);
  }

  private pause(): void {
    this.state = 'paused';
    this.input.enabled = false;
    this.input.matchActive = false;
    this.canvas.classList.remove('playing');
    this.renderDirty = true;
    this.hud.showPauseOverlay(
      {
        onResume: () => this.resume(),
        onRestart: () => {
          this.flushMatchStats({ finalize: false });
          if (this.netRole === 'host') this.startOnlineAsHost(false);
          else this.startMatch(false);
        },
        onLobby: () => this.toLobby(),
      },
      this.netRole,
    );
  }

  private resume(): void {
    this.hud.hideModal();
    this.state = 'playing';
    this.input.enabled = !this.chat.typing && !this.adminPanel.isOpen && !this.isSpectating;
    this.setMatchProtection(true);
    this.canvas.classList.toggle('playing', !this.adminPanel.isOpen && !this.isSpectating);
    this.renderDirty = true;
  }

  private cycleSpectate(dir: number): void {
    const alive = this.world.players.filter((p) => p.alive && p.id !== this.localId);
    if (alive.length === 0) {
      this.spectateId = -1;
      return;
    }
    const idx = alive.findIndex((p) => p.id === this.spectateId);
    const next = alive[(idx + dir + alive.length) % alive.length];
    this.spectateId = next.id;
  }

  private syncBunkerEditorToScene(): void {
    this.bunkerScene.setEditorBridge(this.bunkerEditor.getSnapshot(), this.bunkerEditor.getDraftOverrides());
  }

  private enterBunker(req: BunkerEnterRequest): void {
    if (this.profileModal.isOpen) this.profileModal.close();
    if (this.bunkerPreviewModal.isOpen) this.bunkerPreviewModal.close();
    if (this.inboxModal.isOpen) this.inboxModal.close();
    this.audio.unlock();
    this.menu.hide();
    this.hud.hideModal();
    this.hud.setTabBoard(false);
    this.hud.setNetBadgeVisible(false);
    this.chat.setVisible(false);

    this.bunkerUnlockedAchIds = req.unlockedAchievements
      ? [...req.unlockedAchievements]
      : req.isOwner
        ? Object.keys(this.profile.data.unlockedAchievements || {})
        : [];

    this.bunkerEditor.loadFromBunker(req.bunker, req.isOwner, this.bunkerUnlockedAchIds, req.ownerLevel);
    this.bunkerScene.enter(req);
    this.syncBunkerEditorToScene();
    this.bunkerHud.mount();

    this.state = 'bunker';
    this.input.enabled = true;
    this.input.matchActive = true;
    this.input.clearEdges();
    this.canvas.classList.add('playing');

    this.bunkerHud.update(
      this.bunkerScene.getHudSnapshot(),
      this.bunkerScene.getBunker(),
      this.profile,
      this.bunkerUnlockedAchIds,
    );

    // Connect real-time Bunker visit room over shared Socket.io connection
    const ownerUserId = req.bunker.userId;
    void (async () => {
      const sock = await this.net.ensureConnectedSocket();
      if (this.state !== 'bunker') return;
      if (!sock) return;
      this.bunkerNet.attach();
      const snap = this.bunkerScene.getHudSnapshot();
      const res = await this.bunkerNet.joinBunker({
        ownerUserId,
        callsign: this.profile.data.name || 'Operator',
        level: this.profile.level,
        skin: { ...this.profile.data.equipped },
        floor: snap.currentFloor,
        weaponId: snap.equippedWeaponId,
        isGuest: this.profile.isGuest,
        guestId: this.profile.isGuest ? this.profile.guestId : undefined,
      });
      if (this.state !== 'bunker') return;
      if (this.bunkerNet.localSocketId) {
        this.bunkerScene.setLocalSocketId(this.bunkerNet.localSocketId);
      }
      if (res.ok) {
        this.bunkerScene.setVisitors(res.visitors);
      }
    })();
  }

  private exitBunker(): void {
    if (this.state !== 'bunker') return;
    this.bunkerNet.leaveBunker();
    this.bunkerNet.detach();
    this.bunkerHud.unmount();
    this.bunkerEditor.setEditing(false);
    this.bunkerScene.exit();

    this.state = 'menu';
    this.input.enabled = false;
    this.input.matchActive = false;
    this.input.clearEdges();
    this.canvas.classList.remove('playing');
    this.chActive = false;
    this.chEl.classList.remove('active');
    this.menu.show();
    this.renderDirty = true;
  }

  private toLobby(): void {
    if ((this.state === 'playing' || this.state === 'paused') && !this.endedHandled) {
      this.flushMatchStats({ finalize: false });
    }
    if (this.netRole === 'host' && this.net.inRoom) {
      this.net.endMatchToLobby();
    } else if (this.netRole === 'client' && this.net.inRoom) {
      this.net.leaveRoom();
    }
    this.net.closeHiddenSolo();
    this.soloBridged = false;
    this.netRole = 'offline';
    this.isSpectating = false;
    this.isGhostSpectating = false;
    this.resetMapVoteState();
    this.resetMatchAnnouncerState();
    this.syncBackgroundHostTick();
    this.state = 'menu';
    this.input.enabled = false;
    this.setMatchProtection(false);
    this.syncAudioSettings();
    this.canvas.classList.remove('playing');
    this.chat.setVisible(false);
    this.hud.setDeathTint(false);
    this.hud.setTabBoard(false);
    this.hud.setKillFeedInteractive(false);
    this.hud.setNetBadgeVisible(false);
    this.tabHeld = false;
    this.profileModal.close();
    this.inboxModal.close();
    this.potg.reset();
    this.hud.hideModal();
    this.round = 1;
    this.world = this.createWorld('tdm', true);
    this.notifyAchievements(evaluateAchievements(this.profile));
    void this.inboxModal.refreshUnreadCount();
    this.menu.show();
  }

  // ================================================================ loop
  private loop = (now: number): void => {
    const workStart = performance.now();
    const frameIntervalMs = Math.max(0, now - this.lastTime);
    const rawDt = Math.min(0.05, frameIntervalMs / 1000);
    this.lastTime = now;
    this.lastRawDt = rawDt;
    this.perf.beginFrame();

    // Poll Gamepad meta controls (auto input switch, Start/Options pause, View/Share scoreboard, spectate, sandbox)
    const gpMeta = this.gamepad.pollMeta(this.state === 'playing' || this.state === 'paused');
    if (this.potg.active) {
      if (gpMeta.skipPressed) {
        this.potg.trySkip();
      }
    } else if (this.hud.isMapVoteOpen && !this.adminPanel?.isOpen && !this.chat.typing) {
      if (gpMeta.spectateDelta !== 0) {
        this.hud.moveMapVoteFocus(gpMeta.spectateDelta);
      }
      if (gpMeta.skipPressed) {
        this.hud.confirmMapVoteFocus();
      }
    } else {
      if (gpMeta.pausePressed && !this.adminPanel?.isOpen && !this.chat.typing) {
        this.audio.unlock();
        if (this.state === 'bunker') {
          const snap = this.bunkerScene.getHudSnapshot();
          if (snap.inspecting) this.bunkerScene.closeInspect();
          else if (this.bunkerEditor.editing) {
            if (!this.bunkerEditor.handleKeyDown('Escape')) {
              this.bunkerEditor.setEditing(false);
            }
            this.syncBunkerEditorToScene();
          }
        } else if (this.state === 'playing' && this.world.match.phase !== 'ended') {
          this.pause();
        } else if (this.state === 'paused') {
          this.resume();
        }
      }
      if (this.state === 'playing' && !this.adminPanel?.isOpen && !this.chat.typing) {
        if (gpMeta.scoreboardHeld !== this.gpTabHeld) {
          this.gpTabHeld = gpMeta.scoreboardHeld;
          if (this.gpTabHeld) {
            this.hud.setTabBoard(
              true,
              this.world,
              this.localId,
              this.profile.level,
              this.netRole === 'offline' ? 0 : this.net.activePingMs,
              this.playerLevels,
              this.netRole === 'offline' ? 'local' : this.net.transportMode,
              this.netRole === 'host',
            );
          } else if (!this.tabHeld) {
            this.hud.setTabBoard(false);
          }
        }
        const localForMeta = this.world.get(this.localId);
        const canSpectate =
          (!localForMeta && this.netRole !== 'offline') ||
          (!!localForMeta && !localForMeta.alive && this.world.match.phase === 'live');
        if (canSpectate && gpMeta.spectateDelta !== 0) {
          this.cycleSpectate(gpMeta.spectateDelta);
        } else if (this.map.id === 'sandbox' && localForMeta && localForMeta.alive) {
          if (gpMeta.sandboxCrate) {
            this.world.spawnCrate(
              localForMeta.x + localForMeta.facing * 64 - CROUCH_COVER_WIDTH / 2,
              localForMeta.y - CROUCH_COVER_HEIGHT,
            );
            this.audio.ui();
          } else if (gpMeta.sandboxRespawn) {
            this.world.respawnAllBots();
            this.audio.ui();
          }
        }
      } else if (this.gpTabHeld) {
        this.gpTabHeld = false;
        if (!this.tabHeld) this.hud.setTabBoard(false);
      }
    }

    // Smoothed FPS + actual JS/Canvas workMs readout updated ~3x per second (strictly dirty-checked)
    this.fpsAccum += rawDt;
    this.fpsFrames++;
    if (this.fpsAccum >= 0.33) {
      const fps = Math.round(this.fpsFrames / this.fpsAccum);
      const workStr = this.perf.workMsEma.toFixed(1);
      const nextText = `${fps} FPS · ${workStr}ms`;
      if (nextText !== this.lastFpsText) {
        this.lastFpsText = nextText;
        this.fpsEl.textContent = nextText;
      }
      this.fpsAccum = 0;
      this.fpsFrames = 0;
    }

    if (this.state === 'bunker') {
      const raw = this.input.consumeRawState();
      this.bunkerScene.update(Math.min(rawDt, 0.05), raw.keys, raw.pressed, raw.mouse);
      const snap = this.bunkerScene.getHudSnapshot();
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.bunkerScene.render(this.ctx, this.cssW, this.cssH);
      this.bunkerHud.update(snap, this.bunkerScene.getBunker(), this.profile, this.bunkerUnlockedAchIds);

      const showBunkerCrosshair = !snap.editor.editing && !snap.inspecting && snap.localAlive;
      this.canvas.classList.toggle('playing', showBunkerCrosshair);
      if (showBunkerCrosshair !== this.chActive) {
        this.chActive = showBunkerCrosshair;
        this.chEl.classList.toggle('active', showBunkerCrosshair);
      }
      if (showBunkerCrosshair) {
        const rx = Math.round(raw.mouse.x * 2) / 2;
        const ry = Math.round(raw.mouse.y * 2) / 2;
        if (rx !== this.lastChX || ry !== this.lastChY) {
          this.lastChX = rx;
          this.lastChY = ry;
          this.chEl.style.transform = `translate3d(${rx}px, ${ry}px, 0)`;
        }
      }

      const workMs = performance.now() - workStart;
      this.perf.endFrame(frameIntervalMs, workMs);
      this.raf = requestAnimationFrame(this.loop);
      return;
    }

    if (this.state === 'paused' && this.netRole === 'offline') {
      this.gamepad.finishFrame();
      this.syncCrosshair();
      if (this.renderDirty) {
        this.render();
        this.renderDirty = false;
      }
      this.raf = requestAnimationFrame(this.loop);
      return;
    }

    if (this.potg.active) {
      this.potg.updatePlayback(rawDt, this.gamepad.activeMode === 'gamepad', this.map);
      // Keep online host wall-clock auto-rematch check alive if a deadline was already active
      if (
        this.endedHandled &&
        this.mapVoteActive &&
        this.nextMatchAt > 0 &&
        this.netRole === 'host' &&
        this.net.inRoom &&
        Date.now() >= this.nextMatchAt
      ) {
        this.potg.stopPlayback(false);
        this.launchNextVotedMatch();
      }
    } else if (this.hitstop > 0) {
      this.hitstop = Math.max(0, this.hitstop - rawDt);
    } else {
      this.acc += rawDt;
      let steps = 0;
      while (this.acc >= FIXED_DT && steps < 3) {
        this.fixedUpdate(FIXED_DT);
        this.acc -= FIXED_DT;
        steps++;
        if (this.potg.active) {
          this.acc = 0;
          break;
        }
      }
      // Discard spiral-of-death backlog after background tab switches so frame pacing stays steady
      if (this.acc > FIXED_DT * 2) this.acc = 0;
    }

    this.gamepad.finishFrame();
    this.syncCrosshair();
    if (this.endedHandled && this.nextMatchAt > 0 && (this.netRole === 'host' || this.netRole === 'client')) {
      this.hud.updateEndCountdown(Math.max(0, Math.ceil((this.nextMatchAt - Date.now()) / 1000)));
    }
    // In Lobby Menu, pace background attract canvas at ~30 Hz (and pause repainting while heavy modals are open)
    // so Lobby UI & modals stay locked at 60 FPS; in live matches, render every native frame (60 / 120 / 144 Hz).
    if (this.state === 'menu') {
      const heavyModalOpen = Boolean(
        this.bunkerPreviewModal?.isOpen || this.profileModal?.isOpen || this.inboxModal?.isOpen || this.adminPanel?.isOpen,
      );
      if (!heavyModalOpen) {
        this.menuRenderAcc += rawDt;
        if (this.menuRenderAcc >= 1 / 30 || this.renderDirty) {
          this.menuRenderAcc = 0;
          this.renderDirty = false;
          this.render();
        }
      }
    } else {
      this.menuRenderAcc = 0;
      this.render();
    }

    const workMs = performance.now() - workStart;
    this.perf.endFrame(frameIntervalMs, workMs);
    this.perf.updateDevOverlay(
      rawDt,
      this.state !== 'menu',
      this.particles.list.length,
      this.world.projectiles.length,
      this.canvas.width,
      this.canvas.height,
      this.netRole !== 'offline' ? this.net.getDevNetSummary(Math.round(this.remoteInterp.getDelaySec() * 1000)) : '',
    );

    this.raf = requestAnimationFrame(this.loop);
  };

  private getLocalAimWorld(): { x: number; y: number } {
    if (this.gamepad.activeMode === 'gamepad') {
      return { x: this.gamepad.aimWorldX, y: this.gamepad.aimWorldY };
    }
    return this.camera.screenToWorld(this.input.mouseX, this.input.mouseY, this.dpr, this.canvas);
  }

  private getReticleScreenPos(): { x: number; y: number } {
    if (this.gamepad.activeMode === 'gamepad') {
      return this.camera.worldToScreen(this.gamepad.aimWorldX, this.gamepad.aimWorldY, this.dpr);
    }
    return { x: this.input.mouseX, y: this.input.mouseY };
  }

  private sampleLocalCommand(local: Stickman, dt: number): PlayerCommand {
    if (this.gamepad.activeMode === 'gamepad') {
      this.input.clearEdges();
      return this.gamepad.buildCommand(local, this.world, dt, this.profile.data.aimAssist ?? 'strong');
    }
    const aim = this.camera.screenToWorld(this.input.mouseX, this.input.mouseY, this.dpr, this.canvas);
    return this.input.buildCommand(aim.x, aim.y, local.slot);
  }

  private syncCrosshair(): void {
    const local = this.world.get(this.localId);
    const active = !this.potg.active && this.state === 'playing' && !!local && local.alive && this.world.match.phase !== 'ended';
    if (active !== this.chActive) {
      this.chActive = active;
      this.chEl.classList.toggle('active', active);
      if (active) {
        const pos = this.getReticleScreenPos();
        this.chEl.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0)`;
      }
    }
    if (!active || !local) return;

    if (this.gamepad.activeMode === 'gamepad') {
      const pos = this.getReticleScreenPos();
      const rx = Math.round(pos.x * 2) / 2;
      const ry = Math.round(pos.y * 2) / 2;
      if (rx !== this.lastChX || ry !== this.lastChY) {
        this.lastChX = rx;
        this.lastChY = ry;
        this.chEl.style.transform = `translate3d(${rx}px, ${ry}px, 0)`;
      }
    }
    const assistOn = this.gamepad.activeMode === 'gamepad' && this.gamepad.assistLocked;
    if (assistOn !== this.lastChAssist) {
      this.lastChAssist = assistOn;
      this.chEl.classList.toggle('assist-lock', assistOn);
    }
    const adsOn = local.aiming;
    if (adsOn !== this.lastChAds) {
      this.lastChAds = adsOn;
      this.chEl.classList.toggle('is-ads', adsOn);
    }
    const peakOn = local.aiming && local.crouching && local.grounded;
    if (peakOn !== this.lastChPeak) {
      this.lastChPeak = peakOn;
      this.chEl.classList.toggle('peak-focus', peakOn);
    }

    const r = this.hud.reticleState;
    const gap = Math.round(r.spread * 2) / 2;
    if (gap !== this.lastChGap) {
      this.lastChGap = gap;
      this.chEl.style.setProperty('--ch-gap', `${gap}px`);
    }
    if (local.rolling !== this.lastChLocked) {
      this.lastChLocked = local.rolling;
      this.chEl.classList.toggle('locked', local.rolling);
    }
    const ha = Math.round(r.hitAlpha * 20) / 20;
    if (ha !== this.lastChHitAlpha || r.hitRed !== this.lastChHitRed) {
      this.lastChHitAlpha = ha;
      this.lastChHitRed = r.hitRed;
      this.chHitEl.style.opacity = String(ha);
      this.chHitEl.style.color = r.hitRed ? '#ff3b47' : '#ffffff';
    }
  }

  private fixedUpdate(dt: number): void {
    const local = this.world.get(this.localId);

    if (this.netRole === 'client' && (this.state === 'playing' || this.state === 'paused')) {
      // Non-host online client: sequence-numbered prediction + 1-to-1 active input stream + remote interpolation
      let cmd = emptyCommand();
      if (local && this.state === 'playing' && this.world.match.phase !== 'ended') {
        cmd = this.sampleLocalCommand(local, dt);
        cmd.seq = ++this.clientInputSeq;

        // Attach a shared correlation nonce when throwing grenades or knives so the local predicted twin
        // matches and promotes seamlessly to the host's authoritative entity without duplication.
        const isThrowAction =
          cmd.throwKnife ||
          cmd.throwGrenade ||
          (local.isHoldingGrenade && cmd.firePressed);
        if (isThrowAction) {
          cmd.clientNonce = ++this.clientActionNonce;
        }

        // Latch edge-triggered actions until sent over the wire
        const ce = this.clientEdges;
        mergeCommandEdges(ce, cmd);

        const hasEdge =
          ce.jump ||
          ce.dropDown ||
          ce.upPressed ||
          ce.roll ||
          ce.firePressed ||
          ce.cancelGadget ||
          ce.reload ||
          ce.switchSlot >= 0 ||
          ce.throwKnife ||
          ce.throwGrenade ||
          ce.dropWeapon ||
          ce.deployTurret ||
          ce.callNuke;

        const prev = this.lastSentCmd;
        const heldChanged =
          !prev ||
          prev.moveX !== cmd.moveX ||
          prev.up !== cmd.up ||
          prev.down !== cmd.down ||
          prev.fire !== cmd.fire ||
          prev.ads !== cmd.ads ||
          prev.jumpHeld !== cmd.jumpHeld ||
          prev.spaceHeld !== cmd.spaceHeld;
        const activeBody =
          cmd.moveX !== 0 ||
          cmd.up ||
          cmd.down ||
          cmd.fire ||
          cmd.jumpHeld ||
          cmd.spaceHeld ||
          !local.grounded ||
          local.rolling ||
          Math.abs(local.vx) > 1.5 ||
          Math.abs(local.vy) > 1.5;
        const aimChanged = !prev || Math.hypot(cmd.aimX - prev.aimX, cmd.aimY - prev.aimY) > 1.5;

        this.netInputTimer -= dt;
        this.netIdleTimer -= dt;
        // Stream every 60 Hz tick while actively moving/airborne so host `ackSeq` aligns tick-for-tick;
        // throttle when completely stationary on the ground.
        if (hasEdge || heldChanged || activeBody || (aimChanged && this.netInputTimer <= 0) || this.netIdleTimer <= 0) {
          this.netInputTimer = 1 / CLIENT_INPUT_HZ;
          this.netIdleTimer = 0.16;
          const out: PlayerCommand = {
            ...cmd,
            seq: cmd.seq,
            rttMs: this.net.activePingMs,
            viewTime: this.remoteInterp.getViewTime(),
            clientNonce: ce.clientNonce,
            aimX: Math.round(cmd.aimX * 10) / 10,
            aimY: Math.round(cmd.aimY * 10) / 10,
            ads: cmd.ads,
            jump: ce.jump,
            dropDown: ce.dropDown,
            upPressed: ce.upPressed,
            roll: ce.roll,
            firePressed: ce.firePressed,
            cancelGadget: ce.cancelGadget,
            reload: ce.reload,
            switchSlot: ce.switchSlot,
            throwKnife: ce.throwKnife,
            throwGrenade: ce.throwGrenade,
            dropWeapon: ce.dropWeapon,
            deployTurret: ce.deployTurret,
            callNuke: ce.callNuke,
          };
          this.lastSentCmd = out;
          this.clientEdges = emptyCommand();
          this.net.sendInput(out);
        }
      } else {
        this.input.clearEdges();
      }

      // Predict local player movement & weapon feedback immediately at 60 FPS (records `{ seq, cmd, dt, x, y }`)
      this.world.predictLocalClient(local, cmd, dt);
      this.consumeEvents();

      // Time-stamped entity interpolation buffer (~85 ms delay, 75 ms max late-packet extrapolation)
      // for remote players and host-simulated bots
      this.remoteInterp.advance(dt);
      for (const p of this.world.players) {
        if (p.id === this.localId) continue;
        p.time += dt;
        p.switchT = Math.max(0, p.switchT - dt);
        p.recoil = Math.max(0, p.recoil - dt * 9);
        if ((p.onWall !== 0 || p.onLadder) && Math.abs(p.vy) > 5) p.climbPhase += dt * 13;
        if (p.alive) {
          const sample = this.remoteInterp.sample(p.id);
          if (sample) {
            p.x = sample.x;
            p.y = sample.y;
            p.aim = sample.aim;
          }
          if (p.grounded && !p.crouching && !p.rolling) p.runPhase += Math.abs(p.vx) * dt * 0.052;
        }
      }
    } else {
      const commands = this.cmdScratch;
      commands.clear();

      // Local player input (KBM pure manual aiming OR Gamepad with controller-only aim assist)
      if (local && this.state === 'playing' && this.world.match.phase !== 'ended') {
        const cmd = this.sampleLocalCommand(local, dt);
        commands.set(local.id, cmd);
      } else {
        this.input.clearEdges();
      }

      // Remote human players' inputs (tick-aligned FIFO queue when hosting an online room)
      if (this.netRole === 'host') {
        for (const [pid, st] of this.remoteQueues) {
          let stepCmd: PlayerCommand;
          if (st.queue.length > 0) {
            stepCmd = { ...st.queue.shift()! };
            mergeCommandEdges(stepCmd, st.pendingEdges);
            st.pendingEdges = emptyCommand();
            if (stepCmd.seq && stepCmd.seq > st.lastProcessedSeq) {
              st.lastProcessedSeq = stepCmd.seq;
            }
            st.lastCmd = stripCommandEdges(stepCmd);
          } else {
            stepCmd = { ...st.lastCmd };
            mergeCommandEdges(stepCmd, st.pendingEdges);
            st.pendingEdges = emptyCommand();
            const pl = this.world.get(pid);
            const inMotion =
              stepCmd.moveX !== 0 ||
              stepCmd.up ||
              stepCmd.down ||
              stepCmd.jumpHeld ||
              stepCmd.spaceHeld ||
              (!!pl && pl.alive && (!pl.grounded || pl.rolling || Math.abs(pl.vx) > 1.5 || Math.abs(pl.vy) > 1.5));
            if (inMotion) st.creditTicks = Math.min(3, st.creditTicks + 1);
            else st.creditTicks = 0;
          }
          this.world.setLastAckSeq(pid, st.lastProcessedSeq);
          commands.set(pid, stepCmd);
        }
      }

      // Bots
      const aiT0 = this.perf.devEnabled ? performance.now() : 0;
      for (let i = 0; i < this.bots.length; i++) {
        const bot = this.bots[i];
        commands.set(bot.id, bot.update(this.world, dt));
      }
      if (this.perf.devEnabled) this.perf.addAiMs(performance.now() - aiT0);

      const updT0 = this.perf.devEnabled ? performance.now() : 0;
      this.world.step(dt, commands);
      if ((this.netRole === 'host' || this.soloBridged) && this.world.events.length > 0) {
        this.net.sendWorldEvents(this.world.events);
      }
      this.consumeEvents();
      if (this.perf.devEnabled) this.perf.addUpdateMs(performance.now() - updT0);

      // Broadcast authoritative world snapshot at 30 Hz (~33.3 ms) when hosting or silently bridged to an Admin
      if (this.netRole === 'host' || this.soloBridged) {
        this.netSnapTimer -= dt;
        if (this.netSnapTimer <= 0) {
          this.netSnapTimer = 1 / HOST_SNAPSHOT_HZ;
          if (this.soloBridged || this.net.hasSnapshotConsumers()) {
            this.net.sendWorldState(this.world.serializeNet());
          }
        }
      }
    }

    if (this.state === 'playing' && this.dropHintT > 0) {
      this.dropHintT = Math.max(0, this.dropHintT - dt);
      if (local && local.dropT > 0) this.dropHintT = 0;
    }

    // 3-step anti-overstimulation match-start sequence (strictly suppressed in lobby/menu):
    // Step 1 (countdown > 3.0): translucent Mode Intro banner + mode voice
    // Step 2 (3.0 >= countdown > 0): 3... 2... 1... countdown with subtle SFX tick on each number
    // Step 3 (phase === 'live'): FIGHT! right as movement unlocks
    if (this.state === 'playing') {
      if (this.world.match.phase === 'countdown') {
        if (!this.matchIntroAnnounced) {
          this.matchIntroAnnounced = true;
          this.hud.showMatchStartBanner(this.world.mode, this.map.name, this.world.mirrorWeapon);
          this.audio.playImpactSting();
          this.announcer.playMode(this.world.mode);
        }
        const cd = this.world.match.countdown;
        if (cd <= 3.0 && cd > 0) {
          const tickNum = Math.ceil(cd);
          if (tickNum !== this.lastCountdownBeep) {
            this.lastCountdownBeep = tickNum;
            this.audio.countdownTick(tickNum);
          }
        }
      } else if (this.world.match.phase === 'live') {
        if (!this.fightAnnounced && this.countActiveFighters() >= 2) {
          this.fightAnnounced = true;
          this.announcer.play('fight');
        }
      }
    }

    // Match pacing voice cues (30s & 10s remaining — once per match when timer is actively running)
    const activeFightersNow = this.countActiveFighters();
    if (this.state === 'playing' && !this.endedHandled && this.world.match.phase === 'live' && activeFightersNow >= 2) {
      const tl = this.world.match.timeLeft;
      if (!this.announced30s && tl <= 30 && tl > 15) {
        this.announced30s = true;
        this.announcer.play('thirty_seconds');
      }
      if (!this.announced10s && tl <= 10 && tl > 0) {
        this.announced10s = true;
        this.announcer.play('ten_seconds');
      }
    }

    // Record rolling 25 Hz client-side snapshot ring buffer during countdown & live match (never lobby attract)
    if (this.state === 'playing' && !this.endedHandled) {
      this.potg.recordTick(this.world, dt);
    }

    // Track real active combat playtime (excludes menu, countdown, pause, spectating, and <2-fighter frozen online waiting)
    const waitingOnlineFreeze = this.netRole !== 'offline' && this.world.match.waitingForPlayers;
    if (
      this.state === 'playing' &&
      this.world.match.phase === 'live' &&
      local &&
      !this.isSpectating &&
      !this.isGhostSpectating &&
      !waitingOnlineFreeze
    ) {
      this.activePlaySec += dt;
      this.statCheckpointTimer += dt;
      // Periodic 30s safety checkpoint so sudden browser closures never lose career playtime or nukes
      if (this.statCheckpointTimer >= 30) {
        this.statCheckpointTimer = 0;
        this.flushMatchStats({ finalize: false });
      }
    }

    // Update FX & ragdolls
    for (const pr of this.world.projectiles) {
      if (pr.weaponId === 'rpg') {
        pr.trailT -= dt;
        if (pr.trailT <= 0) {
          pr.trailT = 0.025;
          this.particles.rocketTrail(pr.x, pr.y, pr.vx, pr.vy);
        }
      }
    }
    for (const pl of this.world.players) {
      if (pl.alive && pl.burnT > 0 && Math.random() < 0.35) {
        this.particles.add({
          kind: 'ember',
          x: pl.x + (Math.random() * 14 - 7),
          y: pl.y - 14 - Math.random() * 26,
          vx: Math.random() * 36 - 18,
          vy: -60 - Math.random() * 70,
          life: 0.24,
          size: 2.6,
          color: Math.random() < 0.5 ? '#fde047' : '#f97316',
        });
      }
    }
    if (this.map.hasLava) this.particles.lavaAmbient(this.map.lava, dt);
    this.particles.motes({ x: this.camera.left, y: this.camera.top, w: this.camera.viewW, h: this.camera.viewH }, dt);
    this.particles.update(dt);
    const ragIters = this.perf.budget.ragdollIters;
    const rvl = this.camera.left - 220;
    const rvr = this.camera.left + this.camera.viewW + 220;
    const rvt = this.camera.top - 220;
    const rvb = this.camera.top + this.camera.viewH + 220;
    for (let i = 0; i < this.ragdolls.length; i++) {
      const r = this.ragdolls[i];
      const rp = r.pts[1];
      const onScreen = !rp || (rp.x >= rvl && rp.x <= rvr && rp.y >= rvt && rp.y <= rvb);
      r.update(dt, this.map.solids, this.map.lava, onScreen ? ragIters : 4);
    }
    let ragWrite = 0;
    for (let i = 0; i < this.ragdolls.length; i++) {
      if (!this.ragdolls[i].dead) this.ragdolls[ragWrite++] = this.ragdolls[i];
    }
    this.ragdolls.length = ragWrite;

    // Camera tracking
    if (this.state === 'menu') {
      const target = this.world.players.find((p) => p.alive);
      const tx = target ? target.x * 0.55 + this.map.width * 0.225 : this.map.width / 2;
      const ty = target ? target.y * 0.55 + 760 * 0.45 : 780;
      this.camera.update(dt, tx, ty, tx, ty, this.map.width, this.map.height, false);
      // Restart attract skirmish if ended
      if (this.world.match.phase === 'ended' && this.world.match.endT > 2) {
        this.world = this.createWorld('tdm', true);
      }
    } else {
      const isPureSpectator = !local && this.netRole !== 'offline';
      const isDead = !!local && !local.alive && this.world.match.phase === 'live';
      this.hud.setDeathTint(isDead);
      let focus: Stickman | undefined = local;
      if (isDead || isPureSpectator) {
        let spec = this.world.get(this.spectateId);
        if (!spec || !spec.alive || spec.disconnected || spec.id === this.localId) {
          const alive = this.world.players.filter((p) => p.alive && !p.disconnected && p.id !== this.localId);
          spec = alive.length > 0 ? pick(alive) : undefined;
          this.spectateId = spec ? spec.id : -1;
        }
        focus = spec ?? local;
      } else {
        this.spectateId = -1;
      }
      if (focus) {
        const isLocalFocus = focus === local;
        const ox = isLocalFocus && this.netRole === 'client' ? this.world.localVisualOffX : 0;
        const oy = isLocalFocus && this.netRole === 'client' ? this.world.localVisualOffY : 0;
        const aim = this.getLocalAimWorld();
        const lookAhead = isLocalFocus && focus.alive && this.world.match.phase !== 'ended';
        let adsLookAheadPx = 0;
        if (lookAhead && focus.aiming) {
          const wid = focus.weapon.def.id;
          adsLookAheadPx = wid === 'sniper' ? 110 : wid === 'dmr' ? 95 : 58;
        }
        this.camera.update(
          dt,
          focus.x + ox,
          focus.y + oy - 24,
          aim.x,
          aim.y,
          this.map.width,
          this.map.height,
          lookAhead,
          adsLookAheadPx,
        );
      }
    }

    this.hud.update(dt, local);
    this.chat.update(dt);
    // Low-HP / decaying Sentry Turret visual smoke & spark puffs
    for (const tr of this.world.turrets) {
      if (tr.hp < tr.maxHp * 0.45) {
        tr.smokeT -= dt;
        if (tr.smokeT <= 0) {
          tr.smokeT = tr.hp < tr.maxHp * 0.22 ? 0.14 : 0.28;
          this.particles.dust(tr.x + (Math.random() * 14 - 7), tr.y - TURRET_HEAD_Y_OFF - 2, 1, 0);
          if (Math.random() < 0.55) {
            this.particles.add({
              kind: 'ember',
              x: tr.x + (Math.random() * 12 - 6),
              y: tr.y - TURRET_HEAD_Y_OFF,
              vx: Math.random() * 110 - 55,
              vy: -60 - Math.random() * 80,
              life: 0.24,
              size: 2.2,
              color: Math.random() < 0.5 ? '#fde047' : '#f97316',
            });
          }
        }
      }
    }
    if (this.state === 'playing' && this.netRole !== 'client') {
      this.botChat.update(this.world, dt, (id) => this.getBotLevel(id), (msg) => this.chat.push(msg));
    }
    if (this.net.inRoom || this.net.hiddenSoloCode) {
      this.telemetryTimer -= dt;
      if (this.telemetryTimer <= 0) {
        this.telemetryTimer = 2.5;
        this.net.sendTelemetry(this.net.activePingMs, local?.kills ?? 0, local ? Math.ceil(local.hp) : null, this.profile.level);
      }
    }
    if ((this.tabHeld || this.gpTabHeld) && this.state === 'playing') {
      this.tabUpdateT -= dt;
      if (this.tabUpdateT <= 0) {
        this.tabUpdateT = 0.25;
        this.hud.setTabBoard(
          true,
          this.world,
          this.localId,
          this.profile.level,
          this.netRole === 'offline' ? 0 : this.net.activePingMs,
          this.playerLevels,
          this.netRole === 'offline' ? 'local' : this.net.transportMode,
          this.netRole === 'host',
        );
      }
    }

    // Match end handling & coin payout
    if (
      (this.state === 'playing' || this.state === 'paused') &&
      this.world.match.phase === 'ended' &&
      !this.endedHandled &&
      this.world.match.result
    ) {
      this.endedHandled = true;
      if (this.state === 'paused') this.state = 'playing';
      this.input.enabled = false;
      this.input.matchActive = false;
      this.canvas.classList.remove('playing');
      const res = this.world.match.result;
      const breakdown = this.awardMatchRewards(local, res);
      this.tracker.onMatchEnd();
      const isOnline = this.netRole === 'host' || this.netRole === 'client';
      // Keep timer dormant while Play of the Game plays so the full 15s Map Vote begins right after POTG
      this.resetMapVoteState();
      const unlockedKits = this.profile.data.unlockedKits;
      const openFinalScoreboard = (): void => {
        if (this.state === 'menu') return;
        this.chat.setVisible(true);
        this.audio.coin();
        this.announcer.reset();
        if (res.draw || res.invalidMatch) {
          this.announcer.play('draw');
        } else if (local && !this.isSpectating && !this.isGhostSpectating) {
          const localWon =
            res.mode === 'tdm' || res.mode === 'ctf'
              ? res.winnerTeam === local.team
              : res.winnerId === local.id;
          this.announcer.play(localWon ? 'victory' : 'defeat');
        }

        // Start 15-second Post-Match Map (+ FFA Mirror Weapon) Voting window (wall-clock synced for online rooms)
        this.mapVoteActive = true;
        const isMirrorMode = this.world.mode === 'mirror';
        if (this.netRole === 'host' || this.netRole === 'offline') {
          this.nextMatchAt = Date.now() + POST_MATCH_VOTE_SEC * 1000;
          this.mapVoteTotalVoters = this.getHumanVoterCount();
          if (isMirrorMode) {
            this.weaponVoteOptions = pickMirrorWeaponOptions(this.world.mirrorWeapon, 4);
            this.weaponVotes.clear();
            this.weaponVoteCounts = {};
            this.localWeaponVote = null;
            this.weaponVoteWinning = null;
          }
          if (this.netRole === 'host') {
            this.world.nextMatchAt = this.nextMatchAt;
            res.nextMatchAt = this.nextMatchAt;
            this.net.sendWorldState(this.world.serializeNet());
            this.refreshAndBroadcastMapVotes();
          }
        } else {
          if (this.nextMatchAt <= 0) {
            this.nextMatchAt =
              this.world.nextMatchAt > 0
                ? this.world.nextMatchAt
                : Date.now() + POST_MATCH_VOTE_SEC * 1000;
          }
          if (this.mapVoteTotalVoters <= 1 && this.net.room) {
            this.mapVoteTotalVoters = Math.max(1, this.net.room.players.length);
          }
          if (isMirrorMode && this.weaponVoteOptions.length === 0) {
            this.weaponVoteOptions = pickMirrorWeaponOptions(this.world.mirrorWeapon, 4);
          }
        }

        const initialSecs = Math.max(0, Math.ceil((this.nextMatchAt - Date.now()) / 1000));
        this.hud.showEndOverlay(
          this.world,
          res,
          this.localId,
          breakdown,
          {
            onPlayAgain: () => {
              // Host / Solo "Force Start": immediately resolve winning map (& weapon) & launch next match
              this.launchNextVotedMatch();
            },
            onLobby: () => {
              this.resetMapVoteState();
              this.toLobby();
            },
            onQuickKitChange: isOnline
              ? (kid: KitId) => {
                  if (!this.profile.hasKit(kid)) return;
                  this.profile.selectKit(kid);
                  void flushCloudProfileSync(this.profile);
                  if (this.net.inRoom) this.net.updateMember({ kit: kid });
                  this.audio.ui();
                }
              : undefined,
          },
          this.netRole,
          initialSecs,
          isOnline ? { current: this.profile.data.kit, unlocked: unlockedKits } : undefined,
          {
            currentMap: this.map.id,
            mode: this.world.mode,
            counts: this.mapVoteCounts,
            localVote: this.localMapVote,
            totalVoters: this.mapVoteTotalVoters,
            canVote: !this.isGhostSpectating,
            onVote: (mapId: MapId) => this.submitLocalMapVote(mapId),
          },
          isMirrorMode
            ? {
                currentWeapon: this.world.mirrorWeapon ?? 'ar',
                options: this.weaponVoteOptions,
                counts: this.weaponVoteCounts,
                localVote: this.localWeaponVote,
                totalVoters: this.mapVoteTotalVoters,
                canVote: !this.isGhostSpectating,
                onVote: (weaponId: WeaponId) => this.submitLocalWeaponVote(weaponId),
              }
            : undefined,
        );
      };

      // Play Cinematic "PLAY OF THE GAME" Replay before final scoreboard if any valid kill clip was captured
      if (this.potg.hasClip()) {
        this.hud.hideModal();
        this.chEl.classList.remove('active');
        this.chActive = false;
        this.chat.setVisible(false);
        this.hud.setDeathTint(false);
        this.hud.setTabBoard(false);
        this.hud.setNukeButtonVisible(false);
        this.hud.setSpectateBackVisible(false);
        this.hud.setNetBadgeVisible(false);
        this.tabHeld = false;
        this.gpTabHeld = false;
        this.announcer.reset();
        this.announcer.play('play_of_the_game');
        if (!this.potg.startPlayback(this.gamepad.activeMode === 'gamepad', openFinalScoreboard)) {
          openFinalScoreboard();
        }
      } else {
        openFinalScoreboard();
      }
    }

    // Wall-clock 15-second Post-Match Map Vote countdown (Solo & Online; tab-throttle proof)
    if (this.endedHandled && this.mapVoteActive && this.nextMatchAt > 0) {
      if (this.netRole === 'client' && this.world.nextMatchAt > 0 && this.world.nextMatchAt !== this.nextMatchAt) {
        this.nextMatchAt = this.world.nextMatchAt;
      }
      const secsLeft = Math.max(0, Math.ceil((this.nextMatchAt - Date.now()) / 1000));
      this.hud.updateEndCountdown(secsLeft);
      if (Date.now() >= this.nextMatchAt) {
        if ((this.netRole === 'host' && this.net.inRoom) || this.netRole === 'offline') {
          this.launchNextVotedMatch();
        }
      }
    }
  }

  private resetMapVoteState(): void {
    this.nextMatchAt = 0;
    this.mapVoteActive = false;
    this.mapVotes.clear();
    this.mapVoteCounts = {};
    this.localMapVote = null;
    this.mapVoteTotalVoters = 1;
    this.mapVoteWinning = null;
    this.weaponVoteOptions = [];
    this.weaponVotes.clear();
    this.weaponVoteCounts = {};
    this.localWeaponVote = null;
    this.weaponVoteWinning = null;
  }

  /** Human-only voter count (bots NEVER vote; Ghost Spectators excluded). */
  private getHumanVoterCount(): number {
    if (this.netRole === 'offline') return 1;
    return Math.max(1, this.net.room?.players.length ?? 1);
  }

  private isValidVoteOption(mapId: MapId): boolean {
    if (!MAP_LIST.some((m) => m.id === mapId)) return false;
    if (this.world.mode === 'ctf' && mapId === 'sandbox') return false;
    return true;
  }

  private submitLocalMapVote(mapId: MapId): void {
    if (!this.endedHandled || !this.mapVoteActive || this.isGhostSpectating) return;
    if (!this.isValidVoteOption(mapId)) return;
    this.localMapVote = mapId;
    this.audio.ui();
    if (this.netRole === 'client') {
      this.net.sendMapVote(mapId);
      this.hud.updateMapVoteUI(this.mapVoteCounts, this.localMapVote, this.mapVoteTotalVoters, this.mapVoteWinning);
      return;
    }
    const voterKey = this.netRole === 'host' ? this.net.socketId || 'host' : 'local';
    this.mapVotes.set(voterKey, mapId);
    this.refreshAndBroadcastMapVotes();
  }

  private handleRemoteMapVote(socketId: string, mapId: MapId): void {
    if (this.netRole !== 'host' || !this.endedHandled) return;
    if (!this.isValidVoteOption(mapId)) return;
    this.mapVotes.set(socketId, mapId);
    this.refreshAndBroadcastMapVotes();
  }

  private submitLocalWeaponVote(weaponId: WeaponId): void {
    if (!this.endedHandled || !this.mapVoteActive || this.isGhostSpectating || this.world.mode !== 'mirror') return;
    if (!this.weaponVoteOptions.includes(weaponId)) return;
    this.localWeaponVote = weaponId;
    this.audio.ui();
    if (this.netRole === 'client') {
      this.net.sendWeaponVote(weaponId);
      this.hud.updateWeaponVoteUI(
        this.weaponVoteOptions,
        this.weaponVoteCounts,
        this.localWeaponVote,
        this.mapVoteTotalVoters,
        this.weaponVoteWinning,
      );
      return;
    }
    const voterKey = this.netRole === 'host' ? this.net.socketId || 'host' : 'local';
    this.weaponVotes.set(voterKey, weaponId);
    this.refreshAndBroadcastMapVotes();
  }

  private handleRemoteWeaponVote(socketId: string, weaponId: WeaponId): void {
    if (this.netRole !== 'host' || !this.endedHandled || this.world.mode !== 'mirror') return;
    if (!this.weaponVoteOptions.includes(weaponId)) return;
    this.weaponVotes.set(socketId, weaponId);
    this.refreshAndBroadcastMapVotes();
  }

  private refreshAndBroadcastMapVotes(): void {
    const counts: Partial<Record<MapId, number>> = {};
    for (const mapId of this.mapVotes.values()) {
      if (!this.isValidVoteOption(mapId)) continue;
      counts[mapId] = (counts[mapId] ?? 0) + 1;
    }
    this.mapVoteCounts = counts;
    this.mapVoteTotalVoters = this.getHumanVoterCount();
    this.hud.updateMapVoteUI(counts, this.localMapVote, this.mapVoteTotalVoters, this.mapVoteWinning);

    const isMirror = this.world.mode === 'mirror';
    let wCounts: Partial<Record<WeaponId, number>> | undefined;
    if (isMirror && this.weaponVoteOptions.length > 0) {
      wCounts = {};
      for (const wid of this.weaponVotes.values()) {
        if (!this.weaponVoteOptions.includes(wid)) continue;
        wCounts[wid] = (wCounts[wid] ?? 0) + 1;
      }
      this.weaponVoteCounts = wCounts;
      this.hud.updateWeaponVoteUI(
        this.weaponVoteOptions,
        wCounts,
        this.localWeaponVote,
        this.mapVoteTotalVoters,
        this.weaponVoteWinning,
      );
    }

    if (this.netRole === 'host') {
      this.net.sendMapVoteState({
        counts,
        nextMatchAt: this.nextMatchAt,
        totalVoters: this.mapVoteTotalVoters,
        winningMap: this.mapVoteWinning,
        weaponOptions: isMirror ? this.weaponVoteOptions : undefined,
        weaponCounts: wCounts,
        winningWeapon: isMirror ? this.weaponVoteWinning : undefined,
      });
    }
  }

  /** Resolves next FFA Mirror weapon from human votes (ties & 0-vote fallback pick uniformly at random). */
  private resolveVotedWeapon(): WeaponId | undefined {
    if (this.world.mode !== 'mirror') return undefined;
    const pool = this.weaponVoteOptions.length > 0
      ? this.weaponVoteOptions
      : pickMirrorWeaponOptions(this.world.mirrorWeapon, 4);
    const counts = new Map<WeaponId, number>();
    let maxVotes = 0;
    for (const wid of this.weaponVotes.values()) {
      if (!pool.includes(wid)) continue;
      const next = (counts.get(wid) ?? 0) + 1;
      counts.set(wid, next);
      if (next > maxVotes) maxVotes = next;
    }
    if (maxVotes === 0) return pick(pool);
    const tied: WeaponId[] = [];
    for (const [id, c] of counts) {
      if (c === maxVotes) tied.push(id);
    }
    return pick(tied);
  }

  /**
   * Resolves the next playable map strictly from human votes:
   * - Highest vote count wins.
   * - Ties among 2+ options break uniformly at random.
   * - Zero votes falls back to a random eligible map (avoiding repeating the last played map).
   * - If `'random'` wins, rolls uniformly across all eligible playable maps.
   */
  private resolveVotedMap(): PlayableMapId {
    const pool: PlayableMapId[] = this.world.mode === 'ctf' ? CTF_MAPS : PLAYABLE_MAPS;
    const counts = new Map<MapId, number>();
    let maxVotes = 0;
    for (const mapId of this.mapVotes.values()) {
      if (!this.isValidVoteOption(mapId)) continue;
      const next = (counts.get(mapId) ?? 0) + 1;
      counts.set(mapId, next);
      if (next > maxVotes) maxVotes = next;
    }

    if (maxVotes === 0) {
      const fresh = pool.filter((m) => m !== this.map.id);
      return pick(fresh.length > 0 ? fresh : pool);
    }

    const tied: MapId[] = [];
    for (const [id, c] of counts) {
      if (c === maxVotes) tied.push(id);
    }
    const chosen = pick(tied);
    if (chosen === 'random') {
      return pick(pool);
    }
    return chosen;
  }

  private launchNextVotedMatch(): void {
    if (!this.endedHandled || !this.mapVoteActive) return;
    this.mapVoteActive = false;
    this.nextMatchAt = 0;
    const winner = this.resolveVotedMap();
    const winnerWeapon = this.resolveVotedWeapon();
    this.mapVoteWinning = winner;
    if (winnerWeapon) this.weaponVoteWinning = winnerWeapon;
    if (this.netRole === 'host' && this.net.inRoom) {
      this.refreshAndBroadcastMapVotes();
      this.startOnlineAsHost(false, winner, winnerWeapon);
    } else if (this.netRole === 'offline') {
      this.startMatch(false, winner, winnerWeapon);
    } else {
      this.toLobby();
    }
  }

  private resetMatchStatFlushes(): void {
    this.matchNukes = 0;
    this.matchMultiKills = 0;
    this.flushedKills = 0;
    this.flushedDeaths = 0;
    this.flushedHeadshots = 0;
    this.flushedNukes = 0;
    this.flushedTimeSec = 0;
    this.flushedKitPlay = false;
    this.statCheckpointTimer = 0;
  }

  /**
   * Flushes any unflushed kills/deaths/headshots/nukes/timePlayedSec deltas from the active match
   * into Profile + Supabase (for BOTH online and solo/bot matches), preventing double-counting and
   * ensuring early leaves, restarts, or tab closes never discard career stats.
   */
  private flushMatchStats(opts: {
    finalize: boolean;
    won?: boolean;
    isValidMatch?: boolean;
    tooFewFighters?: boolean;
  }): void {
    const local = this.localId >= 0 ? this.world.get(this.localId) : undefined;
    if (!local || this.isSpectating || this.isGhostSpectating) return;

    const totalKills = Math.max(0, local.kills);
    const totalDeaths = Math.max(0, local.deaths);
    const totalHeadshots = Math.max(0, local.headshots);
    const totalNukes = Math.max(this.matchNukes, local.nukesCalled);
    const totalTimeSec = Math.max(
      this.flushedTimeSec,
      Math.floor(this.activePlaySec),
      opts.finalize && this.activePlaySec >= 1 ? Math.round(this.activePlaySec) : 0,
    );

    const dKills = Math.max(0, totalKills - this.flushedKills);
    const dDeaths = Math.max(0, totalDeaths - this.flushedDeaths);
    const dHeadshots = Math.max(0, totalHeadshots - this.flushedHeadshots);
    const dNukes = Math.max(0, totalNukes - this.flushedNukes);
    const dTimeSec = Math.max(0, totalTimeSec - this.flushedTimeSec);

    const blockInvalidEnd = Boolean(opts.tooFewFighters);
    const addMatch = opts.finalize && !blockInvalidEnd && Boolean(opts.isValidMatch) ? 1 : 0;
    const addWin = opts.finalize && !blockInvalidEnd && Boolean(opts.won) ? 1 : 0;
    const recordKit = opts.finalize && !blockInvalidEnd && !this.flushedKitPlay && (totalTimeSec >= 5 || totalKills > 0 || totalDeaths > 0);

    if (dKills === 0 && dDeaths === 0 && dHeadshots === 0 && dNukes === 0 && dTimeSec === 0 && addMatch === 0 && addWin === 0 && !recordKit) {
      return;
    }

    this.flushedKills = totalKills;
    this.flushedDeaths = totalDeaths;
    this.flushedHeadshots = totalHeadshots;
    this.flushedNukes = totalNukes;
    this.flushedTimeSec = totalTimeSec;
    if (recordKit) this.flushedKitPlay = true;

    this.profile.recordStatsDelta({
      kills: dKills,
      deaths: dDeaths,
      headshots: dHeadshots,
      nukes: dNukes,
      timePlayedSec: dTimeSec,
      matches: addMatch,
      wins: addWin,
      kit: this.matchKitUsed,
      recordKitDeployment: recordKit,
    });

    if (!this.profile.isGuest && this.profile.userId) {
      void syncCareerStatsToCloud(this.profile);
    }
  }

  recordLocalNuke(): void {
    this.matchNukes++;
    // Flush nuke immediately so even if the nuke ends the match or player leaves right away, it's never lost
    this.flushMatchStats({ finalize: false });
    this.notifyAchievements(evaluateAchievements(this.profile));
  }

  private notifyAchievements(unlocked: AchievementDef[]): void {
    if (!unlocked || unlocked.length === 0) return;
    this.achToast.push(unlocked);
    this.audio.coin();
  }

  private advanceAchievement(metric: AchievementMetric, delta = 1): void {
    if (delta <= 0) return;
    const newlyUnlocked = recordAchievementMetric(this.profile, metric, delta);
    this.notifyAchievements(newlyUnlocked);
  }

  private isBotOnlyMatch(): boolean {
    return !this.world.players.some((p) => !p.isBot && p.id !== this.localId);
  }

  /**
   * Computes bot-difficulty XP & Strekas scaling:
   * - Offline / solo bot-only matches (and host-run bot-heavy online rooms where bots outnumber other humans):
   *   EASY = 0.5×, NORMAL = 1.0×, HARD = 1.35×.
   * - Pure human-vs-human or human-majority online PvP lobbies: always 1.0× (never penalizes PvP!).
   */
  private getBotDifficultyRewardInfo(): { applied: boolean; difficulty?: BotDifficulty; mult: number } {
    let otherHumans = 0;
    let botCount = 0;
    for (const p of this.world.players) {
      if (p.id === this.localId) continue;
      if (p.isBot) botCount++;
      else otherHumans++;
    }
    if (botCount === 0) return { applied: false, mult: 1 };
    const isBotOnly = otherHumans === 0;
    const isHostBotHeavy = this.netRole === 'host' && botCount > otherHumans + 1;
    if (!isBotOnly && !isHostBotHeavy) return { applied: false, mult: 1 };
    const difficulty = this.matchBotDifficulty ?? this.profile.data.botDifficulty ?? 'normal';
    return { applied: true, difficulty, mult: BOT_DIFF_REWARD_MULT[difficulty] };
  }

  /** Records live Daily Mission progress for the local active player (bot kills & solo matches count). */
  private advanceMission(metric: MissionMetric, delta = 1): void {
    if (delta <= 0) return;
    const newlyCompleted = this.profile.recordMissionProgress(metric, delta);
    for (const def of newlyCompleted) {
      this.hud.pushCallout('MISSION COMPLETE', def.title.toUpperCase(), '#4ade80');
      this.audio.coin();
    }
  }

  private awardMatchRewards(local: Stickman | undefined, res: NonNullable<World['match']['result']>): CoinBreakdown {
    // Pure spectators (including Ghost Spectators) earn 0 Strekas/XP/stats for the match
    if (!local || this.isSpectating || this.isGhostSpectating) {
      return {
        spectated: true,
        activeSec: 0,
        timeCoins: 0,
        kills: 0,
        killCoins: 0,
        headshots: 0,
        headshotCoins: 0,
        kdRatio: 0,
        kdBonus: 0,
        winBonus: 0,
        total: 0,
        xpEarned: 0,
      };
    }

    const kills = local.kills;
    const headshots = local.headshots;
    const deaths = local.deaths;
    const kdRatio = kills / Math.max(1, deaths);
    const activeSec = Math.max(0, Math.floor(this.activePlaySec));
    const totalFighters = this.world.players.length;
    const isBotOnly = this.isBotOnlyMatch();
    const combatMult = isBotOnly ? BOT_ONLY_MULT : 1;
    const diffInfo = this.getBotDifficultyRewardInfo();
    const diffMult = diffInfo.mult;

    const tooFewFighters = totalFighters < 2 || Boolean(res.invalidMatch);
    const tooShort = activeSec < MIN_VALID_MATCH_SEC;
    const isValidMatch = !tooFewFighters && !tooShort;

    const rawWon =
      !res.draw &&
      (((res.mode === 'tdm' || res.mode === 'ctf') && res.winnerTeam === local.team) ||
        (res.mode !== 'tdm' && res.mode !== 'ctf' && res.winnerId === local.id));
    const won = isValidMatch && rawWon;

    // 1. Minimal time-based participation: 1 Streka per 30 full active seconds (capped at 4 for 120s)
    const timeBlocks = isValidMatch ? Math.min(COIN_TIME_MAX, Math.floor(activeSec / 30)) : 0;
    const timeCoins = Math.round(timeBlocks * COIN_TIME_PER_30S * diffMult);

    // 2. Skill-based combat payouts (blocked entirely when < 2 fighters)
    const killCoins = tooFewFighters ? 0 : Math.round(kills * COIN_KILL * combatMult * diffMult);
    const headshotCoins = tooFewFighters ? 0 : Math.round(headshots * COIN_HS * combatMult * diffMult);

    // 3. Tiered K/D performance bonus (valid match + at least 3 kills + positive K/D >= 1.5)
    let baseKdCoins = 0;
    let baseKdXp = 0;
    if (isValidMatch && kills >= 3) {
      if (kdRatio >= 3.0) {
        baseKdCoins = 24;
        baseKdXp = 120;
      } else if (kdRatio >= 2.0) {
        baseKdCoins = 16;
        baseKdXp = 80;
      } else if (kdRatio >= 1.5) {
        baseKdCoins = 8;
        baseKdXp = 45;
      }
    }
    const kdBonus = Math.round(baseKdCoins * combatMult * diffMult);

    // 4. Modest conditional win Strekas (online PvP only); XP & Strekas scale by bot difficulty when playing bots
    const winBonus = won && !isBotOnly ? Math.round(COIN_WIN_PVP * diffMult) : 0;
    const baseMatchXp = isValidMatch ? XP_MATCH_COMPLETE : 0;
    const winXp = won ? XP_WIN : 0;
    const multiKillXp = this.matchMultiKills * XP_MULTIKILL;

    const total = tooFewFighters ? 0 : timeCoins + killCoins + headshotCoins + kdBonus + winBonus;
    const rawXp =
      baseMatchXp +
      kills * XP_KILL +
      headshots * XP_HS +
      multiKillXp +
      baseKdXp +
      winXp +
      timeBlocks * XP_TIME_PER_30S +
      this.pickupXp;
    const xpEarned = tooFewFighters ? 0 : Math.round(rawXp * diffMult);

    let newLevel = this.profile.level;
    let levelsGained = 0;
    let levelUpStrekas = 0;
    let levelUpFreeCrates = 0;
    if (xpEarned > 0) {
      const xpRes = this.profile.addXp(xpEarned);
      newLevel = xpRes.newLevel;
      levelsGained = xpRes.levelsGained;
      levelUpStrekas = xpRes.strekasAwarded;
      levelUpFreeCrates = xpRes.freeCratesAwarded;
      if (xpRes.levelsGained > 0) {
        this.menu.showLevelUpToast(xpRes);
        this.hud.pushCallout(
          `LEVEL UP! LV. ${xpRes.newLevel}`,
          `+${xpRes.strekasAwarded} STREKAS`,
          '#f5b942',
        );
      }
    }
    if (total > 0) {
      this.profile.addCoins(total);
    }

    // Advance end-of-match Daily Missions & Career Achievements (bot matches & online matches both count)
    if (!tooFewFighters) {
      if (isValidMatch) this.advanceMission('matches_played', 1);
      if (won) this.advanceMission('matches_won', 1);
      if (won && res.mode === 'gungame') {
        this.advanceMission('gungame_wins', 1);
        this.advanceAchievement('gungame_wins', 1);
      }
      if (won && res.mode === 'mirror') {
        this.advanceAchievement('mirror_wins', 1);
      }
      if (won && res.mode === 'lms') {
        this.advanceAchievement('lms_wins', 1);
      }
    }

    // Persist all remaining career stats (online AND solo/bot matches) using monotonic delta tracking
    this.flushMatchStats({
      finalize: true,
      won,
      isValidMatch,
      tooFewFighters,
    });
    this.notifyAchievements(evaluateAchievements(this.profile));
    if (!this.profile.isGuest && this.profile.userId) {
      void flushCloudProfileSync(this.profile);
    }

    // Dynamic end-of-round bot GG reactions (rate-limited, cleanly tagged as BOT)
    if (this.netRole !== 'client') {
      this.botChat.onMatchEnd(this.world, (id) => this.getBotLevel(id));
    }

    const invalidReason = tooFewFighters
      ? 'Need 2+ fighters for match rewards & wins'
      : tooShort
        ? 'Under 15s played — time, K/D & win bonuses disabled'
        : undefined;

    return {
      invalidReason,
      isBotOnly,
      botDifficulty: diffInfo.applied ? diffInfo.difficulty : undefined,
      rewardMult: diffInfo.applied ? diffInfo.mult : undefined,
      activeSec,
      timeCoins,
      kills,
      killCoins,
      headshots,
      headshotCoins,
      kdRatio,
      kdBonus,
      winBonus,
      total,
      xpEarned,
      newLevel,
      levelsGained,
      levelUpStrekas,
      levelUpFreeCrates,
      multiKills: this.matchMultiKills,
    };
  }

  private panAndVol(x: number, y: number): { vol: number; pan: number } {
    const dx = x - this.camera.x;
    const dy = y - this.camera.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    this.panVolScratch.vol = this.state === 'menu' ? 0 : clamp(1 - d / 1350, 0, 1);
    this.panVolScratch.pan = clamp(dx / 600, -1, 1);
    return this.panVolScratch;
  }

  private consumeEvents(): void {
    const events = this.world.events;
    if (!events.length) return;
    this.world.events = [];
    const authoritative = this.netRole !== 'client';
    for (const e of events) this.handleEvent(e, authoritative);
  }

  private handleEvent(e: GameEvent, authoritative = true): void {
    switch (e.type) {
      case 'shot': {
        const def = WEAPONS[e.weaponId];
        const shooter = this.world.get(e.shooterId);
        this.particles.muzzle(e.x, e.y, e.angle, def.kind);
        if (shooter) {
          const sh = shooter.shoulder();
          const portDist = def.grip + (def.kind === 'pistol' ? 3 : 6);
          const ejX = sh.x + Math.cos(e.angle) * portDist;
          const ejY = sh.y + Math.sin(e.angle) * portDist - 2;
          this.particles.shell(ejX, ejY, shooter.facing, def.kind, e.angle);
        }
        const { vol, pan } = this.panAndVol(e.x, e.y);
        this.audio.shot(e.weaponId, vol * 0.75, pan);
        if (e.shooterId === this.localId) {
          const heavyKick =
            e.weaponId === 'shotgun' ||
            e.weaponId === 'sniper' ||
            e.weaponId === 'deagle' ||
            e.weaponId === 'revolver' ||
            e.weaponId === 'rpg' ||
            e.weaponId === 'gl';
          const kickScale = heavyKick ? def.shake * 7.8 : def.shake * 4.2;
          this.camera.kick(-Math.cos(e.angle), -Math.sin(e.angle), kickScale);
          this.camera.shake(def.shake * (heavyKick ? 0.3 : 0.16));
          // Subtle dry metallic warning click on the last ~25% (or <= 2) rounds (skipped on continuous flamer stream)
          if (shooter && !shooter.weapon.isMelee && shooter.weapon.def.id !== 'flamer' && shooter.weapon.def.mag > 0) {
            const lowThresh = Math.max(2, Math.ceil(shooter.weapon.def.mag * 0.25));
            if (shooter.weapon.ammo <= lowThresh) {
              this.audio.lowAmmoClick(shooter.weapon.ammo / shooter.weapon.def.mag);
            }
          }
        }
        break;
      }
      case 'hit': {
        const { vol, pan } = this.panAndVol(e.x, e.y);
        if (e.weaponId !== 'flamer' && e.weaponId !== 'gl' && e.weaponId !== 'rpg') {
          const heavyTracer =
            e.weaponId === 'sniper' || e.weaponId === 'revolver' || e.weaponId === 'deagle' || e.weaponId === 'dmr';
          this.particles.tracer(e.fromX, e.fromY, e.x, e.y, heavyTracer);
          if (this.state === 'playing' && !this.endedHandled) {
            this.potg.recordTracer(e.fromX, e.fromY, e.x, e.y, heavyTracer);
          }
        }
        if (e.headshot) {
          this.particles.headshotBurst(e.x, e.y, e.dirX, e.dirY, false);
        } else if (e.shieldHit) {
          this.particles.shieldHit(e.x, e.y, e.dirX, e.dirY);
        } else if (e.weaponId === 'flamer') {
          this.particles.add({
            kind: 'ember',
            x: e.x,
            y: e.y,
            vx: e.dirX * 80 + (Math.random() * 60 - 30),
            vy: -70 - Math.random() * 60,
            life: 0.25,
            size: 3.2,
            color: Math.random() < 0.5 ? '#fde047' : '#f97316',
          });
        } else {
          this.particles.blood(e.x, e.y, e.dirX, e.dirY, 10);
        }
        this.audio.flesh(vol, pan);
        if (e.attackerId === this.localId) {
          this.hud.hitMarker(e.headshot, false);
          this.audio.hit(e.headshot, e.headshot ? 0.85 : 0.7);
          if (e.weaponId === 'knife') this.hitstop = Math.max(this.hitstop, 0.045);
          if (e.headshot) {
            this.particles.text(e.x, e.y - 26, `HEADSHOT! -${e.damage}`, '#ffd166', true);
          } else {
            this.particles.text(e.x, e.y - 18, `-${e.damage}`, e.shieldHit ? '#7dd3fc' : '#f8fafc', false);
          }
          if (
            this.state === 'playing' &&
            this.isActiveLocalPlayer &&
            !this.endedHandled &&
            this.world.match.phase === 'live' &&
            e.victimId !== this.localId &&
            e.damage > 0
          ) {
            const dmg = Math.round(e.damage);
            this.advanceMission('damage_total', dmg);
            if (e.weaponId === 'ar' || e.weaponId === 'smg' || e.weaponId === 'dmr' || e.weaponId === 'lmg') {
              this.advanceMission('damage_rifle_smg', dmg);
            }
          }
        }
        if (e.victimId === this.localId) {
          this.hud.onLocalDamaged(e.damage);
          this.camera.shake(clamp(e.damage / 110, 0.14, 0.45));
          this.camera.kick(e.dirX, e.dirY, 3);
        }
        break;
      }
      case 'impact': {
        const { vol, pan } = this.panAndVol(e.x, e.y);
        const heavyTracer =
          e.weaponId === 'sniper' || e.weaponId === 'revolver' || e.weaponId === 'deagle' || e.weaponId === 'dmr';
        this.particles.tracer(e.fromX, e.fromY, e.x, e.y, heavyTracer);
        if (this.state === 'playing' && !this.endedHandled) {
          this.potg.recordTracer(e.fromX, e.fromY, e.x, e.y, heavyTracer);
        }
        this.particles.impact(e.x, e.y, e.nx, e.ny);
        this.audio.impact(vol, pan);
        break;
      }
      case 'kill': {
        const victim = this.world.get(e.victimId);
        const killer = e.killerId >= 0 ? this.world.get(e.killerId) : undefined;
        if (victim) {
          const maxRags = this.perf.budget.maxRagdolls;
          if (maxRags > 0) {
            const pose = computePose(victim.poseInput());
            if (this.ragdolls.length >= maxRags) {
              this.ragdolls.shift();
            }
            this.ragdolls.push(
              new Ragdoll(pose, { skin: victim.skin, team: victim.team }, victim.vx, victim.vy, e.dirX, e.dirY, e.force, e.headshot, e.cause),
            );
          }
          if (e.cause !== 'lava') {
            if (e.headshot) {
              this.particles.headshotBurst(victim.x, victim.y - 34, e.dirX, e.dirY, true);
            } else {
              this.particles.blood(victim.x, victim.y - 30, e.dirX, e.dirY, 16);
            }
          }
          this.hud.pushKill({
            killerId: killer ? killer.id : -1,
            killer: killer ? killer.name : 'LAVA',
            killerTeam: killer ? killer.team : 0,
            killerIsBot: Boolean(killer?.isBot),
            victimId: victim.id,
            victim: victim.name,
            victimTeam: victim.team,
            victimIsBot: Boolean(victim.isBot),
            cause: e.cause,
            headshot: e.headshot,
          });
          if (this.state === 'playing' && this.netRole !== 'client' && this.world.match.phase === 'live') {
            let mkCount = 1;
            if (killer && killer.id !== victim.id) {
              const nowSec = performance.now() / 1000;
              const prevMk = this.botMultiKill.get(killer.id);
              mkCount = prevMk && nowSec - prevMk.at <= 1.6 ? prevMk.count + 1 : 1;
              this.botMultiKill.set(killer.id, { count: mkCount, at: nowSec });
            }
            this.botChat.onKill(
              this.world,
              killer,
              victim,
              e.cause,
              e.headshot,
              mkCount,
              (id) => this.getBotLevel(id),
            );
          }
        }
        const prevVictimStreak = this.playerStreaks.get(e.victimId) ?? 0;
        this.playerStreaks.set(e.victimId, 0);
        if (victim && e.cause !== 'nuke' && (this.state === 'playing' || this.state === 'paused') && !this.endedHandled) {
          this.potg.recordKill(this.world, killer, victim, e.cause, e.headshot, e.dirX, e.dirY, e.force, prevVictimStreak);
        }
        if (e.victimId === this.localId) {
          this.localKillStreak = 0;
          this.localMultiKillCount = 0;
          // Immediately jump death camera to the killer if alive
          if (killer && killer.alive && killer.id !== this.localId) {
            this.spectateId = killer.id;
          } else {
            const alive = this.world.players.filter((p) => p.alive && p.id !== this.localId);
            this.spectateId = alive.length > 0 ? pick(alive).id : -1;
          }
        }
        const isLocalLiveKiller =
          this.canAnnounce &&
          this.isActiveLocalPlayer &&
          !this.endedHandled &&
          this.world.match.phase === 'live' &&
          e.killerId === this.localId &&
          e.killerId !== e.victimId;

        if (e.killerId >= 0 && e.killerId !== e.victimId) {
          this.playerStreaks.set(e.killerId, (this.playerStreaks.get(e.killerId) ?? 0) + 1);
          if (!this.matchFirstBloodDone) {
            // Always consume First Blood on the very first kill overall (even by a bot/remote player)
            // so a later local kill never triggers it retroactively.
            this.matchFirstBloodDone = true;
            if (isLocalLiveKiller) {
              this.announcer.play('first_blood');
              this.hud.pushCallout('FIRST BLOOD', 'FIRST KILL OF THE MATCH', '#ff4d4f');
            }
          }
        }
        if (isLocalLiveKiller && victim) {
          this.hud.hitMarker(e.headshot, true);
          this.hud.onLocalKill(victim.name, e.headshot);
          this.audio.kill();
          if (e.headshot) this.audio.hit(true, 0.9);
          this.camera.shake(e.headshot ? 0.36 : 0.28);
          this.hitstop = Math.max(this.hitstop, e.headshot ? 0.062 : 0.03);
          const popDiff = this.getBotDifficultyRewardInfo().mult;
          const popMult = (this.isBotOnlyMatch() ? BOT_ONLY_MULT : 1) * popDiff;
          const popKill = Math.round(COIN_KILL * popMult);
          const popHs = Math.round((COIN_KILL + COIN_HS) * popMult);
          this.particles.text(
            victim.x,
            victim.y - 58,
            e.headshot ? `+${popHs} HEADSHOT!` : `+${popKill} KILL`,
            e.headshot ? '#ff3b47' : '#f5b942',
            true,
          );

          // Multi-kill window (1.0s / 1000ms max between consecutive local kills)
          const nowSec = performance.now() / 1000;
          if (nowSec - this.localMultiKillAt <= 1.0) this.localMultiKillCount++;
          else this.localMultiKillCount = 1;
          this.localMultiKillAt = nowSec;
          if (this.localMultiKillCount >= 2) this.matchMultiKills++;
          if (this.localMultiKillCount === 2) {
            this.announcer.play('double_kill');
            this.hud.pushCallout('DOUBLE KILL', '2× MULTI-KILL', '#f5b942');
            this.advanceMission('double_kills', 1);
            this.advanceAchievement('double_kills', 1);
          } else if (this.localMultiKillCount === 3) {
            this.announcer.play('triple_kill');
            this.hud.pushCallout('TRIPLE KILL', '3× MULTI-KILL', '#fb923c');
          } else if (this.localMultiKillCount === 4) {
            this.announcer.play('quad_kill');
            this.hud.pushCallout('QUAD KILL', '4× MULTI-KILL', '#ff4d4f');
          } else if (this.localMultiKillCount >= 5) {
            this.announcer.play('ultra_kill');
            this.hud.pushCallout('ULTRA KILL', `${this.localMultiKillCount}× RAMPAGE`, '#e879f9');
          }

          // Local kill streaks without dying (3 / 5 / 8)
          this.localKillStreak++;
          if (this.localKillStreak === 3) {
            this.announcer.play('killing_spree');
            this.hud.pushCallout('KILLING SPREE', '3 KILL STREAK', '#4ade80');
          } else if (this.localKillStreak === 5) {
            this.announcer.play('unstoppable');
            this.hud.pushCallout('UNSTOPPABLE', '5 KILL STREAK', '#22d3ee');
            this.advanceMission('streak_5', 1);
            this.advanceAchievement('streak_5', 1);
          } else if (this.localKillStreak === 8) {
            this.announcer.play('godlike');
            this.hud.pushCallout('GODLIKE', '8 KILL STREAK', '#facc15');
          }

          // Daily Mission & Career Achievement live combat progress (bot & human kills both count)
          const killDist = killer ? Math.hypot(victim.x - killer.x, victim.y - killer.y) : 0;
          this.advanceMission('kills', 1);
          if (e.headshot) {
            this.advanceMission('headshots', 1);
            if (e.cause === 'sniper') {
              this.advanceMission('sniper_headshots', 1);
              this.advanceAchievement('sniper_headshots', 1);
            }
          }
          if (killer) {
            const airborne = !killer.grounded && killer.onWall === 0 && !killer.onLadder;
            if (airborne) {
              this.advanceMission('airborne_kills', 1);
              this.advanceAchievement('airborne_kills', 1);
            }
            if (killer.jetpacking || (killer.hasJetpack && !killer.grounded)) {
              this.advanceMission('jetpack_kills', 1);
              this.advanceAchievement('jetpack_kills', 1);
            }
            if (killer.crouching) this.advanceMission('crouch_kills', 1);
            if (killer.aiming) this.advanceMission('ads_kills', 1);
            if (killer.crouching && killer.aiming && killer.grounded) {
              this.advanceMission('crouch_ads_kills', 1);
            }
          }
          if (e.cause === 'knife') {
            this.advanceMission('melee_kills', 1);
            this.advanceAchievement('knife_kills', 1);
            if (killDist > 72 || (killer && !killer.hasKnife)) {
              this.advanceMission('knife_throw_kills', 1);
              this.advanceAchievement('knife_throw_kills', 1);
            }
          } else if (e.cause === 'shotgun') {
            this.advanceAchievement('shotgun_kills', 1);
            if (killDist <= 280) this.advanceMission('shotgun_close_kills', 1);
          } else if (e.cause === 'sniper') {
            this.advanceAchievement('sniper_kills', 1);
          } else if (e.cause === 'grenade') {
            this.advanceMission('frag_kills', 1);
            this.advanceAchievement('frag_kills', 1);
          } else if (e.cause === 'gl' || e.cause === 'rpg' || e.cause === 'flamer') {
            this.advanceMission('power_weapon_kills', 1);
            this.advanceAchievement('power_weapon_kills', 1);
          } else if (
            e.cause === 'pistol' ||
            e.cause === 'lpistol' ||
            e.cause === 'mpistol' ||
            e.cause === 'revolver' ||
            e.cause === 'deagle'
          ) {
            this.advanceMission('pistol_kills', 1);
            this.advanceAchievement('pistol_kills', 1);
          } else if (e.cause === 'ar' || e.cause === 'smg') {
            this.advanceAchievement('rifle_smg_kills', 1);
          } else if (e.cause === 'dmr') {
            this.advanceMission('dmr_kills', 1);
            this.advanceAchievement('rifle_smg_kills', 1);
          } else if (e.cause === 'lmg') {
            this.advanceMission('lmg_kills', 1);
            this.advanceAchievement('rifle_smg_kills', 1);
          }

          // Visual-only special badges (no .mp3 required)
          if (e.cause === 'knife') {
            this.hud.pushCallout('HUMILIATION', 'MELEE ELIMINATION', '#f43f5e');
          } else if (prevVictimStreak >= 3) {
            this.hud.pushCallout('SHUTDOWN', `ENDED ${victim.name.toUpperCase()}'S STREAK`, '#38bdf8');
          }
        }
        break;
      }
      case 'reload':
        if (e.id === this.localId) {
          const lp = this.world.get(this.localId);
          this.audio.reload(lp?.weapon.def.reload ?? 1.4, lp?.weapon.def.id);
        }
        break;
      case 'gungame': {
        if (
          this.canAnnounce &&
          this.isActiveLocalPlayer &&
          !this.endedHandled &&
          this.world.match.phase === 'live' &&
          e.id === this.localId
        ) {
          const wName = WEAPONS[e.weaponId].name.toUpperCase();
          this.audio.gunTierUp();
          if (e.tier >= e.total - 1) {
            this.hud.pushCallout('FINAL TIER', `TIER ${e.total}/${e.total} • ${wName}`, '#facc15');
          } else {
            this.hud.announceNuke(`⬆ TIER ${e.tier + 1}/${e.total} • ${wName}`, false);
          }
        }
        break;
      }
      case 'dryfire':
        if (e.id === this.localId) this.audio.dry();
        break;
      case 'roll': {
        const p = this.world.get(e.id);
        if (p) {
          this.particles.dust(p.x, p.y, 6, -p.rollDir);
          const { vol, pan } = this.panAndVol(p.x, p.y);
          this.audio.whoosh(vol * 0.7, pan);
        }
        break;
      }
      case 'rollend': {
        const p = this.world.get(e.id);
        if (p && p.grounded) this.particles.dust(p.x, p.y, 4, p.rollDir * 0.5);
        break;
      }
      case 'wallpush': {
        const p = this.world.get(e.id);
        if (p) {
          // Spawn dust + boot sparks right at the wall foot contact point
          this.particles.wallDust(p.x + e.wallDir * 10, p.y - 10, -e.wallDir, e.jump);
          if (e.jump) {
            const { vol, pan } = this.panAndVol(p.x, p.y);
            this.audio.whoosh(vol * 0.45, pan);
          }
        }
        break;
      }
      case 'jump': {
        const p = this.world.get(e.id);
        if (p) this.particles.dust(p.x, p.y, e.double ? 5 : 3);
        break;
      }
      case 'land': {
        const p = this.world.get(e.id);
        if (p) {
          this.particles.landingDust(p.x, p.y, e.speed);
          if (e.speed > 500) {
            const { vol, pan } = this.panAndVol(p.x, p.y);
            this.audio.thud(vol * 0.6, pan);
          }
        }
        break;
      }
      case 'slash': {
        const p = this.world.get(e.id);
        if (p) {
          const { vol, pan } = this.panAndVol(p.x, p.y);
          this.audio.whoosh(vol, pan);
        }
        break;
      }
      case 'lava': {
        this.particles.lavaSplash(e.x, e.y);
        const { vol, pan } = this.panAndVol(e.x, e.y);
        this.audio.sizzle(vol * 0.85, pan);
        break;
      }
      case 'cratebreak': {
        const alreadyPredicted =
          authoritative && this.netRole === 'client' && this.world.consumeDedupCrateBreak(e.crateId);
        if (!alreadyPredicted) {
          const { vol, pan } = this.panAndVol(e.x, e.y);
          if (e.blue) {
            this.particles.blueCrateShatter(e.x, e.y);
            this.audio.metalCrateBreak(vol, pan);
          } else {
            this.particles.woodSplinters(e.x, e.y);
            this.audio.woodBreak(vol, pan);
          }
        }
        if (
          authoritative &&
          !e.blue &&
          this.state === 'playing' &&
          this.isActiveLocalPlayer &&
          !this.endedHandled &&
          this.world.match.phase === 'live' &&
          e.byPlayerId === this.localId
        ) {
          this.advanceMission('crates_broken', 1);
          this.advanceAchievement('crates_broken', 1);
        }
        break;
      }
      case 'balloonpop': {
        const alreadyPredicted =
          authoritative && this.netRole === 'client' && this.world.consumeDedupBalloonPop(e.airdropId);
        if (!alreadyPredicted) {
          this.particles.balloonPop(e.x, e.y);
          const { vol, pan } = this.panAndVol(e.x, e.y);
          this.audio.balloonPop(vol, pan);
        }
        if (
          authoritative &&
          this.state === 'playing' &&
          this.isActiveLocalPlayer &&
          !this.endedHandled &&
          this.world.match.phase === 'live' &&
          e.byPlayerId === this.localId
        ) {
          this.advanceMission('balloons_popped', 1);
          this.advanceAchievement('balloons_popped', 1);
        }
        break;
      }
      case 'pickup': {
        if (e.id === this.localId) {
          const alreadyPredicted =
            authoritative && this.netRole === 'client' && this.world.consumeDedupPickup(e.pickupId);
          if (!alreadyPredicted) {
            this.particles.text(e.x, e.y, e.label, e.color, true);
            this.audio.coin();
          }
          if (authoritative) {
            this.pickupXp += XP_PICKUP;
            if (
              this.state === 'playing' &&
              this.isActiveLocalPlayer &&
              !this.endedHandled &&
              this.world.match.phase === 'live'
            ) {
              this.advanceAchievement('pickups_collected', 1);
              if (e.label.includes('HP') || e.label.includes('SHIELD')) {
                this.advanceMission('pickups_heal_shield', 1);
              }
            }
          }
        }
        break;
      }
      case 'jetpack': {
        const p = this.world.get(e.id);
        if (p?.jetpackOverheated) {
          this.particles.dust(e.x, e.y, 1, 0);
        } else {
          this.particles.jetpackExhaust(e.x, e.y, p?.vx ?? 0, p?.vy ?? 0);
          const { vol, pan } = this.panAndVol(e.x, e.y);
          this.audio.jetpack(vol, pan);
        }
        break;
      }
      case 'knifethrow': {
        const p = this.world.get(e.id);
        if (p) {
          p.triggerThrowAnim();
          const { vol, pan } = this.panAndVol(p.x, p.y);
          this.audio.whoosh(vol * 0.85, pan);
        }
        break;
      }
      case 'explosion': {
        this.particles.explosion(e.x, e.y);
        if (this.state === 'playing' && !this.endedHandled) {
          this.potg.recordExplosion(e.x, e.y, e.r);
        }
        const { vol, pan } = this.panAndVol(e.x, e.y);
        this.audio.explosion(vol, pan);
        if (vol > 0.1) {
          this.camera.shake(vol * (e.r > 200 ? 0.72 : 0.52));
          const edx = this.camera.x - e.x;
          const edy = this.camera.y - e.y;
          const elen = Math.sqrt(edx * edx + edy * edy) || 1;
          this.camera.kick(edx / elen, edy / elen, vol * (e.r > 200 ? 4.2 : 2.8));
        }
        break;
      }
      case 'smokepop': {
        this.particles.smokePop(e.x, e.y);
        const { vol, pan } = this.panAndVol(e.x, e.y);
        this.audio.smokePop(vol, pan);
        break;
      }
      case 'nukeready': {
        if (e.id === this.localId) {
          this.audio.nukeReady();
          this.hud.announceNuke('☢ 5-KILL STREAK: TACTICAL NUKE READY — PRESS [N]', false);
        }
        break;
      }
      case 'nukecalled': {
        // Always record local player's nuke BEFORE audio/banner guards (even if paused or match ends on same tick)
        if (this.isActiveLocalPlayer && e.callerId === this.localId) {
          this.recordLocalNuke();
        }
        if (!this.canAnnounce || this.endedHandled) break;
        this.audio.nukeSiren();
        this.announcer.play('nuke');
        this.camera.shake(0.55);
        this.hud.announceNuke(`☢ TACTICAL NUKE INCOMING — CALLED BY ${e.callerName.toUpperCase()}!`, true);
        break;
      }
      case 'turretdeploy': {
        const alreadyPredicted =
          authoritative && this.netRole === 'client' && e.ownerId === this.localId && this.world.consumeDedupTurretDeploy();
        if (!alreadyPredicted) {
          const owner = this.world.get(e.ownerId);
          owner?.triggerDeployAnim();
          const { vol, pan } = this.panAndVol(e.x, e.y);
          this.audio.turretDeploy(vol, pan);
          this.particles.turretDeployFX(e.x, e.y);
        }
        break;
      }
      case 'turretshot': {
        const { vol, pan } = this.panAndVol(e.x, e.y);
        this.audio.turretShot(vol, pan);
        this.particles.muzzle(e.x, e.y, e.angle, 'smg');
        this.particles.tracer(e.x, e.y, e.toX, e.toY, false);
        if (this.state === 'playing' && !this.endedHandled) {
          this.potg.recordTracer(e.x, e.y, e.toX, e.toY, false);
        }
        break;
      }
      case 'turretdestroy': {
        const { vol, pan } = this.panAndVol(e.x, e.y);
        this.audio.turretDestroy(vol, pan);
        this.particles.explosion(e.x, e.y);
        this.particles.impact(e.x, e.y, 0, -1);
        if (vol > 0.12) this.camera.shake(vol * 0.25);
        break;
      }
      case 'flag': {
        if (!this.canAnnounce || this.endedHandled || this.world.mode !== 'ctf' || this.world.match.phase !== 'live') break;
        const flagKey = `${e.action}:${e.team}:${e.playerId}`;
        const nowSec = performance.now() / 1000;
        if (flagKey === this.lastFlagCueKey && nowSec - this.lastFlagCueAt < 0.4) break;
        this.lastFlagCueKey = flagKey;
        this.lastFlagCueAt = nowSec;
        this.audio.flagEvent(e.action);
        const flagName = e.team === 1 ? 'RED FLAG' : 'BLUE FLAG';
        const col = e.team === 1 ? '#ff6b6d' : '#60a5fa';
        if (e.action === 'capture') {
          this.announcer.play('flag_captured');
          this.hud.announceNuke(`⚑ ${e.playerName.toUpperCase()} CAPTURED THE ${flagName}! (+1)`, false);
          this.particles.text(e.x, e.y - 60, 'FLAG CAPTURED! +1', '#ffd166', true);
          this.camera.shake(0.24);
          if (this.isActiveLocalPlayer && e.playerId === this.localId) {
            this.advanceMission('ctf_captures', 1);
            this.advanceAchievement('ctf_captures', 1);
          }
          if (this.netRole !== 'client') {
            this.botChat.onFlagCapture(this.world, e.playerId, (id) => this.getBotLevel(id));
          }
        } else if (e.action === 'pickup') {
          this.announcer.play('flag_taken');
          this.hud.announceNuke(`⚑ ${e.playerName.toUpperCase()} STOLE THE ${flagName}!`, true);
          this.particles.text(e.x, e.y - 54, `${flagName} TAKEN!`, col, true);
        } else if (e.action === 'return') {
          this.announcer.play('flag_returned');
          this.hud.announceNuke(`⚑ ${flagName} RETURNED TO BASE`, false);
          this.particles.text(e.x, e.y - 54, `${flagName} RETURNED`, col, false);
        } else {
          this.announcer.play('flag_dropped');
          this.particles.text(e.x, e.y - 44, `${flagName} DROPPED`, col, false);
        }
        break;
      }
      case 'switch':
      case 'spawn':
        break;
    }
  }

  // ================================================================ render
  private render(): void {
    const ctx = this.ctx;
    if (this.potg.active) {
      const showTeam = this.world.mode === 'tdm' || this.world.mode === 'ctf';
      this.potg.render(ctx, this.canvas, this.map, this.camera, showTeam, this.lastRawDt);
      return;
    }
    const t = this.world.time;

    // Apply purely visual reconciliation offset around rendering on non-host client (never mutates physics state)
    const localRef = this.netRole === 'client' ? this.world.get(this.localId) : undefined;
    const vox = localRef && localRef.alive ? this.world.localVisualOffX : 0;
    const voy = localRef && localRef.alive ? this.world.localVisualOffY : 0;
    if (localRef && (vox !== 0 || voy !== 0)) {
      localRef.x += vox;
      localRef.y += voy;
    }

    try {
      // 1. World space (viewport-cropped static map + zero per-frame composite-op switches)
      this.camera.apply(ctx);

      // Keep the local player's rendered aim & facing locked to the exact camera transform used this frame
      const localForAim = this.world.get(this.localId);
      if (localForAim && localForAim.alive && !localForAim.rolling && this.state === 'playing' && this.world.match.phase !== 'ended') {
        const aimW = this.getLocalAimWorld();
        const sh = localForAim.shoulder();
        localForAim.aim = Math.atan2(aimW.y - sh.y, aimW.x - sh.x);
        localForAim.facing = aimW.x >= localForAim.x ? 1 : -1;
      }

      const mapT0 = this.perf.devEnabled ? performance.now() : 0;
      this.map.renderBackground(ctx, this.camera);
      this.map.renderGeometry(ctx, t, this.camera);

      // Viewport culling bounds (160px safety margin so capes/weapons/explosions never pop at edges)
      const vl = this.camera.left - 160;
      const vr = this.camera.left + this.camera.viewW + 160;
      const vt = this.camera.top - 160;
      const vb = this.camera.top + this.camera.viewH + 160;

      this.particles.renderDecals(ctx, vl, vt, vr, vb);
      if (this.perf.devEnabled) this.perf.addMapMs(performance.now() - mapT0);

      const entT0 = this.perf.devEnabled ? performance.now() : 0;
      // CTF flag bases & planted/dropped flags
      for (const fl of this.world.flags) {
        drawFlagBase(ctx, fl, t);
        drawWorldFlag(ctx, fl, t);
      }

      // Breakable wooden crates, blue balloon airdrop crates, sentry turrets & ground pickups (viewport culled)
      for (const c of this.world.crates) {
        if (c.x + c.w < vl || c.x > vr || c.y + c.h < vt || c.y > vb) continue;
        drawBreakableCrate(ctx, c);
      }
      for (const a of this.world.airdrops) drawAirdropCrate(ctx, a, t);
      const localTurretRef = this.world.get(this.localId);
      for (const tr of this.world.turrets) {
        const friendly =
          tr.ownerId === this.localId ||
          Boolean(localTurretRef && (this.world.mode === 'tdm' || this.world.mode === 'ctf') && tr.team === localTurretRef.team);
        drawSentryTurret(ctx, tr, t, friendly);
      }
      if (this.world.pendingTurretPreview) {
        drawSentryTurret(ctx, this.world.pendingTurretPreview, t, true, true);
      }
      for (const pk of this.world.pickups) {
        if (pk.x < vl || pk.x > vr || pk.y < vt || pk.y > vb) continue;
        drawPickup(ctx, pk, t);
      }

      // Ragdolls (culled when off-screen)
      for (const r of this.ragdolls) {
        const rp = r.pts[1];
        if (rp && (rp.x < vl || rp.x > vr || rp.y < vt || rp.y > vb)) continue;
        r.render(ctx);
      }

      // Live projectiles, thrown knives, grenades & falling nuke warheads
      this.renderProjectiles(ctx, vl, vt, vr, vb);
      for (const g of this.world.grenades) drawGrenade(ctx, g);
      for (const nb of this.world.nukeBombs) drawNukeBomb(ctx, nb);

      // Stickmen + lightweight dodge-roll afterimage ghosts (viewport culled)
      const local = this.world.get(this.localId);
      if (this.state === 'playing' && local && local.alive) {
        if (local.isHoldingGrenade && !local.rolling && !local.holstered) {
          this.renderGrenadeTrajectory(ctx, local, t);
        }
        if (local.grounded && local.ground?.oneWay) {
          this.renderDropThroughCue(ctx, local, t);
        }
      }
      const showTeam = this.world.mode === 'tdm' || this.world.mode === 'ctf';
      const clothDt = this.lastRawDt || FIXED_DT;
      const perfB = this.perf.budget;
      const skipClothThisFrame = perfB.clothStepEvery > 1 && (this.perf.frameCounter & 1) === 1;
      for (const p of this.world.players) {
        if (!p.alive) continue;
        p.stepVisualAnim(clothDt);
        if (p.x < vl || p.x > vr || p.y < vt || p.y > vb) continue;
        for (const g of p.rollGhosts) {
          const a = (g.life / g.maxLife) * 0.18;
          drawStickmanGhost(ctx, g.pose, p.skin.color, a);
        }
        const pose = computePose(p.poseInput());
        p.backSim.step(p.skin.backGear, pose.neck, pose.hip, pose.facing, p.vx, p.vy, t, clothDt * (skipClothThisFrame ? 1 : perfB.clothStepEvery), {
          rolling: p.rolling,
          recoil: Math.max(p.recoil, p.visualRecoil),
          maxNodes: perfB.maxClothNodes,
          skipSim: skipClothThisFrame && p.id !== this.localId,
          squash: p.visualSquash,
          jetpacking: p.jetpacking,
        });
        const protectAlpha = p.spawnProtect > 0 ? 0.55 + 0.35 * Math.sin(t * 24) : 1;
        drawStickman(ctx, pose, {
          skin: p.skin,
          team: p.team,
          alpha: protectAlpha,
          flash: p.flash > 0 ? p.flash / 0.12 : 0,
          hasJetpack: p.hasJetpack,
          jetpacking: p.jetpacking,
          carryingFlag: p.carryingFlag,
          backSim: p.backSim,
        });
        if (this.state !== 'menu') {
          const isLocal = p.id === this.localId;
          const hostile = local ? this.world.hostile(local, p) : false;
          drawNameTag(ctx, p, showTeam, isLocal, hostile);
          if (isLocal && p.hasJetpack && p.jetpackHeat > 0.02) {
            const bw = 28;
            const bx = p.x - bw / 2;
            const by = p.y - p.h - 24;
            ctx.fillStyle = 'rgba(0,0,0,0.6)';
            ctx.fillRect(bx, by, bw, 3);
            ctx.fillStyle = p.jetpackOverheated ? '#ff4d4f' : p.jetpackHeat > 0.72 ? '#ff9f43' : '#22d3ee';
            ctx.fillRect(bx, by, bw * p.jetpackHeat, 3);
          }
        }
      }

      // Thrown knives drawn after stickmen so blades stuck in bodies remain clearly visible
      for (const k of this.world.knives) drawThrownKnife(ctx, k, t);

      // Dense Smoke Grenade clouds rendered AFTER stickmen & name-tags so they physically block line of sight
      for (const sc of this.world.smokes) drawSmokeCloud(ctx, sc, t);
      if (this.perf.devEnabled) this.perf.addEntitiesMs(performance.now() - entT0);

      const fxT0 = this.perf.devEnabled ? performance.now() : 0;
      this.particles.render(ctx, vl, vt, vr, vb);
      this.particles.renderGlow(ctx, vl, vt, vr, vb);
      this.particles.renderText(ctx);
      if (this.perf.devEnabled) this.perf.addParticlesMs(performance.now() - fxT0);

      // 2. Screen space (HUD) — crosshair is GPU-composited DOM element for zero lag
      const hudT0 = this.perf.devEnabled ? performance.now() : 0;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      if (this.state !== 'menu') {
        const isPureSpec = !local && this.netRole !== 'offline';
        const specTarget = (local && !local.alive) || isPureSpec ? this.world.get(this.spectateId) : undefined;
        const retPos = this.getReticleScreenPos();
        this.hudInputState.gamepadConnected = this.gamepad.connected;
        this.hudInputState.inputMode = this.gamepad.activeMode;
        this.hudInputState.glyphs = this.gamepad.glyphs;
        this.hudInputState.compactMobile = this.mobileCompact;
        this.hud.render(
          ctx,
          this.cssW,
          this.cssH,
          this.world,
          local,
          retPos.x,
          retPos.y,
          this.profile.coins,
          false,
          false,
          specTarget?.alive ? specTarget.name : '',
          this.netRole === 'offline' ? 0 : this.net.activePingMs,
          this.netRole === 'offline' ? 'local' : this.net.transportMode,
          this.netRole === 'host',
          this.hudInputState,
        );
        // Draw subtle reload arc directly in canvas only while reloading
        if (this.state === 'playing' && local && local.alive && local.weapon.reloading) {
          const w = local.weapon;
          const r = Math.round(this.hud.reticleState.spread) + 14;
          ctx.save();
          ctx.strokeStyle = 'rgba(0,0,0,0.5)';
          ctx.lineWidth = 3.5;
          ctx.beginPath();
          ctx.arc(retPos.x, retPos.y, r, 0, Math.PI * 2);
          ctx.stroke();
          ctx.strokeStyle = '#f5b942';
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.arc(retPos.x, retPos.y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * w.reloadProgress);
          ctx.stroke();
          ctx.restore();
        }
      }
      if (this.perf.devEnabled) this.perf.addHudMs(performance.now() - hudT0);
    } finally {
      if (localRef && (vox !== 0 || voy !== 0)) {
        localRef.x -= vox;
        localRef.y -= voy;
      }
    }
  }

  private renderGrenadeTrajectory(ctx: CanvasRenderingContext2D, p: Stickman, time: number): void {
    const isSmoke = p.slot === 4;
    const col = isSmoke ? '#38bdf8' : '#fb923c';
    const sh = p.shoulder();
    let gx = sh.x + Math.cos(p.aim) * 12;
    let gy = sh.y + Math.sin(p.aim) * 12;
    let gvx = Math.cos(p.aim) * GRENADE_THROW_SPEED + p.vx * 0.25;
    let gvy = Math.sin(p.aim) * GRENADE_THROW_SPEED - 110;
    const stepDt = 0.032;
    const solids = this.world.getSolids();

    ctx.save();
    ctx.fillStyle = col;
    let landX = gx;
    let landY = gy;
    let landed = false;

    for (let i = 0; i < 34; i++) {
      gvy = Math.min(gvy + 920 * stepDt, 1100);
      const nx = gx + gvx * stepDt;
      const ny = gy + gvy * stepDt;
      const wallHit = raycast(solids, gx, gy, nx, ny);
      if (wallHit) {
        landX = wallHit.x;
        landY = wallHit.y;
        landed = true;
        break;
      }
      if (pointInSolid(solids, nx, ny, true)) {
        landX = nx;
        landY = ny;
        landed = true;
        break;
      }
      gx = nx;
      gy = ny;
      landX = gx;
      landY = gy;
      ctx.globalAlpha = Math.max(0.14, 0.78 - i * 0.019);
      const r = i % 2 === 0 ? 2.2 : 1.5;
      ctx.beginPath();
      ctx.arc(gx, gy, r, 0, Math.PI * 2);
      ctx.fill();
    }

    if (landed) {
      const pulse = 8 + Math.sin(time * 9) * 1.8;
      ctx.globalAlpha = 0.78;
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(landX, landY, pulse, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Subtle pulsing downward chevron beneath player's feet when standing on a drop-through platform. */
  private renderDropThroughCue(ctx: CanvasRenderingContext2D, p: Stickman, time: number): void {
    const bob = Math.sin(time * 5.2) * 1.5;
    const baseAlpha = p.crouching ? 0.72 : 0.36 + 0.16 * Math.sin(time * 5.2);
    const cx = p.x;
    const cy = p.y + 5.5 + bob;

    ctx.save();
    ctx.globalAlpha = baseAlpha;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const drawChevrons = () => {
      ctx.beginPath();
      ctx.moveTo(cx - 4.5, cy - 2);
      ctx.lineTo(cx, cy + 2.2);
      ctx.lineTo(cx + 4.5, cy - 2);
      ctx.moveTo(cx - 3.2, cy + 1.8);
      ctx.lineTo(cx, cy + 5);
      ctx.lineTo(cx + 3.2, cy + 1.8);
      ctx.stroke();
    };
    // Crisp dark outline so the subtle cue stays visible on bright Meadow & Sandbox surfaces
    ctx.strokeStyle = 'rgba(8,10,14,0.85)';
    ctx.lineWidth = 3;
    drawChevrons();
    ctx.strokeStyle = p.crouching ? '#ffd166' : '#e2e8f0';
    ctx.lineWidth = 1.4;
    drawChevrons();

    if (this.dropHintT > 0) {
      ctx.globalAlpha = Math.min(0.68, this.dropHintT * 0.25);
      ctx.font = '700 8.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.lineWidth = 2.4;
      ctx.strokeStyle = 'rgba(8,10,14,0.9)';
      ctx.strokeText('S×2 DROP', cx, cy + 7);
      ctx.fillStyle = '#f8fafc';
      ctx.fillText('S×2 DROP', cx, cy + 7);
    }
    ctx.restore();
  }

  private renderProjectiles(ctx: CanvasRenderingContext2D, vl = -1e9, vt = -1e9, vr = 1e9, vb = 1e9): void {
    if (this.world.projectiles.length === 0) return;
    ctx.save();
    ctx.lineCap = 'round';
    for (const pr of this.world.projectiles) {
      if (pr.x < vl || pr.x > vr || pr.y < vt || pr.y > vb) continue;
      if (pr.weaponId === 'rpg') {
        const ang = Math.atan2(pr.vy, pr.vx);
        ctx.save();
        ctx.translate(pr.x, pr.y);
        ctx.rotate(ang);
        // Bright rocket exhaust flame cone
        ctx.fillStyle = '#fb923c';
        ctx.beginPath();
        ctx.moveTo(-11, -3.5);
        ctx.lineTo(-22, 0);
        ctx.lineTo(-11, 3.5);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#fef08a';
        ctx.beginPath();
        ctx.moveTo(-10, -2);
        ctx.lineTo(-16, 0);
        ctx.lineTo(-10, 2);
        ctx.closePath();
        ctx.fill();
        // Rocket body + olive warhead tip
        ctx.fillStyle = '#334155';
        ctx.fillRect(-10, -2.5, 14, 5);
        ctx.fillStyle = '#65754e';
        ctx.beginPath();
        ctx.moveTo(4, -3.8);
        ctx.lineTo(13, 0);
        ctx.lineTo(4, 3.8);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#f59e0b';
        ctx.fillRect(4, -3, 2.2, 6);
        ctx.restore();
        continue;
      }
      if (pr.weaponId === 'gl') {
        const ang = Math.atan2(pr.vy, pr.vx);
        ctx.save();
        ctx.translate(pr.x, pr.y);
        ctx.rotate(ang);
        ctx.fillStyle = '#3f4f33';
        ctx.beginPath();
        ctx.roundRect(-6, -3.8, 12, 7.6, 3.5);
        ctx.fill();
        ctx.fillStyle = '#f59e0b';
        ctx.fillRect(1, -3.6, 3.2, 7.2);
        ctx.restore();
        continue;
      }
      if (pr.weaponId === 'flamer') {
        const lifeN = Math.min(1, pr.traveled / Math.max(1, pr.def.range));
        const r = 8 + lifeN * 21;
        ctx.globalAlpha = Math.max(0.24, 0.9 * (1 - lifeN * 0.62));
        ctx.fillStyle = lifeN > 0.55 ? '#ef4444' : '#f97316';
        ctx.beginPath();
        ctx.arc(pr.x, pr.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fef08a';
        ctx.beginPath();
        ctx.arc(pr.x, pr.y, r * 0.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
        continue;
      }

      const sp = pr.speed || 1;
      const len =
        pr.weaponId === 'sniper'
          ? 74
          : pr.weaponId === 'dmr'
            ? 46
            : pr.weaponId === 'deagle' || pr.weaponId === 'revolver'
              ? 40
              : pr.weaponId === 'shotgun'
                ? 22
                : 34;
      const tx = pr.x - (pr.vx / sp) * len;
      const ty = pr.y - (pr.vy / sp) * len;
      if (pr.weaponId === 'sniper') {
        // Thicker, sharper high-velocity bolt-action tracer (outer ice-cyan sheath + crisp white core)
        ctx.strokeStyle = 'rgba(200,242,255,0.92)';
        ctx.lineWidth = 3.4;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(pr.x, pr.y);
        ctx.stroke();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(tx + (pr.x - tx) * 0.25, ty + (pr.y - ty) * 0.25);
        ctx.lineTo(pr.x, pr.y);
        ctx.stroke();
      } else {
        ctx.strokeStyle = 'rgba(255,220,130,0.92)';
        ctx.lineWidth = 1.7;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(pr.x, pr.y);
        ctx.stroke();
      }
    }
    ctx.restore();
  }
}
