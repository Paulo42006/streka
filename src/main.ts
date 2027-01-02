import './style.css';
import './styles/social-inbox.css';
import './styles/bunker.css';
import './styles/bunker-scene.css';
import { Game } from './core/Game';

const canvas = document.getElementById('game') as HTMLCanvasElement | null;
const overlay = document.getElementById('overlay') as HTMLElement | null;

if (!canvas || !overlay) {
  throw new Error('Missing #game canvas or #overlay container.');
}

new Game(canvas, overlay);
