/**
 * 判别测试：扩展态并发写入不许丢字段
 *
 * 背景（2026-11-21 系统解剖发现）：
 *   7 处写 extensions 全是「请求进来读一次 ext → 等模型几十秒 → 用 {...ext, 改一个字段} 整份写回」。
 *   聊天在 t0 读的快照不含正文在 t3 写的 worldEvents，t4 整份写回会把世界大事静默吞掉。
 *   2988 项测试全绿，因为没有任何测试模拟两个写入方交错。
 *
 * 本文件锁死新契约：
 *   - mergeExtensions(latest, patch)：以「写前重读的最新快照」为底，只覆盖 patch 的键；
 *   - 写 threads 的那一方，不能碰 sim / worldEvents / attempts / chatRead；
 *   - 交错时序 A读→B读→B写→A写，最终必须同时含 A 和 B 的字段。
 *
 * 修复前：`mergeExtensions` 不存在 → import 失败 → 全红。
 * 修复后：全绿。
 */
import { describe, it, expect } from "vitest";
import {
  parseExtensions, serializeExtensions, mergeExtensions,
  type GameExtensions,
} from "./session-extensions";

function base(): GameExtensions {
  return {
    causality: [], declaredFacts: [], goals: [],
    sim: { tick: 3, factions: [], consequences: [], relations: [] },
    worldEvents: [],
    attempts: { "1": { label: "第一轮" } },
    threads: [],
    chatRead: { "t-old": 1 },
  };
}

describe("mergeExtensions：写前重读 + 只覆盖本次字段", () => {
  it("只改 threads 的一方的写入，保住别人写的 sim / worldEvents / attempts / chatRead", () => {
    // B（正文推进）在 t3 写下的新事实
    const afterB = serializeExtensions({
      ...base(),
      worldEvents: [{ id: "e1", text: "清河宗被屠了满门", place: "清河山", round: 3, importance: "major" } as any],
      sim: { tick: 4, factions: [], consequences: [], relations: [] },
    });

    // A（聊天）在 t4 写回：只带自己改的 threads，不该把 B 的东西带走
    const patch = serializeExtensions({ ...base(), threads: [{ id: "t1", kind: "dm", with: "苏绾" } as any] });
    const final = mergeExtensions(afterB, { threads: patch.threads });

    const parsed = parseExtensions(final);
    expect(parsed.threads?.length).toBe(1);
    expect(parsed.worldEvents?.map((e) => e.text)).toContain("清河宗被屠了满门");
    expect(parsed.sim?.tick).toBe(4);
    expect(parsed.attempts?.["1"]).toBeDefined();
    expect(parsed.chatRead?.["t-old"]).toBe(1);
  });

  it("交错时序：A读→B读→B写→A写，A 的 threads 与 B 的 worldEvents 都要在", () => {
    const t0 = serializeExtensions(base());          // A 请求进来读到
    const bRead = parseExtensions(t0);                // B 也读（同一时刻）
    const bWrite = serializeExtensions({
      ...bRead,
      worldEvents: [{ id: "e2", text: "黑风寨夺了山门", place: "清河山", round: 4, importance: "major" } as any],
    });
    const aPatch = { threads: [{ id: "t2", kind: "dm", with: "苏绾" } as any] as any };
    const final = mergeExtensions(bWrite, aPatch);   // A 用「写前重读的 bWrite」做底
    const parsed = parseExtensions(final);

    expect(parsed.worldEvents?.some((e) => e.text === "黑风寨夺了山门")).toBe(true);
    expect(parsed.threads?.length).toBe(1);
  });

  it("反例锁死：把旧快照整份写回确实会丢字段（证明 bug 真实存在，不是虚构）", () => {
    const aStale = serializeExtensions(base());       // A 在 t0 读的旧快照
    const bWrite = serializeExtensions({
      ...base(),
      worldEvents: [{ id: "e3", text: "宗门被屠", place: "清河山", round: 5, importance: "major" } as any],
    });
    // 旧写法：{...aStale, threads}，B 的世界事件被吞
    const lost = serializeExtensions({ ...parseExtensions(aStale), threads: [{ id: "t3", kind: "dm", with: "苏绾" } as any] as any });
    expect(parseExtensions(lost).worldEvents?.length ?? 0).toBe(0);
    expect(parseExtensions(bWrite).worldEvents?.length).toBe(1);
  });

  it("mergeExtensions 只认已知字段：patch 夹带未知键不会被写进库", () => {
    const latest = serializeExtensions(base());
    const final = mergeExtensions(latest, { sneaky: "bad" } as any);
    expect(parseExtensions(final) as any).not.toHaveProperty("sneaky");
  });
});

describe("并发写入的静态闸门：七个写入点必须走 mergeExtensions", () => {
  // 用 fs 读源码，防止有人绕过 mergeExtensions 又写回 {...ext, 改字段}
  const fs = require("fs") as typeof import("fs");
  const path = require("path") as typeof import("path");
  const root = path.resolve(__dirname, "../../..");

  const writers = [
    "src/app/api/game/extensions/route.ts",
    "src/app/api/game/state/route.ts",
    "src/app/api/game/world/chat/route.ts",
    "src/app/api/game/world/social/route.ts",
    "src/app/api/game/world/thread/route.ts",
    "src/app/api/game/world/tick/route.ts",
    "src/core/game/game-engine.ts",
  ];

  for (const rel of writers) {
    it(`${rel} 写扩展态前必须重读最新快照并用 mergeExtensions`, () => {
      const src = fs.readFileSync(path.join(root, rel), "utf8");
      expect(src, `${rel} 不能再用 {...ext, 改字段} 整份写回`).toMatch(/mergeExtensions/);
      // 至少有一处「写前重读」：findUnique 或 dedicated helper
      expect(src, `${rel} 写前必须重读数据库里的当前 extensions`).toMatch(/findUnique|findFirst|readFreshExtensions/);
    });
  }
});
