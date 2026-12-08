import { describe, expect, it } from "vitest";
import { gameAudio, MUSIC_CATEGORIES, MUSIC_SONGS, resolveTrackId } from "./game-audio";

describe("game-audio", () => {
  it("exposes wuxia, pop, and battle CC0 songs", () => {
    expect(MUSIC_CATEGORIES.map((c) => c.id)).toEqual(["wuxia", "pop", "battle"]);
    expect(MUSIC_SONGS.filter((s) => s.category === "wuxia").length).toBe(3);
    expect(MUSIC_SONGS.filter((s) => s.category === "pop").length).toBe(2);
    expect(MUSIC_SONGS.filter((s) => s.category === "battle").length).toBe(1);
    for (const s of MUSIC_SONGS) {
      expect(s.file.startsWith("/audio/bgm/")).toBe(true);
    }
  });

  it("migrates legacy track ids cleanly", () => {
    expect(resolveTrackId("cycle")).toBe("wuxia-moon");
    expect(resolveTrackId("song-pine")).toBe("wuxia-moon");
    expect(resolveTrackId("song-moon")).toBe("wuxia-rain");
    expect(resolveTrackId("song-blade")).toBe("battle-strike");
    expect(resolveTrackId("pop-golden")).toBe("pop-golden");
    expect(resolveTrackId("unknown-xyz")).toBe("wuxia-moon");
  });

  it("keeps BGM and SFX mute/volume controls independent", () => {
    gameAudio.setBgmMuted(false);
    gameAudio.setSfxMuted(false);
    gameAudio.setBgmVolume(0.4);
    gameAudio.setSfxVolume(0.6);

    gameAudio.setBgmMuted(true);
    expect(gameAudio.getBgmMuted()).toBe(true);
    expect(gameAudio.getSfxMuted()).toBe(false);
    expect(gameAudio.getMuted()).toBe(false);

    gameAudio.setSfxMuted(true);
    expect(gameAudio.getMuted()).toBe(true);

    gameAudio.setBgmVolume(0.22);
    expect(gameAudio.getBgmVolume()).toBeCloseTo(0.22);
    expect(gameAudio.getSfxVolume()).toBeCloseTo(0.6);

    gameAudio.setLoopMode("single");
    expect(gameAudio.getLoopMode()).toBe("single");
    gameAudio.setLoopMode("category");
    expect(gameAudio.getLoopMode()).toBe("category");
  });
});
