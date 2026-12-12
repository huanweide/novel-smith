// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ChatPanel } from "./ChatPanel";
import type { ExploreMessage, AdoptCard } from "@/core/explore/types";

// jsdom 没有 scrollIntoView，ChatPanel 挂载/消息变化时会调用
beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
beforeEach(() => {
  localStorage.clear();
});

const card = (id: string, title: string): AdoptCard => ({
  id,
  title,
  content: "具体可用的设定描述，超过二十个字以避免被当成空话过滤。",
  step: "opening",
});

function setup(messages: ExploreMessage[], overrides: Partial<Parameters<typeof ChatPanel>[0]> = {}) {
  const props = {
    messages,
    loading: false,
    mode: "chat" as const,
    currentStep: "opening" as const,
    adoptStatus: {},
    aiConfigured: true,
    onSend: vi.fn(),
    onStepChange: vi.fn(),
    onModeChange: vi.fn(),
    onAdoptCard: vi.fn(),
    onReroll: vi.fn(),
    ...overrides,
  };
  render(<ChatPanel {...props} />);
  return props;
}

describe("ChatPanel - 探讨对话面板", () => {
  it("stepIntro 消息渲染为居中步骤分隔芯片，不渲染普通气泡", () => {
    const messages: ExploreMessage[] = [
      { role: "user", content: "我想写都市异能" },
      { role: "agent", content: "说说你关于世界观的想法？", stepIntro: "worldview" },
    ];
    setup(messages);
    expect(screen.getByText(/继续讨论 · 世界观/)).toBeTruthy();
    // 芯片消息不应再渲染「AI 创作顾问」气泡昵称
    expect(screen.queryByText("AI 创作顾问")).toBeNull();
  });

  it("最后一条 AI 回复带卡片时显示「换一批」，点击展开提示词输入并可重摇", () => {
    const onReroll = vi.fn();
    const messages: ExploreMessage[] = [
      { role: "user", content: "定个方向" },
      { role: "agent", content: "三个方向：", cards: [card("c1", "深夜异单系统"), card("c2", "巷脉行者"), card("c3", "算法即神")] },
    ];
    setup(messages, { onReroll });

    const rerollBtn = screen.getByText("换一批");
    fireEvent.click(rerollBtn);
    // 展开提示词输入
    const hintInput = screen.getByPlaceholderText(/重摇提示/) as HTMLInputElement;
    fireEvent.change(hintInput, { target: { value: "要更黑暗的方向" } });
    fireEvent.click(screen.getByText("换一批", { selector: "button" }));
    expect(onReroll).toHaveBeenCalledWith("要更黑暗的方向");
  });

  it("无提示词直接确认 → onReroll 收到 undefined", () => {
    const onReroll = vi.fn();
    const messages: ExploreMessage[] = [
      { role: "agent", content: "三个方向：", cards: [card("c1", "A"), card("c2", "B"), card("c3", "C")] },
    ];
    setup(messages, { onReroll });
    fireEvent.click(screen.getByText("换一批"));
    // 展开后出现两个「换一批」按钮（确认按钮与外层按钮同名），选带确认语义的第二个
    const buttons = screen.getAllByText("换一批");
    fireEvent.click(buttons[buttons.length - 1]);
    expect(onReroll).toHaveBeenCalledWith(undefined);
  });

  it("最后一条消息无卡片时不显示「换一批」", () => {
    const messages: ExploreMessage[] = [{ role: "agent", content: "纯文字回复" }];
    setup(messages);
    expect(screen.queryByText("换一批")).toBeNull();
  });

  it("卡片带来源话题标记（如「来源·开篇」），不把来源当类型", () => {
    const messages: ExploreMessage[] = [
      { role: "agent", content: "三个方向：", cards: [card("c1", "深夜异单系统"), card("c2", "B"), card("c3", "C")] },
    ];
    setup(messages, { currentStep: "worldview" });
    expect(screen.getByText("深夜异单系统")).toBeTruthy();
    expect(screen.getAllByText("来源·开篇").length).toBeGreaterThan(0);
  });
});

// ── 输入区（2026-11-23 重做）：写长句的地方，不是一条输入框 ─────────────────
describe("ChatPanel - 输入与流式", () => {
  const greeting: ExploreMessage[] = [{ role: "agent", content: "你想写什么？" }];

  it("Enter 发送，Shift+Enter 不发送（要能换行）", () => {
    const onSend = vi.fn();
    setup(greeting, { onSend });
    const ta = screen.getByPlaceholderText(/把你的想法写出来/) as HTMLTextAreaElement;

    fireEvent.change(ta, { target: { value: "主角是个瞎子" } });
    fireEvent.keyDown(ta, { key: "Enter", shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.keyDown(ta, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("主角是个瞎子");
  });

  it("中文输入法选词时的回车不发送（否则每选一次词就发一条）", () => {
    const onSend = vi.fn();
    setup(greeting, { onSend });
    const ta = screen.getByPlaceholderText(/把你的想法写出来/);
    fireEvent.change(ta, { target: { value: "清河" } });
    fireEvent.keyDown(ta, { key: "Enter", isComposing: true });
    expect(onSend).not.toHaveBeenCalled();
  });

  it("生成中：发送键变「停止」，点了调 onStop", () => {
    const onStop = vi.fn();
    setup([{ role: "user", content: "写" }, { id: "m1", role: "agent", content: "", streaming: true }], {
      loading: true,
      streaming: true,
      onStop,
    });
    fireEvent.click(screen.getByText("停止"));
    expect(onStop).toHaveBeenCalled();
  });

  it("流式气泡带光标与实时字数（让人知道它在写，不是卡住）", () => {
    setup([{ id: "m1", role: "agent", content: "他推开门，屋里没有人。", streaming: true }], {
      loading: true,
      streaming: true,
    });
    expect(screen.getByText(/正在写 · \d+ 字/)).toBeTruthy();
  });

  it("写完显示用时与字数（这一轮到底花了多久，让人心里有数）", () => {
    setup([{ id: "m1", role: "agent", content: "他推开门，屋里没有人。", ms: 8400, chars: 12 }]);
    expect(screen.getByText(/8\.4s · 12 字/)).toBeTruthy();
  });

  it("草稿会存下来：误刷新不丢写了一半的话", async () => {
    setup(greeting);
    const ta = screen.getByPlaceholderText(/把你的想法写出来/);
    fireEvent.change(ta, { target: { value: "写到一半的想法" } });
    await waitFor(() => expect(localStorage.getItem("explore_draft")).toBe("写到一半的想法"));
  });

  it("长卡片可展开（三行是默认，不是上限）", () => {
    const long = "甲".repeat(120);
    setup([{ role: "agent", content: "给你一张", cards: [{ id: "c1", title: "长设定", content: long, step: "opening" }] }]);
    expect(screen.getByText("展开全文")).toBeTruthy();
  });
});

describe("ChatPanel - 气泡排版", () => {
  it("加粗标记不显示星号（读起来像人说话，不像代码）", () => {
    const { container } = render(
      <ChatPanel
        messages={[{ role: "agent", content: "**第一副：药钱按寿算**\n\n后面还有正文。" }]}
        loading={false}
        mode="chat"
        currentStep="opening"
        adoptStatus={{}}
        aiConfigured
        onSend={vi.fn()}
        onStepChange={vi.fn()}
        onModeChange={vi.fn()}
        onAdoptCard={vi.fn()}
        onReroll={vi.fn()}
      />,
    );
    expect(screen.getByText("第一副：药钱按寿算")).toBeTruthy();
    expect(container.textContent).not.toContain("**");
  });
});
