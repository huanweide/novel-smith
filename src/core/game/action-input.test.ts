import { describe, expect, it } from "vitest";
import { checkActionInput, isComposing, shouldSendOnKey, solidChars } from "./action-input";

describe("shouldSendOnKey：Enter 什么时候才算发送", () => {
  it("输入法正在上屏时，Enter 不是发送（这是「括号发不出去」的真根因）", () => {
    expect(shouldSendOnKey({ key: "Enter", nativeEvent: { isComposing: true } })).toBe("ignore");
    expect(shouldSendOnKey({ key: "Enter", keyCode: 229 })).toBe("ignore");
    // 外部传进来的组合态（compositionstart/end 自己记的）同样生效
    expect(shouldSendOnKey({ key: "Enter" }, true)).toBe("ignore");
  });

  it("普通 Enter 发送，Shift+Enter 换行", () => {
    expect(shouldSendOnKey({ key: "Enter" })).toBe("send");
    expect(shouldSendOnKey({ key: "Enter", shiftKey: true })).toBe("newline");
  });

  it("别的键一概不管（打字不能被吞）", () => {
    expect(shouldSendOnKey({ key: "a" })).toBe("ignore");
    expect(shouldSendOnKey({ key: "Process" })).toBe("ignore");
    expect(shouldSendOnKey({})).toBe("ignore");
  });

  it("isComposing 三个来源任一成立即算组合态", () => {
    expect(isComposing({ nativeEvent: { isComposing: true } })).toBe(true);
    expect(isComposing({ isComposing: true })).toBe(true);
    expect(isComposing({ keyCode: 229 })).toBe(true);
    expect(isComposing({ key: "Enter" })).toBe(false);
  });
});

describe("checkActionInput：什么算写过一句行动", () => {
  it("带括号的行动能发，且原文照留（不删括号、不改字）", () => {
    const r = checkActionInput("（推门而入）他抬眼");
    expect(r.ok).toBe(true);
    expect(r.text).toBe("（推门而入）他抬眼");
  });

  it("只有括号/标点发不出去，并给一句人话", () => {
    for (const bad of ["（", "（）", "( )", "……", "？？", "。", "、、"]) {
      const r = checkActionInput(bad);
      expect(r.ok).toBe(false);
      expect(r.reason).toBeTruthy();
    }
  });

  it("空白不算", () => {
    expect(checkActionInput("   ").ok).toBe(false);
    expect(checkActionInput("").ok).toBe(false);
  });

  it("单字动作是合法的（别把「走」拦了）", () => {
    expect(checkActionInput("走").ok).toBe(true);
    expect(checkActionInput("等").ok).toBe(true);
  });

  it("首尾空白去掉，中间原样", () => {
    expect(checkActionInput("  前往临江渡  ").text).toBe("前往临江渡");
  });

  it("solidChars 只留实字：中文标点、英文标点、符号都算无分量", () => {
    expect(solidChars("（低声）别回头…")).toBe("低声别回头");
    expect(solidChars("A1")).toBe("A1");
    expect(solidChars("——")).toBe("");
  });
});
