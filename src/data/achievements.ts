export type AchievementCategory =
  | 'combat'
  | 'modes'
  | 'weapons'
  | 'mobility'
  | 'economy'
  | 'social';

export type AchievementTier = 'bronze' | 'silver' | 'gold' | 'platinum' | 'mythic';

export type AchievementMetric =
  | 'kills'
  | 'headshots'
  | 'double_kills'
  | 'streak_5'
  | 'nukes'
  | 'matches'
  | 'wins'
  | 'gungame_wins'
  | 'mirror_wins'
  | 'ctf_captures'
  | 'lms_wins'
  | 'rifle_smg_kills'
  | 'sniper_kills'
  | 'sniper_headshots'
  | 'shotgun_kills'
  | 'pistol_kills'
  | 'knife_kills'
  | 'knife_throw_kills'
  | 'frag_kills'
  | 'power_weapon_kills'
  | 'airborne_kills'
  | 'jetpack_kills'
  | 'balloons_popped'
  | 'crates_broken'
  | 'pickups_collected'
  | 'level'
  | 'unlocked_kits'
  | 'unlocked_skins'
  | 'market_trades'
  | 'gifts_sent'
  | 'strekas_gifted'
  | 'gifts_claimed'
  | 'bunker_social_actions'
  | 'bunkers_visited'
  | 'updates_read'
  | 'time_played_sec';

export interface AchievementDef {
  id: string;
  title: string;
  description: string;
  category: AchievementCategory;
  tier: AchievementTier;
  target: number;
  metric: AchievementMetric;
  icon: string;
  /** Optional Bunker Trophy ID unlocked strictly by earning this achievement (0 Strekas cost). */
  bunkerTrophyId?: string;
  bunkerTrophyName?: string;
}

export const ACHIEVEMENT_CATEGORIES: readonly { id: AchievementCategory; label: string; icon: string }[] = [
  { id: 'combat', label: 'Combat', icon: '⚔' },
  { id: 'modes', label: 'Game Modes', icon: '⚑' },
  { id: 'weapons', label: 'Weapons', icon: '⌖' },
  { id: 'mobility', label: 'Mobility & Drops', icon: '✈' },
  { id: 'economy', label: 'Collection', icon: '◆' },
  { id: 'social', label: 'Social & Bunker', icon: '✉' },
];

export const ACHIEVEMENT_TIER_META: Record<AchievementTier, { label: string; color: string; bg: string }> = {
  bronze: { label: 'Bronze', color: '#d97706', bg: 'rgba(217, 119, 6, 0.14)' },
  silver: { label: 'Silver', color: '#cbd5e1', bg: 'rgba(203, 213, 225, 0.14)' },
  gold: { label: 'Gold', color: '#f5b942', bg: 'rgba(245, 185, 66, 0.16)' },
  platinum: { label: 'Platinum', color: '#38bdf8', bg: 'rgba(56, 189, 248, 0.16)' },
  mythic: { label: 'Mythic', color: '#c084fc', bg: 'rgba(192, 132, 252, 0.18)' },
};

/**
 * 50 Career Achievements across 6 categories:
 * Combat (10), Game Modes (8), Weapons (9), Mobility & Airdrops (7), Collection & Economy (8), Social & Bunker (8).
 * Includes the 12 exact Bunker Trophy achievements shared with Phase 1 Bunker Catalog.
 */
export const ACHIEVEMENTS: readonly AchievementDef[] = [
  // ======================== COMBAT (10) ========================
  {
    id: 'ach_first_blood',
    title: 'First Blood',
    description: 'Score your very first elimination in Streka.',
    category: 'combat',
    tier: 'bronze',
    target: 1,
    metric: 'kills',
    icon: '🩸',
    bunkerTrophyId: 'trophy_first_blood',
    bunkerTrophyName: 'First Blood Plaque',
  },
  {
    id: 'ach_frontline_rookie',
    title: 'Frontline Rookie',
    description: 'Rack up 25 career eliminations.',
    category: 'combat',
    tier: 'bronze',
    target: 25,
    metric: 'kills',
    icon: '⚔',
  },
  {
    id: 'ach_centurion',
    title: 'Centurion',
    description: 'Reach 100 career eliminations.',
    category: 'combat',
    tier: 'silver',
    target: 100,
    metric: 'kills',
    icon: '🛡',
    bunkerTrophyId: 'trophy_centurion',
    bunkerTrophyName: 'Centurion Skull',
  },
  {
    id: 'ach_reaper',
    title: 'Grim Reaper',
    description: 'Reach 500 career eliminations.',
    category: 'combat',
    tier: 'gold',
    target: 500,
    metric: 'kills',
    icon: '💀',
    bunkerTrophyId: 'trophy_reaper',
    bunkerTrophyName: 'Reaper Scythe Display',
  },
  {
    id: 'ach_warlord',
    title: 'Streka Warlord',
    description: 'Dominate the arena with 1,500 career eliminations.',
    category: 'combat',
    tier: 'mythic',
    target: 1500,
    metric: 'kills',
    icon: '♛',
  },
  {
    id: 'ach_deadshot',
    title: 'Deadshot',
    description: 'Land 15 career headshot eliminations.',
    category: 'combat',
    tier: 'bronze',
    target: 15,
    metric: 'headshots',
    icon: '🎯',
  },
  {
    id: 'ach_headhunter',
    title: 'Headhunter',
    description: 'Land 100 career headshot eliminations.',
    category: 'combat',
    tier: 'gold',
    target: 100,
    metric: 'headshots',
    icon: '⌖',
    bunkerTrophyId: 'trophy_headhunter',
    bunkerTrophyName: 'Headhunter Crosshair',
  },
  {
    id: 'ach_multi_killer',
    title: 'Double Trouble',
    description: 'Score 10 multi-kills in rapid succession.',
    category: 'combat',
    tier: 'silver',
    target: 10,
    metric: 'double_kills',
    icon: '⚡',
  },
  {
    id: 'ach_unstoppable',
    title: 'Unstoppable Force',
    description: 'Reach a 5-kill streak 5 separate times.',
    category: 'combat',
    tier: 'gold',
    target: 5,
    metric: 'streak_5',
    icon: '🔥',
  },
  {
    id: 'ach_nuke_commander',
    title: 'Nuke Commander',
    description: 'Earn and call in a Tactical Nuke.',
    category: 'combat',
    tier: 'platinum',
    target: 1,
    metric: 'nukes',
    icon: '☢',
    bunkerTrophyId: 'trophy_nuke_core',
    bunkerTrophyName: 'Tactical Nuke Core',
  },

  // ======================== GAME MODES (8) ========================
  {
    id: 'ach_first_match',
    title: 'Boots on the Ground',
    description: 'Complete your first full match.',
    category: 'modes',
    tier: 'bronze',
    target: 1,
    metric: 'matches',
    icon: '🎖',
  },
  {
    id: 'ach_battle_hardened',
    title: 'Battle Hardened',
    description: 'Complete 25 matches across any game mode.',
    category: 'modes',
    tier: 'silver',
    target: 25,
    metric: 'matches',
    icon: '🪖',
  },
  {
    id: 'ach_first_victory',
    title: 'Taste of Victory',
    description: 'Win your first match.',
    category: 'modes',
    tier: 'bronze',
    target: 1,
    metric: 'wins',
    icon: '★',
  },
  {
    id: 'ach_arena_champion',
    title: 'Arena Champion',
    description: 'Claim 25 career match victories.',
    category: 'modes',
    tier: 'gold',
    target: 25,
    metric: 'wins',
    icon: '🏆',
  },
  {
    id: 'ach_gungame_victor',
    title: 'Gun Game Victor',
    description: 'Climb every weapon tier and win a Gun Game match.',
    category: 'modes',
    tier: 'silver',
    target: 1,
    metric: 'gungame_wins',
    icon: '👑',
    bunkerTrophyId: 'trophy_gungame_crown',
    bunkerTrophyName: 'Gun Game Crown',
  },
  {
    id: 'ach_mirror_master',
    title: 'Mirror Master',
    description: 'Outshoot the lobby to win an FFA Mirror match.',
    category: 'modes',
    tier: 'silver',
    target: 1,
    metric: 'mirror_wins',
    icon: '◈',
    bunkerTrophyId: 'trophy_mirror_prism',
    bunkerTrophyName: 'Mirror Prism Trophy',
  },
  {
    id: 'ach_ctf_hero',
    title: 'CTF Hero',
    description: 'Capture 5 enemy flags in Capture the Flag.',
    category: 'modes',
    tier: 'gold',
    target: 5,
    metric: 'ctf_captures',
    icon: '⚑',
    bunkerTrophyId: 'trophy_ctf_banner',
    bunkerTrophyName: 'CTF Victory Banner',
  },
  {
    id: 'ach_lms_survivor',
    title: 'Sole Survivor',
    description: 'Win a Last Man Standing match.',
    category: 'modes',
    tier: 'silver',
    target: 1,
    metric: 'lms_wins',
    icon: '☠',
  },

  // ======================== WEAPONS (9) ========================
  {
    id: 'ach_rifleman',
    title: 'Frontline Rifleman',
    description: 'Score 50 eliminations with Assault Rifles, SMGs, DMRs, or LMGs.',
    category: 'weapons',
    tier: 'bronze',
    target: 50,
    metric: 'rifle_smg_kills',
    icon: '🔫',
  },
  {
    id: 'ach_sniper_elite',
    title: 'Sniper Elite',
    description: 'Score 25 eliminations with the Bolt-Action Sniper.',
    category: 'weapons',
    tier: 'silver',
    target: 25,
    metric: 'sniper_kills',
    icon: '🔭',
  },
  {
    id: 'ach_long_surgeon',
    title: 'Long-Range Surgeon',
    description: 'Land 15 Bolt-Action Sniper headshots.',
    category: 'weapons',
    tier: 'gold',
    target: 15,
    metric: 'sniper_headshots',
    icon: '✦',
  },
  {
    id: 'ach_room_sweeper',
    title: 'Room Sweeper',
    description: 'Score 25 eliminations with the Pump Shotgun.',
    category: 'weapons',
    tier: 'silver',
    target: 25,
    metric: 'shotgun_kills',
    icon: '💥',
  },
  {
    id: 'ach_gunslinger',
    title: 'Sidearm Ace',
    description: 'Score 20 eliminations with pistols or revolvers.',
    category: 'weapons',
    tier: 'silver',
    target: 20,
    metric: 'pistol_kills',
    icon: '⚡',
  },
  {
    id: 'ach_silent_blade',
    title: 'Silent Blade',
    description: 'Score 10 knife melee or thrown-blade eliminations.',
    category: 'weapons',
    tier: 'silver',
    target: 10,
    metric: 'knife_kills',
    icon: '🗡',
  },
  {
    id: 'ach_throwing_star',
    title: 'Blade Sniper',
    description: 'Score 5 long-range thrown knife eliminations.',
    category: 'weapons',
    tier: 'gold',
    target: 5,
    metric: 'knife_throw_kills',
    icon: '🔪',
  },
  {
    id: 'ach_grenadier',
    title: 'Frag Artist',
    description: 'Score 10 eliminations with Frag Grenades.',
    category: 'weapons',
    tier: 'silver',
    target: 10,
    metric: 'frag_kills',
    icon: '💣',
  },
  {
    id: 'ach_heavy_ordnance',
    title: 'Heavy Ordnance',
    description: 'Score 20 eliminations with Power Weapons (GL, RPG, or Flamer).',
    category: 'weapons',
    tier: 'gold',
    target: 20,
    metric: 'power_weapon_kills',
    icon: '🚀',
  },

  // ======================== MOBILITY & AIRDROPS (7) ========================
  {
    id: 'ach_sky_raider',
    title: 'Sky Raider',
    description: 'Score 10 mid-air / airborne eliminations.',
    category: 'mobility',
    tier: 'bronze',
    target: 10,
    metric: 'airborne_kills',
    icon: '🦅',
  },
  {
    id: 'ach_jetpack_pilot',
    title: 'Jetpack Pilot',
    description: 'Score 10 eliminations while piloting a Jetpack.',
    category: 'mobility',
    tier: 'silver',
    target: 10,
    metric: 'jetpack_kills',
    icon: '✈',
    bunkerTrophyId: 'trophy_jetpack_wings',
    bunkerTrophyName: 'Jetpack Flight Wings',
  },
  {
    id: 'ach_sky_sweeper',
    title: 'Sky Sweeper',
    description: 'Shoot down 3 airdrop supply balloons.',
    category: 'mobility',
    tier: 'bronze',
    target: 3,
    metric: 'balloons_popped',
    icon: '🎈',
  },
  {
    id: 'ach_airdrop_ace',
    title: 'Airdrop Ace',
    description: 'Shoot down 10 airdrop supply balloons.',
    category: 'mobility',
    tier: 'gold',
    target: 10,
    metric: 'balloons_popped',
    icon: '🪂',
    bunkerTrophyId: 'trophy_airdrop_chute',
    bunkerTrophyName: 'Airdrop Chute Case',
  },
  {
    id: 'ach_supply_raider',
    title: 'Supply Raider',
    description: 'Smash open 15 wooden loot crates.',
    category: 'mobility',
    tier: 'bronze',
    target: 15,
    metric: 'crates_broken',
    icon: '📦',
  },
  {
    id: 'ach_demolition_crew',
    title: 'Demolition Crew',
    description: 'Smash open 60 wooden loot crates.',
    category: 'mobility',
    tier: 'silver',
    target: 60,
    metric: 'crates_broken',
    icon: '🔨',
  },
  {
    id: 'ach_field_scavenger',
    title: 'Field Scavenger',
    description: 'Collect 15 arena pickups (medkits, shields, or gear).',
    category: 'mobility',
    tier: 'bronze',
    target: 15,
    metric: 'pickups_collected',
    icon: '➕',
  },

  // ======================== COLLECTION & ECONOMY (8) ========================
  {
    id: 'ach_rising_operative',
    title: 'Rising Operative',
    description: 'Reach career Level 5.',
    category: 'economy',
    tier: 'bronze',
    target: 5,
    metric: 'level',
    icon: '▲',
  },
  {
    id: 'ach_elite_operative',
    title: 'Elite Operative',
    description: 'Reach career Level 15.',
    category: 'economy',
    tier: 'silver',
    target: 15,
    metric: 'level',
    icon: '★',
  },
  {
    id: 'ach_high_command',
    title: 'High Command',
    description: 'Reach career Level 35.',
    category: 'economy',
    tier: 'platinum',
    target: 35,
    metric: 'level',
    icon: '✦',
  },
  {
    id: 'ach_tactical_arsenal',
    title: 'Tactical Arsenal',
    description: 'Unlock 4 distinct loadout kits.',
    category: 'economy',
    tier: 'silver',
    target: 4,
    metric: 'unlocked_kits',
    icon: '🎒',
  },
  {
    id: 'ach_full_armory',
    title: 'Full Armory',
    description: 'Unlock all 8 Streka loadout kits.',
    category: 'economy',
    tier: 'platinum',
    target: 8,
    metric: 'unlocked_kits',
    icon: '🛡',
  },
  {
    id: 'ach_fresh_drip',
    title: 'Fresh Drip',
    description: 'Collect 14 unique cosmetics in your locker.',
    category: 'economy',
    tier: 'bronze',
    target: 14,
    metric: 'unlocked_skins',
    icon: '✨',
  },
  {
    id: 'ach_tycoon',
    title: 'Streka Tycoon',
    description: 'Collect 25 unique cosmetics in your locker.',
    category: 'economy',
    tier: 'gold',
    target: 25,
    metric: 'unlocked_skins',
    icon: '💰',
    bunkerTrophyId: 'trophy_golden_vault',
    bunkerTrophyName: 'Golden Streka Vault',
  },
  {
    id: 'ach_market_broker',
    title: 'Black Market Broker',
    description: 'Complete 5 listings, sales, or buys on the Black Market.',
    category: 'economy',
    tier: 'silver',
    target: 5,
    metric: 'market_trades',
    icon: '⚖',
  },

  // ======================== SOCIAL & BUNKER (8) ========================
  {
    id: 'ach_first_gift',
    title: 'Generous Operative',
    description: 'Send your first Strekas gift to another player.',
    category: 'social',
    tier: 'bronze',
    target: 1,
    metric: 'gifts_sent',
    icon: '🎁',
  },
  {
    id: 'ach_philanthropist',
    title: 'Philanthropist',
    description: 'Send 5 Strekas gifts to fellow players.',
    category: 'social',
    tier: 'gold',
    target: 5,
    metric: 'gifts_sent',
    icon: '💝',
  },
  {
    id: 'ach_streka_patron',
    title: 'Streka Patron',
    description: 'Gift 2,500 total Strekas across your account history.',
    category: 'social',
    tier: 'platinum',
    target: 2500,
    metric: 'strekas_gifted',
    icon: '💎',
  },
  {
    id: 'ach_special_delivery',
    title: 'Special Delivery',
    description: 'Claim a Strekas gift from your Unified Inbox.',
    category: 'social',
    tier: 'bronze',
    target: 1,
    metric: 'gifts_claimed',
    icon: '✉',
  },
  {
    id: 'ach_bunker_architect',
    title: 'Bunker Architect',
    description: 'Send a Strekas gift, visit a bunker, or customize your Bunker.',
    category: 'social',
    tier: 'silver',
    target: 1,
    metric: 'bunker_social_actions',
    icon: '🏗',
    bunkerTrophyId: 'trophy_architect_blueprint',
    bunkerTrophyName: 'Architect Blueprint Frame',
  },
  {
    id: 'ach_bunker_visitor',
    title: 'Neighborly Visit',
    description: 'Visit 3 player bunkers.',
    category: 'social',
    tier: 'silver',
    target: 3,
    metric: 'bunkers_visited',
    icon: '🚪',
  },
  {
    id: 'ach_intel_briefed',
    title: 'Intel Briefed',
    description: 'Read a developer patch note in the Inbox Updates tab.',
    category: 'social',
    tier: 'bronze',
    target: 1,
    metric: 'updates_read',
    icon: '📰',
  },
  {
    id: 'ach_seasoned_fighter',
    title: 'Seasoned Fighter',
    description: 'Log 1 full hour of active combat playtime.',
    category: 'social',
    tier: 'silver',
    target: 3600,
    metric: 'time_played_sec',
    icon: '⏱',
  },
];

export const ACHIEVEMENT_MAP = new Map<string, AchievementDef>(
  ACHIEVEMENTS.map((a) => [a.id, a]),
);

export const BUNKER_TROPHY_ACHIEVEMENTS: readonly AchievementDef[] = ACHIEVEMENTS.filter(
  (a) => Boolean(a.bunkerTrophyId),
);

export function getAchievementDef(id: string): AchievementDef | undefined {
  return ACHIEVEMENT_MAP.get(id);
}
