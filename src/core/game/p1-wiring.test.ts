/**
 * P1 接线判别测试（2026-11-23）
 *
 * 为什么用源码断言：P0 踩过一次「消费端写了、生产端从不提供」的静默失效
 * （action 路由读前端 scene，但前端从不传）。抽取这条链有四段，任何一段没接上
 * 功能都"看起来有"。测试把四段钉住：
 *   ① 提示词里有尾巴指令 → 模型才会写
 *   ② 流式必须过剥离器 → 否则玩家看见 JSON
 *   ③ 落地必须走 applyChatDelta → 否则绕过白名单（"我说你是神"就进来了）
 *   ④ 约定必须核验 → 否则"应下的事"永远停在面板上
 * 另外：新三键（promises/moods/heard）必须能穿过 extensions 的读写与合并。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { mergeExtensions, parseExtensions, serializeExtensions } from "./session-extensions";
import { makePromise } from "./world-promise";
import { setMood } from "./chat-delta";
import { noteMention } from "./world-heard";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("聊天抽取的四个接线点", () => {
  const chat = read("src/app/api/game/world/chat/route.ts");

  it("① 系统提示词带尾巴指令", () => {
    expect(chat).toContain("buildDeltaInstruction");
  });

  it("② 流式过剥离器（不许把 chunk 直接吐给前端）", () => {
    expect(chat).toContain("createDeltaStripper");
    expect(chat).toContain("stripper.push(");
    // 老写法就是泄漏口：拿到 chunk 就 send
    expect(chat).not.toMatch(/send\(\{\s*type:\s*"token",\s*content:\s*chunk\.content/);
  });

  it("③ 落地走 applyChatDelta（白名单唯一入口）", () => {
    expect(chat).toContain("applyChatDelta(");
    expect(chat).toContain("parseChatDelta(");
    // 聊天里不许自己改身份/修为：只认 relations 与 extensions
    expect(chat).not.toMatch(/power\s*[:=]/);
  });

  it("④ 约定每轮核验，并写回好感账", () => {
    expect(chat).toContain("checkPromises(");
    expect(chat).toContain("bumpSagaRelations");
  });

  it("⑤ 尾巴缺失时降级补抽取，且有次数闸门（不许每句都多调一次）", () => {
    expect(chat).toContain("buildDeltaExtractPrompt");
    expect(chat).toContain("MAX_EXTRA_CALLS");
    expect(chat).toMatch(/extraCalls\s*\+=/);
    // 补抽只问判断：不该出现"写正文/续写"之类
    expect(chat).not.toContain("续写");
  });

  it("线程接口把心情/约定/听闻带给前端（否则玩家看不见）", () => {
    const thread = read("src/app/api/game/world/thread/route.ts");
    expect(thread).toContain("activeMood(");
    expect(thread).toContain("promisesWith(");
    expect(thread).toContain("heardBy(");
  });

  it("⑥ 听闻到门槛自动进人物名录（没有英雄名册，都是角色卡）", () => {
    expect(chat).toContain("ensureHeardCards(");
    expect(chat).toContain("cardsFromHeard(");
    const heard = read("src/core/game/world-heard.ts");
    // 只补空卡（已有名字跳过）、泛称不建——判据都在纯函数里
    expect(heard).toContain("existingNames");
    expect(heard).toContain("isGenericName(");
    expect(heard).toContain("readyForCard(");
  });

  it("⑦ 聊天页不再有第二个「听闻/建卡」入口（前端只留真正要看的）", () => {
    const ui = read("src/components/game/saga/ChatCenter.tsx");
    expect(ui).not.toContain("promote");
    expect(ui).not.toMatch(/提过 \{/);
    // 2026-12-08：ChatCenter 重构成纯微信式对话流（气泡 + 结识门禁 + 后台续流），
    // 旧的「zc-know 约定/心情侧条」已随界面重构移除；约定与心情改由人物卡/关系谱册呈现。
    // 这里改钉新的必备能力：结识推演入口（未结识不能发）与消息气泡流。
    expect(ui).toContain("设法结识");
    expect(ui).toContain("zc-bub");
  });
});

describe("新三键穿得进存档", () => {
  const promises = [makePromise({ by: "陈伯", to: "林舟", what: "找旧部", madeRound: 3, dueRound: 9, seed: 1 })!];
  const moods = setMood([], { name: "陈伯", mood: "提防但有一丝指望", round: 3 });
  const heard = noteMention([], { name: "向庚", role: "散修", from: "陈伯", round: 4 }).list;

  it("序列化 → 解析回来不丢", () => {
    const ser = serializeExtensions(parseExtensions({
      causality: [], declaredFacts: [], goals: [],
      promises, moods, heard,
    }));
    expect(ser.promises?.length).toBe(1);
    expect(ser.moods?.[0].mood).toBe("提防但有一丝指望");
    expect(ser.heard?.[0].name).toBe("向庚");
  });

  it("并发写入（merge）不会把别人的心情吞掉", () => {
    const latest = JSON.stringify({
      causality: [], declaredFacts: [], goals: [],
      promises, moods, heard,
    });
    // 另一个请求只改了 threads：这三键必须原样保住
    const merged = mergeExtensions(latest, { threads: [] });
    expect(merged.promises?.length).toBe(1);
    expect(merged.moods?.[0].name).toBe("陈伯");
    expect(merged.heard?.[0].name).toBe("向庚");
  });

  it("老存档（没有这三键）解析后完全不带（不改变旧契约）", () => {
    const ext = parseExtensions({ causality: [], declaredFacts: [], goals: [] });
    expect(ext.promises).toBeUndefined();
    expect(ext.moods).toBeUndefined();
    expect(ext.heard).toBeUndefined();
  });
});
