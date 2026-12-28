import type { KitId, WeaponId } from '../core/types';

export interface KitDef {
  id: KitId;
  name: string;
  role: string;
  desc: string;
  primary: WeaponId;
  secondary: WeaponId;
  price: number; // 0 = unlocked by default
  color: string;
  /** Optional tactical loadout perks (balanced sidegrades). */
  startShield?: number;
  startFrags?: number;
  startSmokes?: number;
  reloadMult?: number;
  speedBonus?: number;
  crouchSpeedBonus?: number;
  perkTag?: string;
}

export const KITS: KitDef[] = [
  {
    id: 'assault',
    name: 'Assault',
    role: 'All-rounder',
    desc: 'Reliable rifle for any range, backed by a 9mm sidearm.',
    primary: 'ar',
    secondary: 'pistol',
    price: 0,
    color: '#f5a524',
    perkTag: '1 Frag • 1 Smoke',
  },
  {
    id: 'flanker',
    name: 'Flanker',
    role: 'Mobility',
    desc: 'Blistering SMG and light pistol. Move faster, hit first.',
    primary: 'smg',
    secondary: 'lpistol',
    price: 0,
    color: '#4ade80',
    perkTag: 'Fast SMG • 1 Frag',
  },
  {
    id: 'marksman',
    name: 'Marksman',
    role: 'Precision',
    desc: 'Semi-auto DMR for lethal mid-to-long taps, backed by a 9mm pistol.',
    primary: 'dmr',
    secondary: 'pistol',
    price: 0,
    color: '#a3e635',
    reloadMult: 0.9,
    perkTag: 'Marksman DMR • -10% Reload',
  },
  {
    id: 'heavy',
    name: 'Heavy',
    role: 'Support',
    desc: '50-round LMG with +25 starting Shield for suppressing lanes and holding ground.',
    primary: 'lmg',
    secondary: 'revolver',
    price: 0,
    color: '#f97316',
    startShield: 25,
    perkTag: '50-Rnd LMG • +25 Shield',
  },
  {
    id: 'vanguard',
    name: 'Vanguard',
    role: 'Frontline',
    desc: 'Armored point-man with +35 starting Shield and 20% faster reloads.',
    primary: 'ar',
    secondary: 'pistol',
    price: 300,
    color: '#38bdf8',
    startShield: 35,
    reloadMult: 0.8,
    perkTag: '+35 Shield • -20% Reload',
  },
  {
    id: 'recon',
    name: 'Recon',
    role: 'Stealth',
    desc: 'Flag-running specialist with extra Smoke and faster sprint & crouch speed.',
    primary: 'smg',
    secondary: 'lpistol',
    price: 250,
    color: '#a855f7',
    startSmokes: 2,
    speedBonus: 1.07,
    crouchSpeedBonus: 1.32,
    perkTag: '2 Smokes • +Agile',
  },
  {
    id: 'demo',
    name: 'Sapper',
    role: 'Demolitions',
    desc: 'Double Frag & Smoke grenades for clearing bases and choking lanes.',
    primary: 'shotgun',
    secondary: 'mpistol',
    price: 400,
    color: '#fb923c',
    startShield: 15,
    startFrags: 2,
    startSmokes: 2,
    perkTag: '2 Frags • 2 Smokes • +15 SHD',
  },
  {
    id: 'sniper',
    name: 'Sniper',
    role: 'Long range',
    desc: 'Bolt-action with aiming laser. Headshots are always lethal.',
    primary: 'sniper',
    secondary: 'mpistol',
    price: 350,
    color: '#22d3ee',
    perkTag: 'Aiming Laser • 1-Tap HS',
  },
  {
    id: 'breacher',
    name: 'Breacher',
    role: 'Close quarters',
    desc: 'Devastating pump shotgun and a hand-cannon revolver.',
    primary: 'shotgun',
    secondary: 'revolver',
    price: 350,
    color: '#ff5d5d',
    perkTag: 'Heavy CQB Burst',
  },
];

export function getKit(id: KitId): KitDef {
  return KITS.find((k) => k.id === id) ?? KITS[0];
}
