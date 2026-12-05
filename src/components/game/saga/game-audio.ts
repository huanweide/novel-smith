"use client";

/**
 * 游戏页音频引擎（2026-12-05）
 *
 * 用户要求：
 *   · 写作时有整体 BGM，可以关闭；
 *   · 播完一首换一首，也能固定某一首；
 *   · 投骰时把整体 BGM 压下去，让骰子音效更响；
 *   · 不同事件不同声音：战斗有纯粹的剑声、音量更大；发现东西/获得经验有轻音效，但不吵、不频繁。
 *
 * 曲库是**内置合成的三套古风曲牌**（松风 / 月下 / 剑鸣）：
 * 不依赖网络与版权，Electron 离线也能播；一首约 48 秒，自动换下一首，
 * 玩家也可在设置里固定一首。合成音色是古筝拨弦、长笛、低音与战鼓。
 *
 * 三条音量总线：
 *   bgmBus（会被投骰 duck）→ master → destination
 *   sfxBus（骰子/剑声/发现音，不受 duck 影响，音量更大）→ master
 * 浏览器自动播放策略：页面挂载 arm()，第一次点击/按键解锁后才真正出声。
 */

export type BgmMode = "game" | "battle";

export interface MusicSong {
  id: string;
  title: string;
  desc: string;
}

/** 三套曲牌（合成，无需外部文件） */
export const MUSIC_SONGS: MusicSong[] = [
  { id: "song-pine", title: "松风", desc: "D 宫 · 古筝与长笛 · 清越" },
  { id: "song-moon", title: "月下", desc: "A 羽 · 慢板 · 苍凉" },
  { id: "song-blade", title: "剑鸣", desc: "D 羽 · 快板 · 战意" },
];

interface SongDef extends MusicSong {
  /** 五声音阶频率 */
  scale: number[];
  bpm: number;
  bass: number;
  bassAlt: number;
  /** 16 分槽里哪些位置拨弦 */
  pluckSlots: number[];
  flute: boolean;
  /** 战鼓间隔（槽数），0=无鼓 */
  drumEvery: number;
}

const SONGS: SongDef[] = [
  {
    id: "song-pine", title: "松风", desc: "D 宫 · 古筝与长笛 · 清越",
    scale: [293.66, 329.63, 369.99, 440.0, 493.88, 587.33],
    bpm: 70, bass: 73.42, bassAlt: 110.0,
    pluckSlots: [0, 2, 4, 6, 8, 10, 12, 14], flute: true, drumEvery: 0,
  },
  {
    id: "song-moon", title: "月下", desc: "A 羽 · 慢板 · 苍凉",
    scale: [220.0, 261.63, 293.66, 329.63, 392.0],
    bpm: 56, bass: 55.0, bassAlt: 82.41,
    pluckSlots: [0, 4, 6, 10, 12], flute: true, drumEvery: 0,
  },
  {
    id: "song-blade", title: "剑鸣", desc: "D 羽 · 快板 · 战意",
    scale: [293.66, 349.23, 392.0, 440.0, 523.25, 587.33],
    bpm: 96, bass: 73.42, bassAlt: 110.0,
    pluckSlots: [0, 2, 3, 5, 6, 8, 9, 11, 12, 14], flute: false, drumEvery: 4,
  },
];

const MUTE_KEY = "nf-audio-muted";
const VOLUME_KEY = "nf-audio-volume";
const TRACK_KEY = "nf-bgm-track";
/** 一首曲牌时长：到点自动换下一首 */
const SONG_SECONDS = 48;

/** 真实骰子音效（Kenney Casino Audio · CC0 1.0，无版权风险） */
const DICE_SFX = ["/audio/sfx/dice-throw-1.wav", "/audio/sfx/dice-throw-2.wav"];

/**
 * BGM 走媒体文件（2026-12-05 用户令）：
 * 测试音用 <audio> 能出声，合成 BGM 却无声——所以三首曲牌离线渲染成 WAV，
 * 运行时同样用 <audio> 播放，与测试音完全同一条通道。
 */
const BGM_FILES: Record<string, string> = {
  "song-pine": "/audio/bgm/song-pine.wav",
  "song-moon": "/audio/bgm/song-moon.wav",
  "song-blade": "/audio/bgm/song-blade.wav",
};

class GameAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private bgmBus: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private timer: number | null = null;
  private mode: BgmMode | null = null;
  private pendingMode: BgmMode | null = null;
  private nextNoteAt = 0;
  private step = 0;
  private muted = false;
  private volume = 0.5;
  private armed = false;
  private lastTickAt = 0;
  private lastChimeAt = 0;
  private duckTimer: number | null = null;
  private songIndex = 0;
  private songStartedAt = 0;
  private trackChoice = "cycle"; // cycle | 曲牌 id
  /** 骰子采样预载池（真实音效，合成兜底） */
  private sfxEls = new Map<string, HTMLAudioElement>();
  /** BGM 媒体元素（与测试音同通道） */
  private bgmEl: HTMLAudioElement | null = null;
  private usingFileBgm = false;

  constructor() {
    if (typeof window === "undefined") return;
    try {
      this.muted = localStorage.getItem(MUTE_KEY) === "1";
      const v = Number(localStorage.getItem(VOLUME_KEY));
      if (Number.isFinite(v) && v >= 0 && v <= 1) this.volume = v;
      this.trackChoice = localStorage.getItem(TRACK_KEY) || "cycle";
    } catch { /* 隐私模式等，忽略 */ }
  }

  // ── 设置 ──────────────────────────────────────────────────

  getMuted(): boolean {
    return this.muted;
  }

  getVolume(): number {
    return this.volume;
  }

  getTrackChoice(): string {
    return this.trackChoice;
  }

  getCurrentSong(): MusicSong | null {
    if (!this.mode) return null;
    return this.currentSong();
  }

  setMuted(next: boolean) {
    this.muted = next;
    try { localStorage.setItem(MUTE_KEY, next ? "1" : "0"); } catch { /* ignore */ }
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(this.outGain(), this.ctx.currentTime, 0.05);
    }
    if (this.bgmEl) {
      this.bgmEl.volume = next ? 0 : this.fileVolume();
      if (next) this.bgmEl.pause();
    }
    if (!next) {
      this.start(this.mode || "game");
    } else {
      this.stopScheduler();
    }
  }

  setVolume(next: number) {
    this.volume = Math.max(0, Math.min(1, next));
    try { localStorage.setItem(VOLUME_KEY, String(this.volume)); } catch { /* ignore */ }
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(this.outGain(), this.ctx.currentTime, 0.05);
    }
    if (this.bgmEl) this.bgmEl.volume = this.fileVolume();
  }

  /** "cycle"=一首播完换下一首；曲牌 id=固定循环 */
  setTrackChoice(id: string) {
    this.trackChoice = id;
    try { localStorage.setItem(TRACK_KEY, id); } catch { /* ignore */ }
    if (id !== "cycle") {
      const idx = SONGS.findIndex((s) => s.id === id);
      if (idx >= 0) {
        this.songIndex = idx;
        this.songStartedAt = Date.now();
        this.step = 0;
      }
    }
    // 正在播就立刻切到新选曲目（媒体通道）
    if (this.mode && !this.muted) this.startBgmFile();
  }

  // ── 生命周期 ──────────────────────────────────────────────

  arm() {
    if (typeof window === "undefined" || this.armed) return;
    this.armed = true;
    const unlock = () => {
      const ctx = this.ensureCtx();
      // 有真实骰子采样就预热（解锁手势内才能顺利出声）
      this.warmSfx();
      // 手势里 resume 成功后再真正启动调度器——只调 startScheduler 会在 suspended 时静音
      if (ctx) {
        void ctx.resume().then(() => {
          const mode = this.pendingMode || this.mode;
          this.pendingMode = null;
          if (mode && !this.muted) this.start(mode);
        }).catch(() => { /* 下次手势再试 */ });
      } else if (this.mode && !this.muted) {
        this.start(this.mode);
      }
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
      window.removeEventListener("touchstart", unlock);
      window.removeEventListener("wheel", unlock);
    };
    window.addEventListener("pointerdown", unlock, { once: true });
    window.addEventListener("keydown", unlock, { once: true });
    window.addEventListener("touchstart", unlock, { once: true, passive: true });
    window.addEventListener("wheel", unlock, { once: true, passive: true });
  }

  start(mode: BgmMode = "game") {
    this.mode = mode;
    if (this.muted) return;
    // BGM 优先走媒体文件——与测试音同一条通道，不受 AudioContext 静音影响
    if (this.startBgmFile()) return;
    const ctx = this.ensureCtx();
    if (!ctx) return;
    if (ctx.state !== "running") {
      this.pendingMode = mode;
      // resume 成功后必须真的把调度器拉起来——否则「已解锁但永远没声」
      void ctx.resume().then(() => {
        const pending = this.pendingMode;
        this.pendingMode = null;
        if (pending && !this.muted) this.start(pending);
      }).catch(() => { /* 下次手势再试 */ });
      return;
    }
    this.songStartedAt = Date.now();
    this.startScheduler();
  }

  setMode(mode: BgmMode) {
    if (this.mode === mode) return;
    this.start(mode);
  }

  stop() {
    this.mode = null;
    this.pendingMode = null;
    this.stopScheduler();
    if (this.bgmEl) {
      try { this.bgmEl.pause(); } catch { /* ignore */ }
    }
    this.usingFileBgm = false;
  }

  // ── BGM 媒体播放（与测试音同通道） ───────────────────────

  /** 返回 true 表示已交给 <audio> 播放 */
  private startBgmFile(): boolean {
    if (typeof window === "undefined" || this.muted) return false;
    try {
      if (!this.bgmEl) {
        this.bgmEl = new Audio();
        this.bgmEl.preload = "auto";
        this.bgmEl.addEventListener("ended", () => {
          if (this.muted || this.mode !== "game") return;
          if (this.trackChoice === "cycle") {
            this.songIndex = (this.songIndex + 1) % SONGS.length;
          }
          this.startBgmFile();
        });
        this.bgmEl.addEventListener("error", () => this.fallbackToSynth());
      }
      const song = this.currentSong();
      const file = BGM_FILES[song.id];
      if (!file) return false;
      // 切歌或刚播完才重设 src，避免每次 start 都重头
      const current = this.bgmEl.getAttribute("src") || "";
      if (!current.endsWith(file)) this.bgmEl.src = file;
      this.bgmEl.loop = this.trackChoice !== "cycle" && this.mode === "game";
      this.bgmEl.volume = this.fileVolume();
      this.stopScheduler();
      this.usingFileBgm = true;
      void this.bgmEl.play().catch(() => this.fallbackToSynth());
      return true;
    } catch {
      return false;
    }
  }

  private fallbackToSynth() {
    this.usingFileBgm = false;
    if (this.bgmEl) {
      try { this.bgmEl.pause(); } catch { /* ignore */ }
    }
    if (this.mode && !this.muted) this.startScheduler();
  }

  // ── 投骰：压低 BGM，骰声独占（默认 1.9 秒后恢复） ─────────

  duckBgm(ms = 1900) {
    const ctx = this.ensureCtx();
    if (this.bgmEl) this.bgmEl.volume = this.fileVolume() * 0.12;
    if (!ctx) {
      if (this.duckTimer != null) window.clearTimeout(this.duckTimer);
      this.duckTimer = window.setTimeout(() => {
        if (this.bgmEl) this.bgmEl.volume = this.fileVolume();
      }, ms);
      return;
    }
    if (this.bgmBus) this.bgmBus.gain.setTargetAtTime(this.bgmLevel() * 0.12, ctx.currentTime, 0.08);
    if (this.duckTimer != null) window.clearTimeout(this.duckTimer);
    this.duckTimer = window.setTimeout(() => {
      if (this.bgmEl) this.bgmEl.volume = this.fileVolume();
      const c = this.ctx;
      if (!c || !this.bgmBus) return;
      this.bgmBus.gain.setTargetAtTime(this.bgmLevel(), c.currentTime, 0.25);
    }, ms);
  }

  // ── 骰子音效：真实采样优先，合成兜底 ─────────────────────

  /** 解锁后预载骰子采样（首次播放不卡） */
  private warmSfx() {
    if (typeof window === "undefined") return;
    for (const src of DICE_SFX) {
      if (this.sfxEls.has(src)) continue;
      try {
        const el = new Audio(src);
        el.preload = "auto";
        el.volume = 0;
        this.sfxEls.set(src, el);
      } catch { /* 隐私模式等，合成兜底 */ }
    }
  }

  private rollLoopEl: HTMLAudioElement | null = null;

  private stopRollLoop() {
    if (this.rollLoopEl) {
      try {
        this.rollLoopEl.pause();
        this.rollLoopEl.currentTime = 0;
      } catch { /* ignore */ }
      this.rollLoopEl = null;
    }
  }

  rollStart() {
    this.duckBgm(2000);
    const ctx = this.ensureCtx();
    this.warmSfx();
    // 真实采样循环播放（文件缺失/播放失败 → 合成兜底）
    if (!this.muted && DICE_SFX.length > 0) {
      this.stopRollLoop();
      const el = this.sfxEls.get(DICE_SFX[Math.floor(Math.random() * DICE_SFX.length)]);
      if (el) {
        try {
          el.loop = true;
          el.volume = Math.min(0.85, this.volume * 1.15);
          el.currentTime = 0;
          void el.play().then(() => { this.rollLoopEl = el; }).catch(() => { /* 合成兜底 */ });
        } catch { /* 合成兜底 */ }
      }
    }
    if (!ctx || this.muted) return;
    const t = ctx.currentTime;
    this.wood(t, 190, 0.24, 0.34);
    this.noise(t + 0.02, 0.2, 900, 0.14);
  }

  rollTick() {
    if (this.rollLoopEl) return; // 真实采样在响，不再叠合成木击
    const ctx = this.ensureCtx();
    if (!ctx || this.muted) return;
    const now = ctx.currentTime;
    if (now - this.lastTickAt < 0.11) return;
    this.lastTickAt = now;
    this.wood(now, 520 + Math.random() * 260, 0.055, 0.12);
  }

  rollReveal(label: string) {
    this.stopRollLoop();
    const ctx = this.ensureCtx();
    // 落定击声：真实采样一次性播放
    if (!this.muted && DICE_SFX.length > 0) {
      const el = this.sfxEls.get(DICE_SFX[Math.floor(Math.random() * DICE_SFX.length)]);
      if (el) {
        try {
          el.loop = false;
          el.volume = Math.min(0.9, this.volume * 1.25);
          el.currentTime = 0;
          void el.play().catch(() => { /* 合成兜底 */ });
        } catch { /* 合成兜底 */ }
      }
    }
    if (!ctx || this.muted) return;
    const t = ctx.currentTime + 0.06; // 稍让开采样击声的头部
    this.duckBgm(1300);
    if (label === "大成功") {
      this.gong(t, 2.1, 0.5);
      this.pluck(SONGS[0].scale[5], t + 0.02, 1.1, 0.26, "sfx");
      this.pluck(SONGS[0].scale[4], t + 0.12, 1.3, 0.22, "sfx");
    } else if (label === "成功") {
      this.wood(t, 330, 0.2, 0.3);
      this.pluck(SONGS[0].scale[3], t + 0.02, 0.9, 0.22, "sfx");
    } else if (label === "勉强成功") {
      this.wood(t, 240, 0.24, 0.26);
      this.pluck(SONGS[0].scale[1], t + 0.02, 0.8, 0.18, "sfx");
    } else if (label === "大失败") {
      this.gong(t, 1.8, 0.46, true);
      this.noise(t, 0.6, 320, 0.22);
    } else {
      this.wood(t, 140, 0.32, 0.34);
      this.noise(t + 0.02, 0.34, 480, 0.16);
    }
  }

  // ── 战斗剑声（纯剑 + 金属相击，音量更大） ───────────────

  clash(intensity: number) {
    const ctx = this.ensureCtx();
    if (!ctx || this.muted) return;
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

  /**
   * 声音自检（2026-12-05 用户令）：
   * 直接用媒体元素播放真实骰子采样——不走 Web Audio 合成，
   * 这样能区分「合成没启动」和「浏览器/系统根本不出声」。
   * 返回 ok=false 时带一句人能看懂的原因。
   */
  async testSound(): Promise<{ ok: boolean; reason?: string }> {
    this.ensureCtx();
    this.warmSfx();
    const el = this.sfxEls.get(DICE_SFX[0]);
    if (el) {
      try {
        el.loop = false;
        el.volume = 0.95;
        el.currentTime = 0;
        await el.play();
        return { ok: true };
      } catch {
        return { ok: false, reason: "浏览器拦截了播放：先点一下页面空白处再试" };
      }
    }
    this.rollReveal("成功");
    const running = this.ctx?.state === "running";
    return running ? { ok: true } : { ok: false, reason: "音频上下文未解锁（需要一次点击/按键）" };
  }

  /** 发现/获得经验：轻、短、限频（1.5 秒内只响一次） */
  discoverChime(kind: "item" | "person" | "insight" | "exp" = "insight") {
    const ctx = this.ensureCtx();
    if (!ctx || this.muted) return;
    const now = ctx.currentTime;
    if (now - this.lastChimeAt < 1.5) return;
    this.lastChimeAt = now;
    const base = kind === "item" ? 660 : kind === "person" ? 784 : kind === "exp" ? 523.25 : 880;
    this.pluck(base, now, 0.5, 0.09, "sfx");
    this.pluck(base * 1.5, now + 0.08, 0.45, 0.06, "sfx");
  }

  // ── 内部：总线与调度 ──────────────────────────────────────

  private currentSong(): SongDef {
    if (this.mode === "battle") return SONGS[2];
    if (this.trackChoice !== "cycle") {
      return SONGS.find((s) => s.id === this.trackChoice) || SONGS[this.songIndex % SONGS.length];
    }
    return SONGS[this.songIndex % SONGS.length];
  }

  /** 一首约 48 秒：自动换下一首（固定曲目时不换） */
  private rotateSongIfNeeded() {
    if (this.mode !== "game" || this.trackChoice !== "cycle") return;
    if (Date.now() - this.songStartedAt < SONG_SECONDS * 1000) return;
    this.songIndex = (this.songIndex + 1) % SONGS.length;
    this.songStartedAt = Date.now();
    this.step = 0;
  }

  private outGain(): number {
    return this.muted ? 0 : this.volume * 0.5;
  }

  private bgmLevel(): number {
    return this.muted ? 0 : this.volume * 0.42;
  }

  private sfxLevel(): number {
    return this.muted ? 0 : Math.min(1.2, this.volume * 1.3);
  }

  /** BGM 媒体元素音量（比音效小，避免盖住骰声与剑声） */
  private fileVolume(): number {
    return this.muted ? 0 : Math.min(0.6, this.volume * 0.42);
  }

  private ensureCtx(): AudioContext | null {
    if (typeof window === "undefined") return null;
    if (!this.ctx) {
      const AC = (window as any).AudioContext || (window as any).webkitAudioContext;
      if (!AC) return null;
      const created: AudioContext = new AC();
      const master = created.createGain();
      master.gain.value = this.outGain();
      master.connect(created.destination);
      const bgmBus = created.createGain();
      bgmBus.gain.value = this.bgmLevel();
      bgmBus.connect(master);
      const sfxBus = created.createGain();
      sfxBus.gain.value = this.sfxLevel();
      sfxBus.connect(master);
      this.ctx = created;
      this.master = master;
      this.bgmBus = bgmBus;
      this.sfxBus = sfxBus;
    }
    const ctx = this.ctx;
    if (!ctx) return null;
    if (ctx.state === "suspended") void ctx.resume().catch(() => {});
    return ctx;
  }

  private stopScheduler() {
    if (this.timer != null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  private startScheduler() {
    if (!this.ctx || this.muted) return;
    this.stopScheduler();
    this.nextNoteAt = this.ctx.currentTime + 0.08;
    this.step = 0;
    this.timer = window.setInterval(() => this.schedule(), 240);
    this.schedule();
  }

  /** 提前量调度：每 240ms 排未来 0.8 秒的音符，避免 setInterval 抖动 */
  private schedule() {
    const ctx = this.ctx;
    // 媒体 BGM 在响时不再叠合成音
    if (!ctx || !this.mode || this.muted || this.usingFileBgm) return;
    this.rotateSongIfNeeded();
    const song = this.currentSong();
    const now = ctx.currentTime;
    if (this.nextNoteAt < now) this.nextNoteAt = now + 0.05;
    const beat = 60 / song.bpm;
    while (this.nextNoteAt < now + 0.8) {
      const t = this.nextNoteAt;
      const s = this.step % 16;
      if (song.pluckSlots.includes(s)) {
        const idx = (this.step * 3 + (s === 0 ? 0 : 1)) % song.scale.length;
        this.pluck(song.scale[idx], t, song.bpm > 80 ? 0.3 : 0.7, 0.05);
      }
      if (s === 0) {
        this.pluck(song.bass, t, 2.4, 0.055);
        if (song.flute) this.flute(song.scale[3] / 2, t, beat * 3.4, 0.03);
      }
      if (s === 8) this.pluck(song.bassAlt, t, 2.0, 0.045);
      if (song.drumEvery > 0 && s % song.drumEvery === 0) this.drum(t, 0.42);
      this.step += 1;
      this.nextNoteAt += beat / 2;
    }
  }

  // ── 合成音色 ──────────────────────────────────────────────

  private pluck(freq: number, at: number, dur: number, vol: number, bus: "bgm" | "sfx" = "bgm") {
    const ctx = this.ctx;
    const target = bus === "sfx" ? this.sfxBus : this.bgmBus;
    if (!ctx || !target) return;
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
    const peak = Math.max(0.0002, vol * (bus === "sfx" ? this.sfxLevel() : this.volume * 2));
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(peak, at + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    osc.connect(filter);
    over.connect(filter);
    filter.connect(gain);
    gain.connect(target);
    osc.start(at);
    over.start(at);
    osc.stop(at + dur + 0.05);
    over.stop(at + dur + 0.05);
  }

  private flute(freq: number, at: number, dur: number, vol: number) {
    const ctx = this.ctx;
    if (!ctx || !this.bgmBus) return;
    const osc = ctx.createOscillator();
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    lfo.frequency.value = 5.2;
    lfoGain.gain.value = 2.6;
    lfo.connect(lfoGain);
    lfoGain.connect(osc.frequency);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.linearRampToValueAtTime(Math.max(0.0002, vol * this.volume * 2), at + dur * 0.3);
    gain.gain.linearRampToValueAtTime(0.0001, at + dur);
    osc.connect(gain);
    gain.connect(this.bgmBus);
    osc.start(at);
    lfo.start(at);
    osc.stop(at + dur + 0.05);
    lfo.stop(at + dur + 0.05);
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

  private drum(at: number, vol: number) {
    const ctx = this.ctx;
    if (!ctx || !this.bgmBus) return;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(130, at);
    osc.frequency.exponentialRampToValueAtTime(46, at + 0.18);
    gain.gain.setValueAtTime(Math.max(0.0002, vol * this.volume * 2), at);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.22);
    osc.connect(gain);
    gain.connect(this.bgmBus);
    osc.start(at);
    osc.stop(at + 0.26);
    this.noise(at, 0.06, 380, vol * 0.12);
  }

  /** 金属剑刃声 */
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
