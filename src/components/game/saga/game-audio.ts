"use client";

/**
 * 游戏页音频引擎（2026-12-08 升级版）
 *
 * 解决三个老问题：
 *   1. 修复浏览器自动播放死锁：首次被拦截后不再静默降级到无声合成器，而是持续等待
 *      下一次点击/按键，在用户手势内同步拉起 `<audio>` 播放；
 *   2. 开源 CC0 曲库 + 分类循环：武侠古风（竹林月影/古刹晨钟/纸灯烟雨）、
 *      轻流行（流光晴午/落笔听雨）、战意（剑拔弩张），支持「同类循环」与「单曲循环」；
 *   3. BGM 与交互 SFX 完全独立开关 & 独立音量，交互音效（弹窗/推演/传音/落定）带节流与克制音量，绝不吵闹。
 */

export type BgmMode = "game" | "battle";
/**
 * 曲库分类（2026-12-12 扩充：用户要「武侠/仙剑/修仙/白噪，多几种」）。
 *
 * 白噪不是 mp3：它是 WebAudio 实时合成的环境声（雨/篝火/风/溪），
 * 零素材、离线可用、可无限循环——放 mp3 反而是 6MB 的浪费。
 */
export type MusicCategory = "wuxia" | "xianxia" | "xiuxian" | "noise" | "pop" | "battle";
/** 白噪类型：合成参数不同，听感不同 */
export type NoiseKind = "rain" | "fire" | "wind" | "stream";
export type BgmLoopMode = "single" | "category";
export type SfxKind = "modal" | "click" | "story" | "chat" | "seal";

export interface MusicSong {
  id: string;
  title: string;
  desc: string;
  category: MusicCategory;
  categoryLabel: string;
  /** mp3 路径（noise 类没有文件） */
  file?: string;
  /** 播放方式：file＝音频文件；noise＝实时合成 */
  kind?: "file" | "noise";
  /** 合成类型（kind=noise 时必填） */
  noise?: NoiseKind;
}

export const MUSIC_CATEGORIES: Array<{ id: MusicCategory; label: string }> = [
  { id: "wuxia", label: "武侠古风" },
  { id: "xianxia", label: "仙侠·仙剑风" },
  { id: "xiuxian", label: "修仙" },
  { id: "noise", label: "白噪·纯音乐" },
  { id: "pop", label: "轻流行" },
  { id: "battle", label: "战意" },
];

/** 开源 CC0 1.0 曲库（已落盘 public/audio/bgm/*.mp3，离线可用）+ 白噪合成 */
export const MUSIC_SONGS: MusicSong[] = [
  {
    id: "wuxia-moon",
    title: "竹林月影",
    desc: "竹笛清幽 · 古风夜色",
    category: "wuxia",
    categoryLabel: "武侠古风",
    file: "/audio/bgm/wuxia-moon.mp3",
  },
  {
    // 仙剑那一挂的味道：江湖在雨里，灯在檐下（原「纸灯烟雨」归到这一类）
    id: "wuxia-rain",
    title: "纸灯烟雨",
    desc: "排箫绵柔 · 仙侠江湖的雨夜",
    category: "xianxia",
    categoryLabel: "仙侠·仙剑风",
    file: "/audio/bgm/wuxia-rain.mp3",
  },
  {
    // 修仙：山门晨课、古刹钟声（原「古刹晨钟」）
    id: "wuxia-dawn",
    title: "古刹晨钟",
    desc: "山风悠长 · 山门晨课",
    category: "xiuxian",
    categoryLabel: "修仙",
    file: "/audio/bgm/wuxia-dawn.mp3",
  },
  {
    id: "noise-rain",
    title: "雨落瓦檐",
    desc: "白噪 · 暴雨与滴水（实时合成，可无限循环）",
    category: "noise",
    categoryLabel: "白噪·纯音乐",
    kind: "noise",
    noise: "rain",
  },
  {
    id: "noise-fire",
    title: "篝火客栈",
    desc: "白噪 · 柴火爆裂与低鸣",
    category: "noise",
    categoryLabel: "白噪·纯音乐",
    kind: "noise",
    noise: "fire",
  },
  {
    id: "noise-wind",
    title: "风过竹林",
    desc: "白噪 · 长风过叶",
    category: "noise",
    categoryLabel: "白噪·纯音乐",
    kind: "noise",
    noise: "wind",
  },
  {
    id: "noise-stream",
    title: "山涧流水",
    desc: "白噪 · 溪石间的水声",
    category: "noise",
    categoryLabel: "白噪·纯音乐",
    kind: "noise",
    noise: "stream",
  },
  {
    id: "pop-golden",
    title: "流光晴午",
    desc: "木吉他轻拍 · 都市暖调",
    category: "pop",
    categoryLabel: "轻流行",
    file: "/audio/bgm/pop-golden.mp3",
  },
  {
    id: "pop-ink",
    title: "落笔听雨",
    desc: "舒缓轻韵 · 专注阅读",
    category: "pop",
    categoryLabel: "轻流行",
    file: "/audio/bgm/pop-ink.mp3",
  },
  {
    id: "battle-strike",
    title: "剑拔弩张",
    desc: "急促鼓点 · 交锋战意",
    category: "battle",
    categoryLabel: "战意",
    file: "/audio/bgm/battle-strike.mp3",
  },
];

const DEFAULT_TRACK = "wuxia-moon";
const LEGACY_TRACK_MAP: Record<string, string> = {
  cycle: "wuxia-moon",
  "song-pine": "wuxia-moon",
  "song-moon": "wuxia-rain",
  "song-blade": "battle-strike",
};

const MUTE_KEY = "nf-audio-muted";
const VOLUME_KEY = "nf-audio-volume";
const BGM_MUTE_KEY = "nf-bgm-muted";
const BGM_VOLUME_KEY = "nf-bgm-volume";
const SFX_MUTE_KEY = "nf-sfx-muted";
const SFX_VOLUME_KEY = "nf-sfx-volume";
const TRACK_KEY = "nf-bgm-track";
const LOOP_KEY = "nf-bgm-loop";

const DICE_SFX = ["/audio/sfx/dice-throw-1.wav", "/audio/sfx/dice-throw-2.wav"];

const SFX_FILES: Record<SfxKind, { file: string; gain: number }> = {
  modal: { file: "/audio/sfx/ui-modal.wav", gain: 0.32 },
  click: { file: "/audio/sfx/ui-click.wav", gain: 0.25 },
  story: { file: "/audio/sfx/story-turn.wav", gain: 0.35 },
  chat: { file: "/audio/sfx/chat-recv.wav", gain: 0.42 },
  seal: { file: "/audio/sfx/verdict-seal.wav", gain: 0.55 },
};

export function resolveTrackId(raw: string | null | undefined): string {
  const key = (raw || "").trim();
  if (!key) return DEFAULT_TRACK;
  if (LEGACY_TRACK_MAP[key]) return LEGACY_TRACK_MAP[key];
  if (MUSIC_SONGS.some((s) => s.id === key)) return key;
  return DEFAULT_TRACK;
}

class GameAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private mode: BgmMode | null = null;

  private bgmMuted = false;
  private sfxMuted = false;
  private bgmVolume = 0.32;
  private sfxVolume = 0.38;
  private trackChoice = DEFAULT_TRACK;
  private loopMode: BgmLoopMode = "category";

  private armed = false;
  private bgmUnlocked = false;
  private pendingUnlock = false;
  private unlockHandler: (() => void) | null = null;
  private fadeTimer: number | null = null;

  private lastTickAt = 0;
  private lastChimeAt = 0;
  private lastSfxAt: Record<string, number> = {};
  private duckTimer: number | null = null;

  private sfxEls = new Map<string, HTMLAudioElement>();
  private bgmEl: HTMLAudioElement | null = null;
  private rollLoopEl: HTMLAudioElement | null = null;
  private listeners = new Set<() => void>();

  constructor() {
    this.loadFromStorage();
  }

  private loadFromStorage() {
    if (typeof window === "undefined") return;
    try {
      const legacyMuted = localStorage.getItem(MUTE_KEY);
      const bm = localStorage.getItem(BGM_MUTE_KEY);
      const sm = localStorage.getItem(SFX_MUTE_KEY);
      this.bgmMuted = bm !== null ? bm === "1" : legacyMuted === "1";
      this.sfxMuted = sm !== null ? sm === "1" : legacyMuted === "1";

      const legacyVol = Number(localStorage.getItem(VOLUME_KEY));
      const bv = Number(localStorage.getItem(BGM_VOLUME_KEY));
      const sv = Number(localStorage.getItem(SFX_VOLUME_KEY));
      if (Number.isFinite(bv) && localStorage.getItem(BGM_VOLUME_KEY) !== null) {
        this.bgmVolume = Math.max(0, Math.min(1, bv));
      } else if (Number.isFinite(legacyVol) && localStorage.getItem(VOLUME_KEY) !== null) {
        this.bgmVolume = Math.max(0, Math.min(1, legacyVol));
      }
      if (Number.isFinite(sv) && localStorage.getItem(SFX_VOLUME_KEY) !== null) {
        this.sfxVolume = Math.max(0, Math.min(1, sv));
      } else if (Number.isFinite(legacyVol) && localStorage.getItem(VOLUME_KEY) !== null) {
        this.sfxVolume = Math.max(0, Math.min(1, legacyVol));
      }

      this.trackChoice = resolveTrackId(localStorage.getItem(TRACK_KEY));
      const lm = localStorage.getItem(LOOP_KEY);
      this.loopMode = lm === "single" ? "single" : "category";
    } catch {
      /* 隐私模式等，忽略 */
    }
  }

  private emit() {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        /* ignore */
      }
    }
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  // ── 独立读写（BGM & SFX） ─────────────────────────────────

  getBgmMuted(): boolean {
    return this.bgmMuted;
  }

  getSfxMuted(): boolean {
    return this.sfxMuted;
  }

  getBgmVolume(): number {
    return this.bgmVolume;
  }

  getSfxVolume(): number {
    return this.sfxVolume;
  }

  getLoopMode(): BgmLoopMode {
    return this.loopMode;
  }

  getTrackChoice(): string {
    return this.trackChoice;
  }

  getCurrentSong(): MusicSong | null {
    if (!this.mode) return this.resolveCurrentSong();
    return this.resolveCurrentSong();
  }

  setBgmMuted(next: boolean) {
    this.bgmMuted = next;
    try {
      localStorage.setItem(BGM_MUTE_KEY, next ? "1" : "0");
    } catch {
      /* ignore */
    }
    // 白噪走合成，静音要停流（只把 gain 设 0 也能静，但白占一条音频流）
    if (next) {
      this.stopNoise();
    } else if (this.resolveCurrentSong().kind === "noise" && this.mode) {
      this.startBgmFile(true);
    }
    if (this.bgmEl) {
      if (next) {
        this.clearFade();
        this.bgmEl.volume = 0;
        try {
          this.bgmEl.pause();
        } catch {
          /* ignore */
        }
      } else {
        this.startBgmFile(true);
      }
    } else if (!next && this.mode) {
      this.startBgmFile(true);
    }
    this.emit();
  }

  setSfxMuted(next: boolean) {
    this.sfxMuted = next;
    try {
      localStorage.setItem(SFX_MUTE_KEY, next ? "1" : "0");
    } catch {
      /* ignore */
    }
    if (next) this.stopRollLoop();
    if (this.sfxBus && this.ctx) {
      this.sfxBus.gain.setTargetAtTime(this.sfxLevel(), this.ctx.currentTime, 0.04);
    }
    this.emit();
  }

  setBgmVolume(next: number) {
    this.bgmVolume = Math.max(0, Math.min(1, next));
    try {
      localStorage.setItem(BGM_VOLUME_KEY, String(this.bgmVolume));
    } catch {
      /* ignore */
    }
    if (this.bgmEl && !this.bgmMuted) {
      this.clearFade();
      this.bgmEl.volume = this.fileVolume();
    }
    this.syncNoiseVolume();
    this.emit();
  }

  setSfxVolume(next: number) {
    this.sfxVolume = Math.max(0, Math.min(1, next));
    try {
      localStorage.setItem(SFX_VOLUME_KEY, String(this.sfxVolume));
    } catch {
      /* ignore */
    }
    if (this.sfxBus && this.ctx) {
      this.sfxBus.gain.setTargetAtTime(this.sfxLevel(), this.ctx.currentTime, 0.04);
    }
    this.emit();
  }

  setLoopMode(next: BgmLoopMode) {
    this.loopMode = next === "single" ? "single" : "category";
    try {
      localStorage.setItem(LOOP_KEY, this.loopMode);
    } catch {
      /* ignore */
    }
    if (this.bgmEl) {
      this.bgmEl.loop = this.loopMode === "single" || this.mode === "battle";
    }
    this.emit();
  }

  setTrackChoice(id: string) {
    this.trackChoice = resolveTrackId(id);
    try {
      localStorage.setItem(TRACK_KEY, this.trackChoice);
    } catch {
      /* ignore */
    }
    if (!this.bgmMuted) {
      this.startBgmFile(true);
    }
    this.emit();
  }

  // ── 兼容旧 API（供已有调用方使用） ────────────────────────

  getMuted(): boolean {
    return this.bgmMuted && this.sfxMuted;
  }

  setMuted(next: boolean) {
    this.setBgmMuted(next);
    this.setSfxMuted(next);
    try {
      localStorage.setItem(MUTE_KEY, next ? "1" : "0");
    } catch {
      /* ignore */
    }
  }

  getVolume(): number {
    return this.bgmVolume;
  }

  setVolume(next: number) {
    this.setBgmVolume(next);
    try {
      localStorage.setItem(VOLUME_KEY, String(this.bgmVolume));
    } catch {
      /* ignore */
    }
  }

  // ── 生命周期与自动播放解锁（修死锁） ───────────────────────

  arm() {
    if (typeof window === "undefined" || this.armed) return;
    this.armed = true;
    const onGesture = () => {
      this.warmSfx();
      const ctx = this.ensureCtx();
      if (ctx && ctx.state === "suspended") {
        void ctx.resume().catch(() => {});
      }
      if (!this.bgmMuted && this.mode && (!this.bgmUnlocked || this.pendingUnlock || this.bgmEl?.paused)) {
        this.startBgmFile(false);
      }
    };
    this.unlockHandler = onGesture;
    window.addEventListener("pointerdown", onGesture, { passive: true });
    window.addEventListener("keydown", onGesture, { passive: true });
    window.addEventListener("touchstart", onGesture, { passive: true });
  }

  private disarmIfUnlocked() {
    if (typeof window === "undefined" || !this.bgmUnlocked || !this.unlockHandler) return;
    window.removeEventListener("pointerdown", this.unlockHandler);
    window.removeEventListener("keydown", this.unlockHandler);
    window.removeEventListener("touchstart", this.unlockHandler);
    this.unlockHandler = null;
    this.armed = false;
  }

  start(mode: BgmMode = "game") {
    this.mode = mode;
    if (this.bgmMuted) return;
    this.startBgmFile(true);
    this.emit();
  }

  setMode(mode: BgmMode) {
    if (this.mode === mode) return;
    this.start(mode);
  }

  stop() {
    this.mode = null;
    this.clearFade();
    if (this.bgmEl) {
      try {
        this.bgmEl.pause();
      } catch {
        /* ignore */
      }
    }
    this.stopRollLoop();
    this.emit();
  }

  // ── BGM 播放与同类/单曲循环 ────────────────────────────────

  private resolveCurrentSong(): MusicSong {
    if (this.mode === "battle") {
      return MUSIC_SONGS.find((s) => s.category === "battle") || MUSIC_SONGS[0];
    }
    return MUSIC_SONGS.find((s) => s.id === this.trackChoice) || MUSIC_SONGS[0];
  }

  private advanceTrackInCategory() {
    const cur = this.resolveCurrentSong();
    const pool = MUSIC_SONGS.filter((s) => s.category === cur.category);
    if (pool.length <= 1) return;
    const idx = pool.findIndex((s) => s.id === cur.id);
    const next = pool[(idx + 1) % pool.length];
    this.trackChoice = next.id;
    try {
      localStorage.setItem(TRACK_KEY, this.trackChoice);
    } catch {
      /* ignore */
    }
    this.emit();
  }

  private clearFade() {
    if (this.fadeTimer != null) {
      window.clearInterval(this.fadeTimer);
      this.fadeTimer = null;
    }
  }

  private fadeInBgm(targetVol: number, durationMs = 360) {
    if (!this.bgmEl || typeof window === "undefined") return;
    this.clearFade();
    const steps = 12;
    const stepMs = Math.max(16, Math.floor(durationMs / steps));
    let tick = 0;
    this.bgmEl.volume = Math.min(targetVol, 0.02);
    this.fadeTimer = window.setInterval(() => {
      tick += 1;
      if (!this.bgmEl || this.bgmMuted) {
        this.clearFade();
        return;
      }
      const ratio = Math.min(1, tick / steps);
      this.bgmEl.volume = targetVol * ratio;
      if (ratio >= 1) this.clearFade();
    }, stepMs);
  }

  private startBgmFile(withFade: boolean) {
    if (typeof window === "undefined" || this.bgmMuted) return;
    try {
      /**
       * 白噪先分流（2026-12-12）：这一类没有 mp3，是 WebAudio 实时合成的环境声。
       * 放在这里而不是另起一个入口，是因为所有调用点（选曲、开局、静音恢复、
       * 解锁手势）都会走到 startBgmFile —— 只有一个出口才不会漏。
       */
      const songNow = this.resolveCurrentSong();
      if (songNow.kind === "noise") {
        if (this.bgmEl && !this.bgmEl.paused) this.bgmEl.pause();
        this.startNoise(songNow.noise || "rain");
        this.bgmUnlocked = true;
        return;
      }
      this.stopNoise();

      if (!this.bgmEl) {
        this.bgmEl = new Audio();
        this.bgmEl.preload = "auto";
        this.bgmEl.addEventListener("ended", () => {
          if (this.bgmMuted || !this.mode) return;
          if (this.mode === "game" && this.loopMode === "category") {
            this.advanceTrackInCategory();
          }
          this.startBgmFile(false);
        });
      }
      const song = this.resolveCurrentSong();
      const current = this.bgmEl.getAttribute("src") || "";
      const file = song.file || "";
      if (file && !current.endsWith(file)) {
        this.bgmEl.src = file;
      }
      this.bgmEl.loop = this.loopMode === "single" || this.mode === "battle";
      const targetVol = this.fileVolume();
      if (withFade) this.fadeInBgm(targetVol);
      else this.bgmEl.volume = targetVol;

      const p = this.bgmEl.play();
      if (p && typeof p.then === "function") {
        void p
          .then(() => {
            this.bgmUnlocked = true;
            this.pendingUnlock = false;
            this.disarmIfUnlocked();
          })
          .catch(() => {
            // 浏览器拦住了无手势播放：不要切去无声模式，留待下一次点击拉起
            this.pendingUnlock = true;
            if (!this.armed) this.arm();
          });
      }
    } catch {
      this.pendingUnlock = true;
    }
  }

  // ── 克制交互音效 ──────────────────────────────────────────

  private warmSfx() {
    if (typeof window === "undefined") return;
    const allPaths = [...DICE_SFX, ...Object.values(SFX_FILES).map((s) => s.file)];
    for (const src of allPaths) {
      if (this.sfxEls.has(src)) continue;
      try {
        const el = new Audio(src);
        el.preload = "auto";
        el.volume = 0;
        this.sfxEls.set(src, el);
      } catch {
        /* ignore */
      }
    }
  }

  playSfx(kind: SfxKind) {
    if (typeof window === "undefined" || this.sfxMuted || this.sfxVolume <= 0) return;
    const now = Date.now();
    if (now - (this.lastSfxAt[kind] || 0) < 180) return;
    this.lastSfxAt[kind] = now;

    const spec = SFX_FILES[kind];
    if (!spec) return;
    this.warmSfx();
    try {
      const base = this.sfxEls.get(spec.file);
      const el = base ? (base.cloneNode(true) as HTMLAudioElement) : new Audio(spec.file);
      el.loop = false;
      el.volume = Math.max(0.02, Math.min(0.65, this.sfxVolume * spec.gain));
      void el.play().catch(() => {});
    } catch {
      /* ignore */
    }
  }

  // ── 投骰：压低 BGM，骰声独占 ──────────────────────────────

  duckBgm(ms = 1900) {
    if (typeof window === "undefined") return;
    if (this.bgmEl && !this.bgmMuted) {
      this.clearFade();
      this.bgmEl.volume = this.fileVolume() * 0.14;
    }
    if (this.duckTimer != null) window.clearTimeout(this.duckTimer);
    this.duckTimer = window.setTimeout(() => {
      if (this.bgmEl && !this.bgmMuted) this.bgmEl.volume = this.fileVolume();
    }, ms);
  }

  private stopRollLoop() {
    if (this.rollLoopEl) {
      try {
        this.rollLoopEl.pause();
        this.rollLoopEl.currentTime = 0;
      } catch {
        /* ignore */
      }
      this.rollLoopEl = null;
    }
  }

  rollStart() {
    if (this.sfxMuted) return;
    this.duckBgm(2000);
    const ctx = this.ensureCtx();
    this.warmSfx();
    if (DICE_SFX.length > 0) {
      this.stopRollLoop();
      const el = this.sfxEls.get(DICE_SFX[Math.floor(Math.random() * DICE_SFX.length)]);
      if (el) {
        try {
          el.loop = true;
          el.volume = Math.min(0.75, this.sfxVolume * 1.0);
          el.currentTime = 0;
          void el
            .play()
            .then(() => {
              this.rollLoopEl = el;
            })
            .catch(() => {});
        } catch {
          /* ignore */
        }
      }
    }
    if (!ctx) return;
    const t = ctx.currentTime;
    this.wood(t, 190, 0.24, 0.34);
    this.noise(t + 0.02, 0.2, 900, 0.14);
  }

  rollTick() {
    if (this.rollLoopEl || this.sfxMuted) return;
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (now - this.lastTickAt < 0.11) return;
    this.lastTickAt = now;
    this.wood(now, 520 + Math.random() * 260, 0.055, 0.12);
  }

  rollReveal(label: string) {
    this.stopRollLoop();
    if (this.sfxMuted) return;
    const ctx = this.ensureCtx();
    if (DICE_SFX.length > 0) {
      const el = this.sfxEls.get(DICE_SFX[Math.floor(Math.random() * DICE_SFX.length)]);
      if (el) {
        try {
          el.loop = false;
          el.volume = Math.min(0.8, this.sfxVolume * 1.1);
          el.currentTime = 0;
          void el.play().catch(() => {});
        } catch {
          /* ignore */
        }
      }
    }
    if (!ctx) return;
    const t = ctx.currentTime + 0.06;
    this.duckBgm(1300);
    if (label === "大成功") {
      this.gong(t, 2.1, 0.42);
      this.pluck(587.33, t + 0.02, 1.1, 0.22);
    } else if (label === "成功") {
      this.wood(t, 330, 0.2, 0.26);
      this.pluck(440.0, t + 0.02, 0.9, 0.2);
    } else if (label === "勉强成功") {
      this.wood(t, 240, 0.24, 0.22);
    } else if (label === "大失败") {
      this.gong(t, 1.8, 0.38, true);
      this.noise(t, 0.6, 320, 0.18);
    } else {
      this.wood(t, 140, 0.32, 0.28);
    }
  }

  clash(intensity: number) {
    if (this.sfxMuted) return;
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const power = Math.max(0.2, Math.min(1, intensity));
    const t = ctx.currentTime;
    this.noise(t, 0.1 + power * 0.12, 3200 + power * 1800, 0.14 + power * 0.18);
    this.blade(t, 1700 + power * 900, 0.16 + power * 0.1, 0.18 + power * 0.18);
    this.blade(t + 0.01, 2600 + power * 1200, 0.12, 0.12 + power * 0.12);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = power > 0.7 ? "sawtooth" : "triangle";
    osc.frequency.setValueAtTime(150 + power * 60, t);
    osc.frequency.exponentialRampToValueAtTime(48, t + 0.1 + power * 0.12);
    gain.gain.setValueAtTime((0.05 + power * 0.06) * this.sfxLevel(), t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.16 + power * 0.12);
    osc.connect(gain);
    gain.connect(this.sfxBus || this.master!);
    osc.start(t);
    osc.stop(t + 0.3 + power * 0.15);
  }

  async testSound(): Promise<{ ok: boolean; reason?: string }> {
    this.ensureCtx();
    this.warmSfx();
    const file = SFX_FILES.seal.file;
    try {
      const el = new Audio(file);
      el.loop = false;
      el.volume = Math.max(0.15, Math.min(0.85, this.sfxVolume || 0.45));
      await el.play();
      if (!this.bgmMuted && this.mode && this.bgmEl?.paused) {
        this.startBgmFile(true);
      }
      return { ok: true };
    } catch {
      return { ok: false, reason: "浏览器拦截了播放：请先点击页面任意位置再试" };
    }
  }

  discoverChime(kind: "item" | "person" | "insight" | "exp" = "insight") {
    if (this.sfxMuted) return;
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    if (now - this.lastChimeAt < 1.5) return;
    this.lastChimeAt = now;
    const base = kind === "item" ? 660 : kind === "person" ? 784 : kind === "exp" ? 523.25 : 880;
    this.pluck(base, now, 0.45, 0.08);
    this.pluck(base * 1.5, now + 0.08, 0.4, 0.05);
  }

  // ── 内部音量与合成音色 ────────────────────────────────────

  private sfxLevel(): number {
    return this.sfxMuted ? 0 : Math.min(1.0, this.sfxVolume * 0.9);
  }

  private fileVolume(): number {
    return this.bgmMuted ? 0 : Math.min(0.65, this.bgmVolume * 0.65);
  }

  // ── 白噪合成（2026-12-12）──────────────────────────────────
  //
  // 为什么合成而不是 mp3：雨/火/风/溪是**噪声**，没有旋律也不该循环出接缝。
  // 六秒棕噪 buffer 循环＋单段滤波，体积为零、离线可用、听感连绵不断。

  private noiseNode: { gain: GainNode; stop: () => void } | null = null;

  private noiseLevel(): number {
    return this.bgmMuted ? 0 : Math.min(0.65, this.bgmVolume * 0.65);
  }

  private startNoise(kind: NoiseKind) {
    const ctx = this.ensureCtx();
    if (!ctx || !this.master) return;
    if (this.noiseNode) return; // 已经在放同一条流，不叠第二份（叠了会越来越响）
    const seconds = 6;
    const len = Math.max(1, Math.floor(ctx.sampleRate * seconds));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      // 一阶积分成棕噪：比纯白噪柔和，更接近真实的雨与风
      last = (last + 0.02 * white) / 1.02;
      data[i] = last * 3.2;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    const preset: Record<NoiseKind, { type: BiquadFilterType; freq: number; q: number }> = {
      rain: { type: "highpass", freq: 1200, q: 0.7 },
      fire: { type: "lowpass", freq: 900, q: 0.9 },
      wind: { type: "lowpass", freq: 480, q: 0.5 },
      stream: { type: "bandpass", freq: 1600, q: 0.8 },
    };
    const p = preset[kind] || preset.rain;
    filter.type = p.type;
    filter.frequency.value = p.freq;
    filter.Q.value = p.q;

    const gain = ctx.createGain();
    gain.gain.value = this.noiseLevel();

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.master);
    src.start();
    this.noiseNode = {
      gain,
      stop: () => {
        try { src.stop(); } catch { /* 已停 */ }
        try { src.disconnect(); filter.disconnect(); gain.disconnect(); } catch { /* ignore */ }
      },
    };
  }

  private stopNoise() {
    if (!this.noiseNode) return;
    try { this.noiseNode.stop(); } catch { /* ignore */ }
    this.noiseNode = null;
  }

  /** 音量/静音变化时同步白噪（否则调了滑块只有 mp3 变、白噪不变） */
  private syncNoiseVolume() {
    if (!this.noiseNode || !this.ctx) return;
    try {
      this.noiseNode.gain.gain.setTargetAtTime(this.noiseLevel(), this.ctx.currentTime, 0.08);
    } catch { /* ignore */ }
  }

  private ensureCtx(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (!this.ctx) {
      const AC = (window as any).AudioContext || (window as any).webkitAudioContext;
      if (!AC) return null;
      const created: AudioContext = new AC();
      const master = created.createGain();
      master.gain.value = 0.7;
      master.connect(created.destination);
      const sfxBus = created.createGain();
      sfxBus.gain.value = this.sfxLevel();
      sfxBus.connect(master);
      this.ctx = created;
      this.master = master;
      this.sfxBus = sfxBus;
    }
    const ctx = this.ctx;
    if (!ctx) return null;
    if (ctx.state === "suspended") void ctx.resume().catch(() => {});
    return ctx;
  }

  private pluck(freq: number, at: number, dur: number, vol: number) {
    const ctx = this.ctx;
    if (!ctx || !this.sfxBus) return;
    const osc = ctx.createOscillator();
    const over = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.value = freq;
    over.type = "sine";
    over.frequency.value = freq * 2.01;
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(2200, at);
    filter.frequency.exponentialRampToValueAtTime(700, at + dur);
    const peak = Math.max(0.0002, vol * this.sfxLevel());
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(peak, at + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    osc.connect(filter);
    over.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxBus);
    osc.start(at);
    over.start(at);
    osc.stop(at + dur + 0.05);
    over.stop(at + dur + 0.05);
  }

  private wood(at: number, freq: number, dur: number, vol: number) {
    const ctx = this.ctx;
    if (!ctx || !this.sfxBus) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(freq, at);
    osc.frequency.exponentialRampToValueAtTime(Math.max(60, freq * 0.45), at + dur);
    gain.gain.setValueAtTime(Math.max(0.0002, vol * this.sfxLevel()), at);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    osc.connect(gain);
    gain.connect(this.sfxBus);
    osc.start(at);
    osc.stop(at + dur + 0.03);
  }

  private blade(at: number, freq: number, dur: number, vol: number) {
    const ctx = this.ctx;
    if (!ctx || !this.sfxBus) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, at);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.72, at + dur);
    gain.gain.setValueAtTime(Math.max(0.0002, vol * this.sfxLevel()), at);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    osc.connect(gain);
    gain.connect(this.sfxBus);
    osc.start(at);
    osc.stop(at + dur + 0.03);
  }

  private gong(at: number, dur: number, vol: number, dark = false) {
    const ctx = this.ctx;
    if (!ctx || !this.sfxBus) return;
    const base = dark ? 130 : 220;
    const partials = dark ? [1, 1.51, 2.13] : [1, 1.5, 2.01, 2.66];
    for (const p of partials) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = base * p;
      const peak = Math.max(0.0002, (vol / partials.length) * this.sfxLevel());
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(peak, at + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      osc.connect(gain);
      gain.connect(this.sfxBus);
      osc.start(at);
      osc.stop(at + dur + 0.05);
    }
  }

  private noise(at: number, dur: number, cutoff: number, vol: number) {
    const ctx = this.ctx;
    if (!ctx || !this.sfxBus) return;
    const frames = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buffer = ctx.createBuffer(1, frames, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < frames; i++) data[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = cutoff;
    filter.Q.value = 0.8;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(Math.max(0.0002, vol * this.sfxLevel()), at);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxBus);
    src.start(at);
    src.stop(at + dur + 0.02);
  }
}

export const gameAudio = new GameAudio();
