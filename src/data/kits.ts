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
    desc: 'Reliable Assault Rifle for any range, backed by a crisp 9mm Pistol.',
    primary: 'ar',
    secondary: 'pistol',
    price: 0,
    color: '#f5a524',
    perkTag: 'AR + 9mm • 1 Frag • 1 Smoke',
  },
  {
    id: 'flanker',
    name: 'Flanker',
    role: 'Mobility',
    desc: 'Blistering SMG and lightweight Silenced Pistol. Move faster, hit first.',
    primary: 'smg',
    secondary: 'lpistol',
    price: 0,
    color: '#4ade80',
    perkTag: 'Fast SMG • Silenced Sidearm',
  },
  {
    id: 'marksman',
    name: 'Marksman',
    role: 'Precision',
    desc: 'Fast semi-auto DMR for mid-to-long taps, backed by a .50 Desert Eagle.',
    primary: 'dmr',
    secondary: 'deagle',
    price: 0,
    color: '#a3e635',
    reloadMult: 0.9,
    perkTag: 'Semi-Auto DMR + Deagle • -10% Reload',
  },
  {
    id: 'heavy',
    name: 'Heavy',
    role: 'Support',
    desc: '50-round Heavy LMG with +25 starting Shield and a 6-shot Heavy Revolver.',
    primary: 'lmg',
    secondary: 'revolver',
    price: 0,
    color: '#f97316',
    startShield: 25,
    perkTag: '50-Rnd LMG + Revolver • +25 Shield',
  },
  {
    id: 'vanguard',
    name: 'Vanguard',
    role: 'Frontline',
    desc: 'Armored point-man with +35 Shield, faster reloads, and a Desert Eagle backup.',
    primary: 'ar',
    secondary: 'deagle',
    price: 300,
    color: '#38bdf8',
    startShield: 35,
    reloadMult: 0.8,
    perkTag: 'AR + Deagle • +35 Shield • -20% Reload',
  },
  {
    id: 'recon',
    name: 'Recon',
    role: 'Stealth',
    desc: 'Flag-running specialist with Silenced Pistol, 2 Smokes, and bonus sprint speed.',
    primary: 'smg',
    secondary: 'lpistol',
    price: 250,
    color: '#a855f7',
    startSmokes: 2,
    speedBonus: 1.07,
    crouchSpeedBonus: 1.32,
    perkTag: '2 Smokes • +Agile Stealth',
  },
  {
    id: 'demo',
    name: 'Sapper',
    role: 'Demolitions',
    desc: 'Tactical Shotgun, Machine Pistol, and double Frag & Smoke grenades.',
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
    desc: 'Heavy Bolt-Action Sniper (1-tap headshots) paired with an auto Machine Pistol.',
    primary: 'sniper',
    secondary: 'mpistol',
    price: 350,
    color: '#22d3ee',
    perkTag: 'Bolt-Action • 1-Tap HS',
  },
  {
    id: 'breacher',
    name: 'Breacher',
    role: 'Close quarters',
    desc: 'Devastating pump Tactical Shotgun paired with a Heavy Revolver.',
    primary: 'shotgun',
    secondary: 'revolver',
    price: 350,
    color: '#ff5d5d',
    perkTag: 'Shotgun + Revolver • Heavy CQB',
  },
];

export function getKit(id: KitId): KitDef {
  return KITS.find((k) => k.id === id) ?? KITS[0];
}
