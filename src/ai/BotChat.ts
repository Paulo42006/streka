import { pick, rand, type KillCause } from '../core/types';
import type { World } from '../core/World';
import type { Stickman } from '../entities/Stickman';
import type { ChatMessage } from '../ui/Chat';

interface QueuedBotLine {
  delay: number;
  botId: number;
  author: string;
  level: number;
  color: string;
  text: string;
  isReply?: boolean;
}

const MATCH_START_LINES = [
  'glhf',
  'gl everyone',
  'watch mid',
  'no camping pls',
  'lagging already lmao',
  'ez win incoming',
  'lets gooo',
  'good luck bois',
];

const SHORT_REACTIONS = ['ns', 'nice shot', 'wp', 'oof', 'mb', 'clean', 'unlucky', 'sheesh', 'damn'];
const KILLER_TAUNTS = ['ez', 'sit down', 'too slow', 'read like a book', 'gotcha', 'diff', 'clip that'];
const EXCUSES = [
  'lag!!',
  'bro my ping spiked',
  'wifi del vecino smh',
  'my mouse slipped',
  'how did that register??',
  '1 hp bro really',
  '36px cover scammed me',
  'lucky shot lol',
  'bro was camping',
];
const BANTER_REPLIES = [
  'skill issue',
  'cry about it lol',
  'mb bro haha',
  'just crouch next time',
  'gg tho',
  'blame the wifi sure',
  'cope',
  'no excuses lol',
  'get better internet',
];
const HEADSHOT_COMPLIMENTS = [
  'clean hs',
  'ns bro',
  'okay shroud relax',
  'how did u hit that head',
  'filthy headshot',
  'nice tap',
];
const KNIFE_LINES = [
  'NO WAY u knifed me',
  'embarrassing',
  'put the knife away bro',
  'clipped lmao',
  'not the knife!!',
];
const EXPLOSIVE_LINES = [
  'nice bank shot',
  'who threw that nade',
  'kaboom',
  'bro pulled out the heavy guns',
  'nerf that gun pls lol',
  'cooked me',
];
const JETPACK_LINES = ['flying sniper??', 'jetpack diff', 'unreal air shot', 'bro is iron man'];
const MULTI_KILL_LINES = ['bro chill', 'someone stop him', 'insane clip', 'crazy play', 'locked in'];
const LOW_HP_ESCAPE_LINES = ['1 hp and a dream', 'NOT EVEN CLOSE', 'how am i alive lol', 'escaped on 1 hp'];
const CTF_CAP_LINES = ['DEFEND THE FLAG GUYS', 'ez cap', 'nice run!', 'where was my team', 'clean capture'];
const IDLE_BANTER_LINES = [
  'this map goes hard',
  'anyone else lagging or just me',
  'hold high ground',
  'stop camping roof lol',
  'good lobby ngl',
];
const MATCH_END_LINES = ['gg', 'gg wp', 'ggs', 'close one', 'rematch!', 'wp everyone', 'carried ngl'];

const MAX_TEXT_LEN = 76;

function truncate(s: string): string {
  return s.length > MAX_TEXT_LEN ? `${s.slice(0, MAX_TEXT_LEN - 1)}…` : s;
}

function botColor(bot: Stickman): string {
  return bot.team === 1 ? '#ff6b6d' : bot.team === 2 ? '#60a5fa' : '#cbd5e1';
}

/**
 * Rate-limited dynamic bot chat simulator.
 * Enforces strict global + per-bot cooldowns so bot chat feels organic and never spams.
 */
export class BotChatManager {
  private queue: QueuedBotLine[] = [];
  private globalCd = 0;
  private botCds = new Map<number, number>();
  private quietT = 0;
  private lowHpTrack = new Map<number, number>();
  private lastLine = '';

  reset(): void {
    this.queue.length = 0;
    this.globalCd = 1.5;
    this.botCds.clear();
    this.quietT = 0;
    this.lowHpTrack.clear();
    this.lastLine = '';
  }

  private pickLine(pool: string[]): string {
    for (let i = 0; i < 4; i++) {
      const s = pick(pool);
      if (s !== this.lastLine) {
        this.lastLine = s;
        return s;
      }
    }
    const s = pick(pool);
    this.lastLine = s;
    return s;
  }

  private canSpeak(botId: number, isReply = false): boolean {
    if (!isReply && this.globalCd > 0) return false;
    if ((this.botCds.get(botId) ?? 0) > 0) return false;
    if (this.queue.length >= 3) return false;
    return true;
  }

  private enqueue(bot: Stickman, level: number, text: string, delay: number, isReply = false): void {
    this.queue.push({
      delay,
      botId: bot.id,
      author: bot.name,
      level,
      color: botColor(bot),
      text: truncate(text),
      isReply,
    });
    if (!isReply) this.globalCd = rand(5.8, 9.2);
    this.botCds.set(bot.id, rand(16, 24));
    this.quietT = 0;
  }

  onMatchStart(world: World, getLevel: (id: number) => number): void {
    this.reset();
    const bots = world.players.filter((p) => p.isBot);
    if (bots.length === 0) return;
    if (Math.random() < 0.72) {
      const b = pick(bots);
      this.enqueue(b, getLevel(b.id), this.pickLine(MATCH_START_LINES), rand(1.1, 2.8));
    }
  }

  onKill(
    world: World,
    killer: Stickman | undefined,
    victim: Stickman,
    cause: KillCause,
    headshot: boolean,
    multiKillCount: number,
    getLevel: (id: number) => number,
  ): void {
    // 1. Multi-kill observer / victim reaction
    if (multiKillCount >= 2 && Math.random() < 0.55) {
      const speaker = victim.isBot ? victim : world.players.find((p) => p.isBot && p.id !== killer?.id);
      if (speaker && this.canSpeak(speaker.id)) {
        this.enqueue(speaker, getLevel(speaker.id), this.pickLine(MULTI_KILL_LINES), rand(0.7, 1.5));
        return;
      }
    }

    // 2. Victim reaction (excuse, compliment, knife/explosive/headshot reaction) + optional bot-vs-bot reply!
    if (victim.isBot && this.canSpeak(victim.id)) {
      const chance = cause === 'knife' ? 0.65 : headshot ? 0.36 : cause === 'grenade' || cause === 'rpg' || cause === 'gl' || cause === 'flamer' ? 0.42 : 0.24;
      if (Math.random() < chance) {
        let line: string;
        let allowReply = false;
        if (cause === 'knife') {
          line = this.pickLine(KNIFE_LINES);
          allowReply = true;
        } else if (cause === 'grenade' || cause === 'rpg' || cause === 'gl' || cause === 'flamer') {
          line = this.pickLine(EXPLOSIVE_LINES);
          allowReply = true;
        } else if (killer && !killer.grounded && killer.hasJetpack) {
          line = this.pickLine(JETPACK_LINES);
        } else if (headshot && Math.random() < 0.65) {
          line = this.pickLine(HEADSHOT_COMPLIMENTS);
        } else if (Math.random() < 0.52) {
          line = this.pickLine(EXCUSES);
          allowReply = true;
        } else {
          line = this.pickLine(SHORT_REACTIONS);
        }
        const firstDelay = rand(0.7, 1.5);
        this.enqueue(victim, getLevel(victim.id), line, firstDelay);

        // Playful 2-bot banter exchange: killer bot replies once ~42% of the time
        if (allowReply && killer && killer.isBot && killer.id !== victim.id && this.canSpeak(killer.id, true) && Math.random() < 0.42) {
          this.enqueue(killer, getLevel(killer.id), this.pickLine(BANTER_REPLIES), firstDelay + rand(1.9, 3.2), true);
        }
        return;
      }
    }

    // 3. Occasional killer taunt when a bot gets a clean kill
    if (killer && killer.isBot && killer.id !== victim.id && this.canSpeak(killer.id) && Math.random() < 0.16) {
      const line = headshot ? this.pickLine(['clean', 'easy tap', 'headshot', 'ns me']) : this.pickLine(KILLER_TAUNTS);
      this.enqueue(killer, getLevel(killer.id), line, rand(0.8, 1.6));
    }
  }

  onFlagCapture(world: World, carrierId: number, getLevel: (id: number) => number): void {
    const bots = world.players.filter((p) => p.isBot);
    if (bots.length === 0 || Math.random() > 0.62) return;
    const carrier = bots.find((b) => b.id === carrierId);
    const speaker = carrier && this.canSpeak(carrier.id) ? carrier : bots.find((b) => this.canSpeak(b.id));
    if (!speaker) return;
    this.enqueue(speaker, getLevel(speaker.id), this.pickLine(CTF_CAP_LINES), rand(0.8, 1.8));
  }

  onMatchEnd(world: World, getLevel: (id: number) => number): void {
    this.queue.length = 0;
    const bots = world.players.filter((p) => p.isBot);
    if (bots.length === 0) return;
    const shuffled = [...bots].sort(() => Math.random() - 0.5);
    const count = Math.min(shuffled.length, Math.random() < 0.6 ? 2 : 1);
    for (let i = 0; i < count; i++) {
      const b = shuffled[i];
      this.queue.push({
        delay: 0.35 + i * rand(0.8, 1.5),
        botId: b.id,
        author: b.name,
        level: getLevel(b.id),
        color: botColor(b),
        text: this.pickLine(MATCH_END_LINES),
      });
    }
  }

  update(world: World, dt: number, getLevel: (id: number) => number, emit: (msg: ChatMessage) => void): void {
    this.globalCd = Math.max(0, this.globalCd - dt);
    this.quietT += dt;
    for (const [id, cd] of this.botCds) {
      const next = cd - dt;
      if (next <= 0) this.botCds.delete(id);
      else this.botCds.set(id, next);
    }

    // Flush ready queued lines
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const q = this.queue[i];
      q.delay -= dt;
      if (q.delay <= 0) {
        this.queue.splice(i, 1);
        emit({
          level: q.level,
          author: q.author,
          text: q.text,
          color: q.color,
          isBot: true,
        });
      }
    }

    if (world.match.phase !== 'live') return;

    // Detect low-HP survival escapes (hp <= 20 surviving for 2.6s -> cheeky line)
    for (const p of world.players) {
      if (!p.isBot) continue;
      if (!p.alive || p.hp > 22) {
        this.lowHpTrack.delete(p.id);
        continue;
      }
      const prev = (this.lowHpTrack.get(p.id) ?? 0) + dt;
      if (prev >= 2.6) {
        this.lowHpTrack.set(p.id, -99);
        if (this.canSpeak(p.id) && Math.random() < 0.45) {
          this.enqueue(p, getLevel(p.id), this.pickLine(LOW_HP_ESCAPE_LINES), rand(0.4, 0.9));
        }
      } else if (prev > 0) {
        this.lowHpTrack.set(p.id, prev);
      }
    }

    // Occasional light idle banter if chat has been completely quiet for > 24s
    if (this.quietT > 24 && this.globalCd <= 0 && this.queue.length === 0) {
      this.quietT = 0;
      const bots = world.players.filter((p) => p.isBot && p.alive && this.canSpeak(p.id));
      if (bots.length > 0 && Math.random() < 0.55) {
        const b = pick(bots);
        this.enqueue(b, getLevel(b.id), this.pickLine(IDLE_BANTER_LINES), rand(0.5, 1.2));
      }
    }
  }
}
