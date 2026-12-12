/**
 * 统一提示词组装的判别测试（2026-11-21）
 * 判据：默认在、人设在、玩家自定义追加且不删前两者；不同人不同腔调。
 */
import { describe, it, expect } from "vitest";
import {
  DEFAULT_CHAT_VOICE_RULES, DEFAULT_SPEECH_RULES, buildPersonaBlock,
  buildChatVoiceBlock, buildSpeechSystem, buildNarrationVoiceBlock, buildCustomVoiceBlock,
  type VoicePersona,
} from "./role-voice";

const LIN: VoicePersona = {
  name: "林舟", role: "剑修", personality: "闷，不爱解释",
  speech: "短句，从不叫全名，急了才反问", background: "师门被灭",
};
const SU: VoicePersona = {
  name: "苏绾", role: "医者", personality: "温吞，爱绕弯",
  speech: "软声，句尾带「呢」，先问后答",
};

describe("默认规则：玩家什么都不填也有", () => {
  it("默认聊天规则非空，含「不替别人说话」", () => {
    expect(DEFAULT_CHAT_VOICE_RULES).toContain("不许替别人说话");
    expect(DEFAULT_SPEECH_RULES).toContain("别让所有人一个腔调");
  });

  it("空自定义 → 不带自定义块", () => {
    expect(buildCustomVoiceBlock("")).toBe("");
    expect(buildCustomVoiceBlock("   ")).toBe("");
  });
});

describe("人设：谁说话用谁的卡，speech 必须进提示词", () => {
  it("人设块带说话方式，且标成必须照做", () => {
    const b = buildPersonaBlock(LIN);
    expect(b).toContain("林舟");
    expect(b).toContain("短句，从不叫全名");
    expect(b).toContain("必须照做");
  });

  it("没填档案也不编内容", () => {
    expect(buildPersonaBlock(undefined)).toContain("不要新增设定");
  });

  it("两个人的说话方式不同 → 提示词里两套各在", () => {
    const sys = buildSpeechSystem([LIN, SU]);
    expect(sys).toContain("短句，从不叫全名");
    expect(sys).toContain("软声，句尾带「呢」");
    expect(sys.indexOf("林舟")).toBeLessThan(sys.indexOf("苏绾"));
  });
});

describe("玩家自定义：追加、最高优先级、不删默认与人设", () => {
  it("自定义进聊天块，默认规则和人设都还在", () => {
    const b = buildChatVoiceBlock({ persona: LIN, customVoicePrompt: "古风一点，少用现代词" });
    expect(b).toContain("古风一点，少用现代词");
    expect(b).toContain("不许替别人说话"); // 默认没被删
    expect(b).toContain("短句，从不叫全名"); // 人设没被删
    expect(b.indexOf("林舟")).toBeLessThan(b.indexOf("古风一点")); // 自定义在后
    expect(b).toContain("最高优先级");
  });

  it("只有自定义、没有档案，也能用", () => {
    const b = buildChatVoiceBlock({ customVoicePrompt: "每句都带个「嗯」" });
    expect(b).toContain("每句都带个「嗯」");
    expect(b).toContain("档案未填");
  });

  it("正文语气块只在有自定义时出现，且标了人设优先", () => {
    expect(buildNarrationVoiceBlock("")).toBe("");
    const n = buildNarrationVoiceBlock("多用短句，少形容词");
    expect(n).toContain("多用短句，少形容词");
    expect(n).toContain("角色人设与硬规则仍然优先");
  });

  it("超长自定义被截到 1200 字（防提示词预算爆炸）", () => {
    const long = "长".repeat(2000);
    const b = buildChatVoiceBlock({ customVoicePrompt: long });
    expect(b.length).toBeLessThan(1500);
  });
});

describe("接线闸门：所有模型调用点都走统一提示词", () => {
  const fs = require("fs") as typeof import("fs");
  const path = require("path") as typeof import("path");
  const root = path.resolve(__dirname, "../../..");

  it("chat 用 buildChatVoiceBlock，不再有本地 personaBlock", () => {
    const src = fs.readFileSync(path.join(root, "src/app/api/game/world/chat/route.ts"), "utf8");
    expect(src).toMatch(/buildChatVoiceBlock/);
    expect(src).not.toMatch(/function personaBlock/); // 本地那份已删，杜绝漂移
    expect(src).toMatch(/customVoice/);
  });

  it("NPC 台词批量生成带各人 speech + 玩家自定义", () => {
    const src = fs.readFileSync(path.join(root, "src/app/api/game/world/social/route.ts"), "utf8");
    expect(src).toMatch(/speech:\s*typeof sheet\?\.speech/);
    expect(src).toMatch(/C\.ext\.voicePrompt/);
  });

  it("正文推进注入玩家语气块", () => {
    const src = fs.readFileSync(path.join(root, "src/core/game/game-engine.ts"), "utf8");
    expect(src).toMatch(/buildNarrationVoiceBlock/);
  });

  it("人设卡白名单含 speech（否则玩家写了存不下）", () => {
    const src = fs.readFileSync(path.join(root, "src/app/api/game/saga/[sagaId]/characters/route.ts"), "utf8");
    expect(src).toMatch(/"speech"/);
  });
});
