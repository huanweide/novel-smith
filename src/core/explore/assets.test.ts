import { describe, expect, it } from "vitest";
import {
  adoptedFromCard,
  buildAssetOverview,
  findExistingAsset,
  mergeAssetRevision,
  normalizeAssetTitle,
  renderAssetGaps,
  renderAssetOverview,
  resolveAssetKind,
} from "./assets";
import { buildExploreSystemPrompt } from "./prompt";
import type { AdoptedItem, AdoptCard } from "./types";

let seq = 0;
function asset(partial: Partial<AdoptedItem> & Pick<AdoptedItem, "title" | "content">): AdoptedItem {
  seq += 1;
  return {
    id: `a${seq}`,
    step: "free_talk",
    timestamp: seq,
    ...partial,
  };
}

const character = (title: string, content: string) => asset({ title, content, kind: "character", step: "protagonist" });
const world = (title: string, content: string, step: AdoptedItem["step"] = "worldview") => asset({ title, content, kind: "world", step });

describe("已选资产类型与缺口", () => {
  it("step 不决定类型：剧情步骤里的角色仍是角色", () => {
    const item = character("神秘老者", "他是隐世强者，曾是王朝末代国师，如今守着旧皇陵。");
    expect(resolveAssetKind(item)).toBe("character");
    const overview = buildAssetOverview([item]);
    expect(overview.counts.character).toBe(1);
    expect(overview.counts.world).toBe(0);
  });

  it("已有主角、正派、反派和兄弟团后，仍能识别顶层战力、组织、战略与晋升缺口", () => {
    const list = [
      character("主角·林舟", "主角，调查家族旧案，身边有兄弟团和主角团同行。"),
      character("正派·沈砚", "正派调查记者，主角盟友。"),
      character("反派·林振山", "反派，地下赌场老板，与主角为敌并追杀主角。"),
      character("兄弟团·老陈", "伙伴，负责后勤与情报。"),
    ];
    const overview = buildAssetOverview(list);
    const labels = overview.gaps.map((g) => g.label);
    expect(labels).toContain("顶层战力与隐世强者");
    expect(labels).toContain("势力、门派或组织");
    expect(labels).toContain("资源、战略体系与晋升渠道");
    const gapText = renderAssetGaps(overview);
    expect(gapText).toContain("不是必须完成的清单");
    expect(gapText).toContain("作者明确说不需要就接受");
  });

  it("已选资产清单把类型和来源都告诉模型，而不是只列步骤", () => {
    const list = [character("沈砚", "调查记者"), world("采补规则", "采补有上限，后期会反噬", "plot_thread")];
    const text = renderAssetOverview(buildAssetOverview(list));
    expect(text).toContain("[角色｜来源:protagonist] 沈砚");
    expect(text).toContain("[世界/势力/规则｜来源:plot_thread] 采补规则");
    expect(text).toContain("不决定下一步必须聊什么");
  });

  it("提示词包含已选卡、类型和缺口，并明确不审判、不硬推流程", () => {
    const list = [character("沈砚", "调查记者"), character("林振山", "反派")];
    const prompt = buildExploreSystemPrompt(undefined, list, "worldview");
    expect(prompt).toContain("作者已经选择的卡片");
    expect(prompt).toContain("角色 2");
    expect(prompt).toContain("可能还缺的故事资产");
    expect(prompt).toContain("作者可以跳过任何维度");
    expect(prompt).toContain("不质疑、不说教、不审判");
    expect(prompt).toContain("建议阶段只说明");
    expect(prompt).toContain("此时不要输出 ADOPT 卡");
    expect(prompt).toContain("作者只是在聊、在问、在比较时不要硬出卡");
  });
});

describe("同名同类型迭代覆盖", () => {
  const card: AdoptCard = {
    id: "c1",
    title: "角色·沈砚",
    content: "新版：沈砚成为调查线核心，掌握报社资源。",
    step: "factions",
    kind: "character",
  };

  it("归一化标题去掉来源前缀和空白", () => {
    expect(normalizeAssetTitle("角色·沈砚")).toBe(normalizeAssetTitle("沈砚"));
    expect(normalizeAssetTitle("「沈砚」")).toBe("沈砚");
  });

  it("同名同类型找到旧卡；同名但类型不同不覆盖", () => {
    const old = character("沈砚", "旧版：普通记者");
    const list = [old];
    expect(findExistingAsset(list, card)?.id).toBe(old.id);
    expect(findExistingAsset(list, { ...card, kind: "world" })).toBeUndefined();
    expect(findExistingAsset(list, { ...card, title: "林振山" })).toBeUndefined();
  });

  it("合并保留旧 id、首次来源和分类，更新正文", () => {
    const old = { ...character("沈砚", "旧版"), category: "faction", keys: ["沈记者"] };
    const revision = adoptedFromCard(card);
    const merged = mergeAssetRevision(old, revision);
    expect(merged.id).toBe(old.id);
    expect(merged.step).toBe("protagonist");
    expect(merged.category).toBe("faction");
    expect(merged.keys).toEqual(["沈记者"]);
    expect(merged.content).toContain("新版");
    expect(merged.kind).toBe("character");
  });
});
