/**
 * P0-1 三行人格锚 —— 判别测试（2026-11-23）
 *
 * 判据（用户在 2026-11-23 定调）：
 *   「聊天的时他本人」——不是记得多，是有稳定的在乎和不在乎。
 *   把记忆全删掉、只留三行（他要什么/他怕什么/对你什么态度），模型还能演得像他。
 *
 * 所以三行必须：
 *   ① 存在（不能只靠 personality 那一段散文）；
 *   ② 位置靠前（必须在「说话方式」之前——位置决定权重）；
 *   ③ fear 空着就空着，**不许编**（编了模型会演一个假秘密）；
 *   ④ 全空时整块不出现（不许留一个空标题挤占上下文）。
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { buildCoreAnchor, buildChatVoiceBlock, deriveCoreFallback } from "./role-voice";

const root = path.resolve(__dirname, "../../..");

describe("buildCoreAnchor：三行人格锚", () => {
  it("三行齐全时，三行都在", () => {
    const s = buildCoreAnchor({
      name: "陈伯",
      core: {
        want: "把清河宗这一脉撑住",
        fear: "被人当背叛者",
        toward: "你是外人，但他需要人手",
      },
    });
    expect(s).toContain("把清河宗这一脉撑住");
    expect(s).toContain("被人当背叛者");
    expect(s).toContain("你是外人，但他需要人手");
  });

  it("fear 空着就不出现，不编一个假的", () => {
    const s = buildCoreAnchor({
      name: "无名散修",
      core: { want: "攒够三百灵石", toward: "无感" },
    });
    expect(s).toContain("攒够三百灵石");
    // 关键：不许出现"不愿被提"这一行（空着比编强）
    expect(s).not.toContain("不愿被提起");
    expect(s).not.toMatch(/怕|忌讳|秘密/);
  });

  it("完全没有 core 时整块为空，不留空标题", () => {
    expect(buildCoreAnchor({ name: "路人" })).toBe("");
    expect(buildCoreAnchor(undefined)).toBe("");
    expect(buildCoreAnchor({ name: "路人", core: {} })).toBe("");
  });

  it("三行都是玩家原话，不做文学加工", () => {
    const s = buildCoreAnchor({
      name: "向庚",
      core: { want: "还差三百灵石进秘境", fear: "被人知道被逐出师门", toward: "欠一次" },
    });
    expect(s).toContain("还差三百灵石进秘境");
    expect(s).toContain("被人知道被逐出师门");
    expect(s).toContain("欠一次");
  });
});

describe("位置决定权重：三行必须在「说话方式」之前", () => {
  it("buildChatVoiceBlock 里 core 块出现在【说话方式】之前", () => {
    const block = buildChatVoiceBlock({
      persona: {
        name: "陈伯",
        speech: "短句，爱反问",
        core: { want: "撑住这一脉", fear: "被当背叛者", toward: "需要人手" },
      },
    });
    const corePos = block.indexOf("撑住这一脉");
    const voicePos = block.indexOf("【说话方式】");
    expect(corePos).toBeGreaterThanOrEqual(0);
    expect(voicePos).toBeGreaterThanOrEqual(0);
    // 位置靠前 = 权重更高
    expect(corePos).toBeLessThan(voicePos);
  });
});

describe("接线闸门：字段存得下、聊天用得上", () => {
  it("人物卡 interface 有 core 字段", () => {
    const src = fs.readFileSync(path.join(root, "src/components/game/saga/CharacterSheetPanel.tsx"), "utf8");
    expect(src).toMatch(/core\?:/);
    expect(src).toMatch(/want\?:/);
  });

  it("人物卡保存白名单含 core（否则玩家写了存不下）", () => {
    const src = fs.readFileSync(path.join(root, "src/app/api/game/saga/[sagaId]/characters/route.ts"), "utf8");
    expect(src).toMatch(/"core"/);
  });

  it("聊天 system 走 buildChatVoiceBlock（三行随它一起进，不另起一套）", () => {
    const src = fs.readFileSync(path.join(root, "src/app/api/game/world/chat/route.ts"), "utf8");
    expect(src).toMatch(/buildChatVoiceBlock/);
    // 不许再出现本地 persona 拼装（会漂移）
    expect(src).not.toMatch(/function personaBlock\s*\(/);
  });
});

describe("deriveCoreFallback：没手写时的零成本兜底", () => {
  it("有图谋就用图谋当 want（他自己的事最准）", () => {
    const c = deriveCoreFallback({ name: "陈伯", role: "执事", relation: 12, agenda: "找回三个旧部" });
    expect(c.want).toBe("找回三个旧部");
  });

  it("没有图谋就按身份给一句最保守的", () => {
    expect(deriveCoreFallback({ name: "A", role: "清河宗掌门", relation: 0 }).want).toBe("把手底下这一摊撑住");
    expect(deriveCoreFallback({ name: "B", role: "外门弟子", relation: 0 }).want).toBe("往上走一步");
  });

  it("好感转成人话（这是已有事实的转写，不是编）", () => {
    expect(deriveCoreFallback({ name: "A", role: "", relation: 45 }).toward).toContain("交情极深");
    expect(deriveCoreFallback({ name: "A", role: "", relation: -50 }).toward).toContain("仇深似海");
    expect(deriveCoreFallback({ name: "A", role: "", relation: 0 }).toward).toBe("素不相识");
  });

  it("fear 永远不出现（编了模型会演一个假秘密）", () => {
    for (const r of [-50, 0, 50]) {
      const c = deriveCoreFallback({ name: "A", role: "掌柜", relation: r });
      expect(c.fear).toBeUndefined();
    }
  });

  it("身份也推不出 want 时就空着，不硬凑", () => {
    const c = deriveCoreFallback({ name: "无名者", role: "", relation: 0 });
    expect(c.want).toBeUndefined();
  });
});
