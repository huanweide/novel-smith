import { describe, it, expect } from "vitest";
import { detectImportKind, mergeAssets, buildImportChecklist } from "./golden-flow";

describe("导入黄金逻辑（2026-12-02 沉淀）", () => {
  it("书稿：章节标记 ≥2 判为 manuscript", () => {
    expect(detectImportKind("第一章 雨落\n正文……\n第二章 风起\n正文……")).toBe("manuscript");
  });

  it("角色清单：编号人名 ≥2 判为 roster", () => {
    expect(detectImportKind("1.沈砚：调查记者\n2.林岫：刑侦警官\n3.老陈：报社主编")).toBe("roster");
  });

  it("设定文本：有设定提示且无章节标记判为 settings", () => {
    expect(detectImportKind("世界观：临江市分六区。\n角色卡：沈砚，记者。\n势力：青栖会。")).toBe("settings");
  });

  it("合并：已有内容不覆盖，只新增缺失项（中途加角色/补设定）", () => {
    const existing = [{ name: "沈砚", desc: "作者手改的性格" }];
    const incoming = [
      { name: "沈砚", desc: "检测出来的草稿" },
      { name: "林岫", desc: "检测出来的警官" },
      { name: "老陈", desc: "检测出来的主编" },
      { name: "老陈，", desc: "同批里带标点的同一人" },
    ];
    const r = mergeAssets(existing, incoming);
    expect(r.added.map((x) => x.name)).toEqual(["林岫", "老陈"]);
    expect(r.skipped).toEqual(["沈砚", "老陈，"]);
    expect(existing[0]!.desc).toBe("作者手改的性格");
  });

  it("摘要能区分新角色与命中已有（用于 UI 展示补充态）", () => {
    const text = "1.沈砚：记者\n2.林岫：警官\n3.老陈：主编";
    const c = buildImportChecklist(text, ["沈砚", "陆沉"]);
    expect(c.kind).toBe("roster");
    expect(c.rosterCount).toBe(3);
    expect(c.namedExisting).toBe(1);
  });
});
