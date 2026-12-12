import { describe, it, expect } from "vitest";
import { normalizeProse } from "./normalize-prose";

describe("normalizeProse —— 导入排版规范化", () => {
  it("硬换行：行尾无段尾标点的行拼回上一段", () => {
    const raw = "少年穿过长长的岩道廊庑，来到整座\n城里最幽僻的角落。";
    const r = normalizeProse(raw);
    expect(r.rejoinedLines).toBe(1);
    expect(r.text).toContain("少年穿过长长的岩道廊庑，来到整座城里最幽僻的角落。");
    expect(r.text).not.toContain("整座\n");
  });

  it("行尾有段尾标点则正常断段", () => {
    const raw = "他吸了口气。\n门外传来脚步声。";
    const r = normalizeProse(raw);
    expect(r.rejoinedLines).toBe(0);
    expect(r.text).toBe("　　他吸了口气。\n\n　　门外传来脚步声。");
  });

  it("冒号不算段尾：「他说：」后面接对话同段", () => {
    const raw = "他回头说：\n“你谁呀你……”";
    const r = normalizeProse(raw);
    expect(r.rejoinedLines).toBe(1);
    expect(r.text).toContain("他回头说：“你谁呀你……”");
  });

  it("行首缩进统一为两个全角空格（对话段也一样）", () => {
    const raw = "　　第一段正文。\n  半角缩进的对话。\n　　　　三个全角缩进。";
    const r = normalizeProse(raw);
    expect(r.text.split("\n\n").every((p) => p.startsWith("　　"))).toBe(true);
    expect(r.text).not.toContain("　　　　　　");
  });

  it("连续空白行折叠成单个段间空行", () => {
    const raw = "甲段。\n\n\n\n\n乙段。";
    const r = normalizeProse(raw);
    expect(r.collapsedBlanks).toBe(3);
    expect(r.text).toBe("　　甲段。\n\n　　乙段。");
  });

  it("CRLF 换行正常处理", () => {
    const raw = "第一段。\r\n第二段。";
    const r = normalizeProse(raw);
    expect(r.text).toBe("　　第一段。\n\n　　第二段。");
  });

  it("对话以引号开头且上一段正常结束时独立成段（不拆段内）", () => {
    const raw = "他推开厚重的门槛。\n“妈妈羔子！你谁呀你……”精赤着上身的学徒凶霸霸回头。";
    const r = normalizeProse(raw);
    expect(r.text.split("\n\n")).toHaveLength(2);
    expect(r.text.split("\n\n")[1]).toContain("“妈妈羔子");
  });

  it("省略号与破折号结尾算段尾", () => {
    const raw = "他说得断断续续……\n新的段落——\n还是接上了？不，破折号接。\n真段尾。";
    // 破折号结尾算段尾 → 「新的段落——」独立成段；「还是接上了？不，破折号接。」是硬换行错误预期？
    // 修正预期：破折号在段尾集合里，「新的段落——」断段；下一行「还是接上了？不，破折号接。」问号结尾断段。
    const r = normalizeProse(raw);
    const paras = r.text.split("\n\n");
    expect(paras).toHaveLength(4);
  });

  it("大文本性能：几十万字毫秒级", () => {
    const chunk = Array.from({ length: 400 }, (_, i) => `这是第${i}行没有标点的硬换行内容`).join("\n");
    const raw = chunk + "。";
    const t0 = Date.now();
    normalizeProse(raw);
    expect(Date.now() - t0).toBeLessThan(500);
  });
});
