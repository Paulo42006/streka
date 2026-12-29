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
  onAuthorClick?: (msg: ChatMessage) => void;
  /** Phase 2 Socket.io seam: return true if server will broadcast the echo back. */
  onSend?: (msg: ChatMessage) => boolean | void;
}

const MAX_MESSAGES = 96;

export const BOT_KILL_REACTIONS = ['ns', 'nice shot', 'ow', 'wp', 'sheesh', 'clean', 'lucky lol'];
export const BOT_GG_REACTIONS = ['gg', 'gg wp', 'good round', 'rematch!', 'ggs'];

export class Chat {
  private root: HTMLDivElement;
  private listEl: HTMLDivElement;
  private inputEl: HTMLInputElement;
  private cb: ChatCallbacks;
  private messages: ChatMessage[] = [];
  private idleTimer = 0;
  private userScrolledUp = false;
  typing = false;
  visible = false;

  constructor(overlay: HTMLElement, cb: ChatCallbacks) {
    this.cb = cb;
    this.root = document.createElement('div');
    this.root.className = 'chat-box idle';
    this.root.innerHTML = `
      <div class="chat-list"></div>
      <input class="chat-input" type="text" maxlength="90" placeholder="Press Enter to send • Wheel to scroll history" />
    `;
    this.listEl = this.root.querySelector('.chat-list') as HTMLDivElement;
    this.inputEl = this.root.querySelector('.chat-input') as HTMLInputElement;
    overlay.appendChild(this.root);

    // Mouse-wheel scrolling through full chat history while chat is open without triggering canvas weapon switch
    this.root.addEventListener(
      'wheel',
      (e) => {
        if (!this.typing) return;
        e.stopPropagation();
        e.preventDefault();
        this.listEl.scrollTop += e.deltaY;
        this.updateScrollStickiness();
      },
      { passive: false },
    );

    this.listEl.addEventListener('scroll', () => {
      if (this.typing) this.updateScrollStickiness();
    });

    // Keep chat input focused when clicking scrollbar/messages, and open profile when clicking a sender name
    this.listEl.addEventListener('mousedown', (e) => {
      if (!this.typing) return;
      const target = e.target as HTMLElement | null;
      const authorEl = target?.closest<HTMLElement>('[data-chat-author-idx]');
      e.preventDefault();
      e.stopPropagation();
      if (authorEl) {
        const idx = Number(authorEl.dataset.chatAuthorIdx);
        const msg = Number.isInteger(idx) ? this.messages[idx] : undefined;
        if (msg && !msg.system) {
          this.cb.onAuthorClick?.(msg);
        }
      }
    });

    this.inputEl.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.code === 'Enter') {
        const text = this.inputEl.value.trim();
        this.inputEl.value = '';
        this.userScrolledUp = false;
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

  private updateScrollStickiness(): void {
    const distFromBottom = this.listEl.scrollHeight - this.listEl.scrollTop - this.listEl.clientHeight;
    this.userScrolledUp = distFromBottom > 18;
  }

  setVisible(show: boolean): void {
    this.visible = show;
    this.root.style.display = show ? 'flex' : 'none';
    if (!show && this.typing) this.setTyping(false);
  }

  openInput(): void {
    if (!this.visible) return;
    this.userScrolledUp = false;
    this.setTyping(true);
    this.inputEl.focus();
    requestAnimationFrame(() => {
      this.listEl.scrollTop = this.listEl.scrollHeight;
    });
  }

  private setTyping(active: boolean): void {
    this.typing = active;
    this.root.classList.toggle('typing', active);
    this.root.classList.toggle('idle', !active && this.idleTimer > 5);
    if (active) {
      this.idleTimer = 0;
      this.root.classList.remove('idle');
    } else {
      this.userScrolledUp = false;
      this.inputEl.blur();
      this.listEl.scrollTop = this.listEl.scrollHeight;
    }
    this.cb.onTypingChange(active);
  }

  push(msg: ChatMessage): void {
    const preserveScroll = this.typing && this.userScrolledUp;
    const prevScrollTop = this.listEl.scrollTop;
    const prevScrollHeight = this.listEl.scrollHeight;
    let shifted = false;
    this.messages.push(msg);
    if (this.messages.length > MAX_MESSAGES) {
      this.messages.shift();
      shifted = true;
    }
    this.idleTimer = 0;
    this.root.classList.remove('idle');
    this.render(preserveScroll, prevScrollTop, prevScrollHeight, shifted);
  }

  update(dt: number): void {
    if (!this.visible || this.typing) return;
    this.idleTimer += dt;
    if (this.idleTimer > 5.5) this.root.classList.add('idle');
  }

  clear(): void {
    this.messages.length = 0;
    this.userScrolledUp = false;
    this.render(false, 0, 0, false);
  }

  private render(preserveScroll = false, prevScrollTop = 0, prevScrollHeight = 0, shifted = false): void {
    this.listEl.innerHTML = this.messages
      .map((m, idx) => {
        if (m.system) {
          return `<div class="chat-line sys">${escapeHtml(m.text)}</div>`;
        }
        const col = m.color ?? '#cbd5e1';
        const botPill = m.isBot ? `<span class="bot-tag">BOT</span>` : '';
        const nameInner = m.isAdmin
          ? renderStyledNameHtml(m.author, true)
          : `<span class="chat-author" style="color:${col}">${escapeHtml(m.author)}</span>`;
        const authorHtml = `<span class="chat-author-click clickable-name" data-chat-author-idx="${idx}" title="View Profile">${nameInner}</span>${botPill}<span class="chat-author" style="color:${col}">:</span>`;
        return `<div class="chat-line"><span class="chat-lv">[Lv. ${m.level}]</span> ${authorHtml} <span class="chat-text">${escapeHtml(m.text)}</span></div>`;
      })
      .join('');
    if (preserveScroll) {
      if (shifted) {
        const delta = this.listEl.scrollHeight - prevScrollHeight;
        this.listEl.scrollTop = Math.max(0, prevScrollTop + delta);
      } else {
        this.listEl.scrollTop = prevScrollTop;
      }
    } else {
      this.listEl.scrollTop = this.listEl.scrollHeight;
    }
  }

  destroy(): void {
    this.root.remove();
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
