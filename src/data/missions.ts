export type MissionTier = 'easy' | 'medium' | 'hard';

export type MissionMetric =
  | 'matches_played'
  | 'matches_won'
  | 'kills'
  | 'headshots'
  | 'airborne_kills'
  | 'crouch_kills'
  | 'ads_kills'
  | 'crouch_ads_kills'
  | 'knife_throw_kills'
  | 'melee_kills'
  | 'shotgun_close_kills'
  | 'sniper_headshots'
  | 'frag_kills'
  | 'power_weapon_kills'
  | 'jetpack_kills'
  | 'double_kills'
  | 'streak_5'
  | 'ctf_captures'
  | 'gungame_wins'
  | 'crates_broken'
  | 'balloons_popped'
  | 'pickups_heal_shield'
  | 'damage_rifle_smg'
  | 'damage_total'
  | 'pistol_kills'
  | 'dmr_kills'
  | 'lmg_kills';

export interface DailyMissionDef {
  id: string;
  tier: MissionTier;
  title: string;
  desc: string;
  metric: MissionMetric;
  target: number;
  xpReward: number;
  strekasReward: number;
}

export interface DailyMissionProgress {
  id: string;
  progress: number;
  claimed: boolean;
}

export interface DailyMissionsState {
  /** Calendar day key (`YYYY-MM-DD`) in player's local timezone; rotates every 24 h. */
  dayKey: string;
  missions: DailyMissionProgress[];
}

/**
 * 30 distinct Daily Missions across Easy (10), Medium (10), and Hard (10) tiers.
 * Each day assigns 3 non-duplicate missions (1 Easy, 1 Medium, 1 Hard).
 */
export const MISSION_POOL: readonly DailyMissionDef[] = [
  // ======================== EASY (10) ========================
  {
    id: 'e_matches_2',
    tier: 'easy',
    title: 'Warmup Duty',
    desc: 'Play 2 matches',
    metric: 'matches_played',
    target: 2,
    xpReward: 130,
    strekasReward: 15,
  },
  {
    id: 'e_kills_5',
    tier: 'easy',
    title: 'First Contact',
    desc: 'Get 5 eliminations',
    metric: 'kills',
    target: 5,
    xpReward: 140,
    strekasReward: 20,
  },
  {
    id: 'e_air_1',
    tier: 'easy',
    title: 'Air Time',
    desc: 'Get 1 airborne / jump kill',
    metric: 'airborne_kills',
    target: 1,
    xpReward: 140,
    strekasReward: 20,
  },
  {
    id: 'e_crouch_2',
    tier: 'easy',
    title: 'Low Profile',
    desc: 'Get 2 crouched kills',
    metric: 'crouch_kills',
    target: 2,
    xpReward: 145,
    strekasReward: 20,
  },
  {
    id: 'e_dmg_ar_smg',
    tier: 'easy',
    title: 'Suppressive Fire',
    desc: 'Deal 450 damage with rifles or SMGs',
    metric: 'damage_rifle_smg',
    target: 450,
    xpReward: 145,
    strekasReward: 20,
  },
  {
    id: 'e_heal_2',
    tier: 'easy',
    title: 'Field Medic',
    desc: 'Pick up 2 medkits or blue shields',
    metric: 'pickups_heal_shield',
    target: 2,
    xpReward: 125,
    strekasReward: 15,
  },
  {
    id: 'e_crates_3',
    tier: 'easy',
    title: 'Supply Smasher',
    desc: 'Break 3 wooden loot crates',
    metric: 'crates_broken',
    target: 3,
    xpReward: 135,
    strekasReward: 15,
  },
  {
    id: 'e_hs_1',
    tier: 'easy',
    title: 'Clean Tap',
    desc: 'Score 1 headshot elimination',
    metric: 'headshots',
    target: 1,
    xpReward: 140,
    strekasReward: 20,
  },
  {
    id: 'e_pistol_2',
    tier: 'easy',
    title: 'Sidearm Backup',
    desc: 'Get 2 kills with pistols',
    metric: 'pistol_kills',
    target: 2,
    xpReward: 155,
    strekasReward: 20,
  },
  {
    id: 'e_dmg_600',
    tier: 'easy',
    title: 'Frontline Pressure',
    desc: 'Deal 600 total combat damage',
    metric: 'damage_total',
    target: 600,
    xpReward: 145,
    strekasReward: 20,
  },

  // ======================== MEDIUM (10) ========================
  {
    id: 'm_knife_throw_1',
    tier: 'medium',
    title: 'Silent Blade',
    desc: 'Get 1 thrown knife elimination',
    metric: 'knife_throw_kills',
    target: 1,
    xpReward: 280,
    strekasReward: 45,
  },
  {
    id: 'm_hs_3',
    tier: 'medium',
    title: 'Precision Shooter',
    desc: 'Score 3 headshot eliminations',
    metric: 'headshots',
    target: 3,
    xpReward: 260,
    strekasReward: 40,
  },
  {
    id: 'm_balloons_2',
    tier: 'medium',
    title: 'Airspace Denied',
    desc: 'Shoot down 2 airdrop balloons',
    metric: 'balloons_popped',
    target: 2,
    xpReward: 250,
    strekasReward: 40,
  },
  {
    id: 'm_double_1',
    tier: 'medium',
    title: 'Double Trouble',
    desc: 'Score 1 Double Kill',
    metric: 'double_kills',
    target: 1,
    xpReward: 280,
    strekasReward: 45,
  },
  {
    id: 'm_win_1',
    tier: 'medium',
    title: 'Mission Accomplished',
    desc: 'Win 1 match',
    metric: 'matches_won',
    target: 1,
    xpReward: 260,
    strekasReward: 40,
  },
  {
    id: 'm_shotgun_2',
    tier: 'medium',
    title: 'Room Sweeper',
    desc: 'Get 2 close-range Shotgun kills',
    metric: 'shotgun_close_kills',
    target: 2,
    xpReward: 270,
    strekasReward: 40,
  },
  {
    id: 'm_ads_3',
    tier: 'medium',
    title: 'Sights Locked',
    desc: 'Get 3 kills while holding Soft ADS',
    metric: 'ads_kills',
    target: 3,
    xpReward: 255,
    strekasReward: 35,
  },
  {
    id: 'm_crouch_ads_2',
    tier: 'medium',
    title: 'Cover Discipline',
    desc: 'Get 2 Crouch + ADS kills',
    metric: 'crouch_ads_kills',
    target: 2,
    xpReward: 275,
    strekasReward: 45,
  },
  {
    id: 'm_dmr_3',
    tier: 'medium',
    title: 'Designated Marksman',
    desc: 'Get 3 kills with the Marksman DMR',
    metric: 'dmr_kills',
    target: 3,
    xpReward: 265,
    strekasReward: 40,
  },
  {
    id: 'm_kills_12',
    tier: 'medium',
    title: 'Combat Veteran',
    desc: 'Get 12 eliminations',
    metric: 'kills',
    target: 12,
    xpReward: 285,
    strekasReward: 45,
  },

  // ======================== HARD (10) ========================
  {
    id: 'h_sniper_hs_3',
    tier: 'hard',
    title: 'One Shot, One Kill',
    desc: 'Score 3 Bolt-Action Sniper headshots',
    metric: 'sniper_headshots',
    target: 3,
    xpReward: 480,
    strekasReward: 85,
  },
  {
    id: 'h_gungame_win',
    tier: 'hard',
    title: 'Master of Arms',
    desc: 'Win a Gun Game match',
    metric: 'gungame_wins',
    target: 1,
    xpReward: 500,
    strekasReward: 90,
  },
  {
    id: 'h_frag_2',
    tier: 'hard',
    title: 'Bank Shot Expert',
    desc: 'Get 2 Frag Grenade kills',
    metric: 'frag_kills',
    target: 2,
    xpReward: 450,
    strekasReward: 75,
  },
  {
    id: 'h_streak_5',
    tier: 'hard',
    title: 'Unstoppable Force',
    desc: 'Reach a 5-kill streak in a match',
    metric: 'streak_5',
    target: 1,
    xpReward: 500,
    strekasReward: 90,
  },
  {
    id: 'h_air_3',
    tier: 'hard',
    title: 'Sky Hunter',
    desc: 'Get 3 jetpack or airborne kills',
    metric: 'jetpack_kills',
    target: 3,
    xpReward: 460,
    strekasReward: 80,
  },
  {
    id: 'h_ctf_2',
    tier: 'hard',
    title: 'Flag Runner',
    desc: 'Capture 2 flags in Capture the Flag',
    metric: 'ctf_captures',
    target: 2,
    xpReward: 470,
    strekasReward: 80,
  },
  {
    id: 'h_power_2',
    tier: 'hard',
    title: 'Heavy Ordnance',
    desc: 'Get 2 Power Weapon kills (GL/RPG/Flamer)',
    metric: 'power_weapon_kills',
    target: 2,
    xpReward: 455,
    strekasReward: 75,
  },
  {
    id: 'h_hs_7',
    tier: 'hard',
    title: 'Deadeye',
    desc: 'Score 7 headshot eliminations',
    metric: 'headshots',
    target: 7,
    xpReward: 440,
    strekasReward: 75,
  },
  {
    id: 'h_lmg_6',
    tier: 'hard',
    title: 'Lead Storm',
    desc: 'Get 6 kills with the Heavy LMG',
    metric: 'lmg_kills',
    target: 6,
    xpReward: 430,
    strekasReward: 70,
  },
  {
    id: 'h_knife_2',
    tier: 'hard',
    title: 'Blade Specialist',
    desc: 'Get 2 melee or thrown knife kills',
    metric: 'melee_kills',
    target: 2,
    xpReward: 465,
    strekasReward: 80,
  },
];

const MISSION_MAP = new Map<string, DailyMissionDef>(MISSION_POOL.map((m) => [m.id, m]));
const EASY_POOL = MISSION_POOL.filter((m) => m.tier === 'easy');
const MEDIUM_POOL = MISSION_POOL.filter((m) => m.tier === 'medium');
const HARD_POOL = MISSION_POOL.filter((m) => m.tier === 'hard');

export function getMissionDef(id: string): DailyMissionDef | undefined {
  return MISSION_MAP.get(id);
}

/** Local calendar day key (`YYYY-MM-DD`) used for 24-hour Daily Mission rotation. */
export function getLocalDayKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Deterministic string hash so each player gets a stable daily trio on a given dayKey. */
function hashSeed(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function rollDailyMissions(dayKey: string, userSeed: string): DailyMissionsState {
  const h1 = hashSeed(`${dayKey}|${userSeed}|easy`);
  const h2 = hashSeed(`${dayKey}|${userSeed}|med`);
  const h3 = hashSeed(`${dayKey}|${userSeed}|hard`);

  const e = EASY_POOL[h1 % EASY_POOL.length];
  const m = MEDIUM_POOL[h2 % MEDIUM_POOL.length];
  const hd = HARD_POOL[h3 % HARD_POOL.length];

  return {
    dayKey,
    missions: [
      { id: e.id, progress: 0, claimed: false },
      { id: m.id, progress: 0, claimed: false },
      { id: hd.id, progress: 0, claimed: false },
    ],
  };
}

/** Ensures a valid 3-mission daily state for today; auto-rotates whenever calendar day changes. */
export function normalizeDailyMissions(
  raw: unknown,
  userSeed: string,
  today = getLocalDayKey(),
): DailyMissionsState {
  if (raw && typeof raw === 'object') {
    const obj = raw as Partial<DailyMissionsState>;
    if (obj.dayKey === today && Array.isArray(obj.missions) && obj.missions.length === 3) {
      const seen = new Set<string>();
      const valid: DailyMissionProgress[] = [];
      for (const item of obj.missions) {
        if (!item || typeof item.id !== 'string' || seen.has(item.id)) continue;
        const def = getMissionDef(item.id);
        if (!def) continue;
        seen.add(item.id);
        const prog = Math.max(0, Math.min(def.target, Math.floor(Number(item.progress) || 0)));
        valid.push({ id: item.id, progress: prog, claimed: Boolean(item.claimed) });
      }
      if (valid.length === 3) {
        return { dayKey: today, missions: valid };
      }
    }
  }
  return rollDailyMissions(today, userSeed);
}

/** Increments progress on any active unclaimed daily mission matching `metric`. Returns newly completed mission defs. */
export function advanceDailyMissions(
  state: DailyMissionsState,
  metric: MissionMetric,
  delta: number,
): { changed: boolean; newlyCompleted: DailyMissionDef[] } {
  if (delta <= 0) return { changed: false, newlyCompleted: [] };
  let changed = false;
  const newlyCompleted: DailyMissionDef[] = [];

  for (const entry of state.missions) {
    if (entry.claimed) continue;
    const def = getMissionDef(entry.id);
    if (!def || def.metric !== metric) continue;
    if (entry.progress >= def.target) continue;
    const prev = entry.progress;
    entry.progress = Math.min(def.target, entry.progress + Math.round(delta));
    if (entry.progress !== prev) {
      changed = true;
      if (entry.progress >= def.target) {
        newlyCompleted.push(def);
      }
    }
  }
  return { changed, newlyCompleted };
}
