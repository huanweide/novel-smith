/**
 * 生成内置古风 BGM（2026-12-05）
 *
 * 用户反馈：测试音（<audio> 播放 WAV）有声音，但 Web Audio 合成的 BGM 没有。
 * 所以 BGM 也改成和测试音同一条媒体通道——这里离线合成三首 40 秒的 WAV，
 * 运行时只用 <audio> 播放、轮播、固定、duck，不再依赖 AudioContext 输出。
 *
 * 用法：node scripts/gen-bgm.mjs
 * 产物：public/audio/bgm/song-pine.wav / song-moon.wav / song-blade.wav
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const SR = 22050;
const SECONDS = 40;
const N = SR * SECONDS;

const SONGS = [
  {
    id: "song-pine", title: "松风",
    scale: [293.66, 329.63, 369.99, 440.0, 493.88, 587.33],
    bpm: 70, bass: 73.42, bassAlt: 110.0,
    pluckSlots: [0, 2, 4, 6, 8, 10, 12, 14], flute: true, drumEvery: 0,
  },
  {
    id: "song-moon", title: "月下",
    scale: [220.0, 261.63, 293.66, 329.63, 392.0],
    bpm: 56, bass: 55.0, bassAlt: 82.41,
    pluckSlots: [0, 4, 6, 10, 12], flute: true, drumEvery: 0,
  },
  {
    id: "song-blade", title: "剑鸣",
    scale: [293.66, 349.23, 392.0, 440.0, 523.25, 587.33],
    bpm: 96, bass: 73.42, bassAlt: 110.0,
    pluckSlots: [0, 2, 3, 5, 6, 8, 9, 11, 12, 14], flute: false, drumEvery: 4,
  },
];

function synth(song) {
  const out = new Float32Array(N);
  const add = (i, v) => {
    if (i >= 0 && i < N) out[i] += v;
  };

  const pluck = (freq, t0, dur, vol) => {
    const start = Math.floor(t0 * SR);
    const len = Math.floor(dur * SR);
    for (let i = 0; i < len; i++) {
      const t = i / SR;
      const env = Math.exp(-t * 4.2) * (1 - Math.exp(-t * 320));
      const v = (Math.sin(2 * Math.PI * freq * t) * 0.62
        + Math.sin(2 * Math.PI * freq * 2.01 * t) * 0.22
        + Math.sin(2 * Math.PI * freq * 3.02 * t) * 0.08) * env * vol;
      add(start + i, v);
    }
  };

  const flute = (freq, t0, dur, vol) => {
    const start = Math.floor(t0 * SR);
    const len = Math.floor(dur * SR);
    for (let i = 0; i < len; i++) {
      const t = i / SR;
      const env = Math.min(1, t / (dur * 0.3)) * Math.min(1, (dur - t) / (dur * 0.35));
      const vib = Math.sin(2 * Math.PI * 5.2 * t) * 2.6;
      const v = Math.sin(2 * Math.PI * (freq + vib) * t) * env * vol;
      add(start + i, Math.max(0, v));
    }
  };

  const drum = (t0, vol) => {
    const start = Math.floor(t0 * SR);
    const len = Math.floor(0.22 * SR);
    for (let i = 0; i < len; i++) {
      const t = i / SR;
      const f = 130 * Math.exp(-t * 12) + 46;
      const env = Math.exp(-t * 16);
      add(start + i, Math.sin(2 * Math.PI * f * t) * env * vol);
    }
  };

  const beat = 60 / song.bpm;
  const stepDur = beat / 2;
  const steps = Math.floor(SECONDS / stepDur);
  for (let step = 0; step < steps; step++) {
    const t = step * stepDur;
    const s = step % 16;
    if (song.pluckSlots.includes(s)) {
      const idx = (step * 3 + (s === 0 ? 0 : 1)) % song.scale.length;
      pluck(song.scale[idx], t, song.bpm > 80 ? 0.32 : 0.72, 0.16);
    }
    if (s === 0) {
      pluck(song.bass, t, 2.4, 0.2);
      if (song.flute) flute(song.scale[3] / 2, t, beat * 3.4, 0.055);
    }
    if (s === 8) pluck(song.bassAlt, t, 2.0, 0.16);
    if (song.drumEvery > 0 && s % song.drumEvery === 0) drum(t, 0.28);
  }

  // 软限幅 + 淡入淡出，避免循环接缝和爆音
  for (let i = 0; i < N; i++) out[i] = Math.tanh(out[i] * 1.2) * 0.85;
  const fade = Math.floor(0.8 * SR);
  for (let i = 0; i < fade; i++) {
    out[i] *= i / fade;
    out[N - 1 - i] *= i / fade;
  }
  return out;
}

function toWav(samples) {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + samples.length * 2, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return buf;
}

const dir = path.join(process.cwd(), "public", "audio", "bgm");
mkdirSync(dir, { recursive: true });
for (const song of SONGS) {
  const wav = toWav(synth(song));
  const file = path.join(dir, `${song.id}.wav`);
  writeFileSync(file, wav);
  console.log(`${song.title} → ${file} (${(wav.length / 1024 / 1024).toFixed(1)} MB)`);
}
