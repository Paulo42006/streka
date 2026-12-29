// Compact, level-tagged tactical chat box.
// Structured cleanly so Phase 2 Socket.io can swap local echo with live room chat.

import { renderStyledNameHtml } from '../services/admin';

export interface ChatMessage {
  level: number;
  author: string;
  text: string;
  system?: boolean;
  isAdmin?: boolean;
  isBot?: boolean;
  color?: string;
  at?: number;
}

export interface ChatCallbacks {
  getPlayerName: () => string;
  getPlayerLevel: () => number;
  isPlayerAdmin?: () => boolean;
  onTypingChange: (typing: boolean) => void;
  /** Phase 2 Socket.io seam: return true if server will broadcast the echo back. */
  onSend?: (msg: ChatMessage) => boolean | void;
}

const MAX_MESSAGES = 7;

export const BOT_KILL_REACTIONS = ['ns', 'nice shot', 'ow', 'wp', 'sheesh', 'clean', 'lucky lol'];
export const BOT_GG_REACTIONS = ['gg', 'gg wp', 'good round', 'rematch!', 'ggs'];

export class Chat {
  private root: HTMLDivElement;
  private listEl: HTMLDivElement;
  private inputEl: HTMLInputElement;
  private cb: ChatCallbacks;
  private messages: ChatMessage[] = [];
  private idleTimer = 0;
  typing = false;
  visible = false;

  constructor(overlay: HTMLElement, cb: ChatCallbacks) {
    this.cb = cb;
    this.root = document.createElement('div');
    this.root.className = 'chat-box idle';
    this.root.innerHTML = `
      <div class="chat-list"></div>
      <input class="chat-input" type="text" maxlength="90" placeholder="Press Enter or Y to chat..." />
    `;
    this.listEl = this.root.querySelector('.chat-list') as HTMLDivElement;
    this.inputEl = this.root.querySelector('.chat-input') as HTMLInputElement;
    overlay.appendChild(this.root);

    this.inputEl.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.code === 'Enter') {
        const text = this.inputEl.value.trim();
        this.inputEl.value = '';
        this.setTyping(false);
        if (text) {
          const isAdmin = Boolean(this.cb.isPlayerAdmin?.());
          const msg: ChatMessage = {
            level: this.cb.getPlayerLevel(),
            author: this.cb.getPlayerName(),
            text,
            isAdmin,
            color: isAdmin ? '#c084fc' : '#f5b942',
          };
          const handledByServer = this.cb.onSend?.(msg);
          if (!handledByServer) this.push(msg);
        }
      } else if (e.code === 'Escape') {
        this.inputEl.value = '';
        this.setTyping(false);
      }
    });

    this.inputEl.addEventListener('blur', () => {
      if (this.typing) this.setTyping(false);
    });

    this.setVisible(false);
  }

  setVisible(show: boolean): void {
    this.visible = show;
    this.root.style.display = show ? 'flex' : 'none';
    if (!show && this.typing) this.setTyping(false);
  }

  openInput(): void {
    if (!this.visible) return;
    this.setTyping(true);
    this.inputEl.focus();
  }

  private setTyping(active: boolean): void {
    this.typing = active;
    this.root.classList.toggle('typing', active);
    this.root.classList.toggle('idle', !active && this.idleTimer > 5);
    if (active) {
      this.idleTimer = 0;
      this.root.classList.remove('idle');
    } else {
      this.inputEl.blur();
    }
    this.cb.onTypingChange(active);
  }

  push(msg: ChatMessage): void {
    this.messages.push(msg);
    if (this.messages.length > MAX_MESSAGES) this.messages.shift();
    this.idleTimer = 0;
    this.root.classList.remove('idle');
    this.render();
  }

  update(dt: number): void {
    if (!this.visible || this.typing) return;
    this.idleTimer += dt;
    if (this.idleTimer > 5.5) this.root.classList.add('idle');
  }

  clear(): void {
    this.messages.length = 0;
    this.render();
  }

  private render(): void {
    this.listEl.innerHTML = this.messages
      .map((m) => {
        if (m.system) {
          return `<div class="chat-line sys">${escapeHtml(m.text)}</div>`;
        }
        const col = m.color ?? '#cbd5e1';
        const botPill = m.isBot ? `<span class="bot-tag">BOT</span>` : '';
        const authorHtml = m.isAdmin
          ? `${renderStyledNameHtml(m.author, true)}:`
          : `<span class="chat-author" style="color:${col}">${escapeHtml(m.author)}</span>${botPill}<span class="chat-author" style="color:${col}">:</span>`;
        return `<div class="chat-line"><span class="chat-lv">[Lv. ${m.level}]</span> ${authorHtml} <span class="chat-text">${escapeHtml(m.text)}</span></div>`;
      })
      .join('');
    this.listEl.scrollTop = this.listEl.scrollHeight;
  }

  destroy(): void {
    this.root.remove();
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
