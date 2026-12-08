"use client";

/**
 * 全站左下角极简音乐圆点（2026-12-08）
 *
 * 常态仅占左下角一枚 28×28px 半透明小圆点，几乎零占用；
 * 切页不断歌，点击圆点向上展开完整「声音控制」面板（BGM/音效独立静音、音量、循环与曲目）。
 */

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import {
  gameAudio,
  MUSIC_CATEGORIES,
  MUSIC_SONGS,
  type BgmLoopMode,
} from "@/components/game/saga/game-audio";
import { toastError, toastSuccess } from "@/components/ui/toast";

export function GlobalAudioBar() {
  const pathname = usePathname();
  const inSaga = !!pathname?.startsWith("/gamesaga/");
  const [mounted, setMounted] = useState(false);
  const [popOpen, setPopOpen] = useState(false);
  const [bgmOn, setBgmOn] = useState(true);
  const [sfxOn, setSfxOn] = useState(true);
  const [bgmVol, setBgmVol] = useState(0.32);
  const [sfxVol, setSfxVol] = useState(0.38);
  const [bgmTrack, setBgmTrack] = useState("wuxia-moon");
  const [bgmLoop, setBgmLoop] = useState<BgmLoopMode>("category");
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setMounted(true);
    const sync = () => {
      setBgmOn(!gameAudio.getBgmMuted());
      setSfxOn(!gameAudio.getSfxMuted());
      setBgmVol(gameAudio.getBgmVolume());
      setSfxVol(gameAudio.getSfxVolume());
      setBgmTrack(gameAudio.getTrackChoice());
      setBgmLoop(gameAudio.getLoopMode());
    };
    sync();
    const unsub = gameAudio.subscribe(sync);
    gameAudio.arm();
    gameAudio.start("game");
    return () => {
      unsub();
    };
  }, []);

  useEffect(() => {
    if (!popOpen) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setPopOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPopOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [popOpen]);

  if (!mounted) return null;

  const song = MUSIC_SONGS.find((s) => s.id === bgmTrack) || MUSIC_SONGS[0];

  return (
    <div className={`nv-gbar-dock${inSaga ? " in-saga" : ""}`} ref={wrapRef} role="region" aria-label="全局音乐控制">
      {popOpen && (
        <div className="nv-gbar-pop" role="dialog" aria-label="声音控制">
          <div className="zm-audio-row">
            <div className="zm-audio-row-h">
              <span>背景音乐 (BGM)</span>
              <button
                type="button"
                className={`zm-audio-mute${bgmOn ? " on" : ""}`}
                onClick={() => gameAudio.setBgmMuted(bgmOn)}
              >
                {bgmOn ? "开启" : "已静音"}
              </button>
            </div>
            <div className="nv-gbar-slider-row">
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(bgmVol * 100)}
                onChange={(e) => gameAudio.setBgmVolume(Number(e.target.value) / 100)}
                aria-label="背景音乐音量"
              />
              <span>{Math.round(bgmVol * 100)}%</span>
            </div>
          </div>

          <div className="zm-audio-row">
            <div className="zm-audio-row-h">
              <span>交互音效 (SFX)</span>
              <button
                type="button"
                className={`zm-audio-mute${sfxOn ? " on" : ""}`}
                onClick={() => gameAudio.setSfxMuted(sfxOn)}
              >
                {sfxOn ? "开启" : "已静音"}
              </button>
            </div>
            <div className="nv-gbar-slider-row">
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(sfxVol * 100)}
                onChange={(e) => gameAudio.setSfxVolume(Number(e.target.value) / 100)}
                aria-label="交互音效音量"
              />
              <span>{Math.round(sfxVol * 100)}%</span>
            </div>
          </div>

          <div className="zm-audio-loop">
            <span>循环方式</span>
            <div className="zm-audio-loop-btns">
              <button
                type="button"
                className={bgmLoop === "category" ? "on" : ""}
                onClick={() => gameAudio.setLoopMode("category")}
              >
                同类循环
              </button>
              <button
                type="button"
                className={bgmLoop === "single" ? "on" : ""}
                onClick={() => gameAudio.setLoopMode("single")}
              >
                单曲循环
              </button>
            </div>
          </div>

          <div className="zm-audio-songs">
            {MUSIC_CATEGORIES.map((cat) => (
              <div key={cat.id} className="zm-audio-cat">
                <span className="zm-audio-cat-label">{cat.label}</span>
                <div className="zm-audio-chips">
                  {MUSIC_SONGS.filter((s) => s.category === cat.id).map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      className={`zm-audio-chip${bgmTrack === s.id ? " on" : ""}`}
                      title={s.desc}
                      onClick={() => {
                        if (!bgmOn) gameAudio.setBgmMuted(false);
                        gameAudio.setTrackChoice(s.id);
                      }}
                    >
                      {s.title}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>

          <div className="zm-audio-foot">
            <button
              type="button"
              className="zm-audio-test"
              onClick={async () => {
                const r = await gameAudio.testSound();
                if (r.ok) toastSuccess("已播放测试音");
                else toastError(r.reason || "音频未解锁");
              }}
            >
              试听音效
            </button>
            <span>{bgmOn ? `${song.title} · ${song.categoryLabel}` : "音乐已静音"}</span>
          </div>
        </div>
      )}

      <button
        type="button"
        className={`nv-gbar-orb${bgmOn ? " live" : ""}${popOpen ? " on" : ""}`}
        onClick={() => setPopOpen((v) => !v)}
        aria-expanded={popOpen}
        aria-label="声音控制"
        title={bgmOn ? `${song.title}（${song.categoryLabel}）· 点击展开声音控制` : "音乐已静音 · 点击展开声音控制"}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M9 18V5l12-2v13" />
          <circle cx="6" cy="18" r="3" />
          <circle cx="18" cy="16" r="3" />
          {!bgmOn && <line x1="3" y1="3" x2="21" y2="21" />}
        </svg>
      </button>
    </div>
  );
}
