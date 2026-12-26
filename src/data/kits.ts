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
  },
];

export function getKit(id: KitId): KitDef {
  return KITS.find((k) => k.id === id) ?? KITS[0];
}
