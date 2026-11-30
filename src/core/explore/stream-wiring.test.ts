/**
 * 自由讨论界面（2026-11-23 重做）的接线判别测试。
 *
 * 这一轮改的是"体验"，最怕的是"看着改了、实际没接上"：
 *   ① 服务端必须真的吐 SSE（不是把整段生成完再一口气返回）；
 *   ② 气泡里的字必须是**剥离过**的（标记漏一次，整段氛围就没了）；
 *   ③ 前端必须真读 SSE、真能中断（停止要断上游，不是只停界面）；
 *   ④ 旧的严格正则在客户端不能复辟（少一个引号就丢卡，这是最贵的解析 bug）。
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("① 对话接口走流式", () => {
  const route = read("src/app/api/explore/chat/route.ts");

  it("返回 text/event-stream（浏览器才会边收边渲染）", () => {
    expect(route).toContain("text/event-stream");
  });

  it("用 chatStream 逐字吐，不是 chat 一次性返回", () => {
    expect(route).toContain("client.chatStream(");
    expect(route).toContain('send("token"');
  });

  it("客户端断开时一起中断上游（停止 = 不再烧 token）", () => {
    expect(route).toContain("req.signal");
    expect(route).toContain("signal: input.signal");
  });

  it("空回复要有降级重问（空气泡比报错更糟）", () => {
    expect(route).toContain("retryWithoutFilter(");
  });
});

describe("② 剥离与解析在服务端完成", () => {
  const route = read("src/app/api/explore/chat/route.ts");

  it("用共享的剥离器，不在路由里手写正则", () => {
    expect(route).toContain("createAdoptStripper(");
    expect(route).not.toContain('title="([^"]+)"');
  });

  it("卡片解析也走共享模块（容错在 core/explore/adopt）", () => {
    expect(route).toContain("collectCards(");
  });
});

describe("③ 前端真读流、真能停", () => {
  const page = read("src/app/explore/page.tsx");

  it("请求带 stream: true 并解析 SSE 事件", () => {
    expect(page).toContain("stream: true");
    expect(page).toContain('"text/event-stream"');
    expect(page).toContain('event === "token"');
  });

  it("有中断器：点停止会 abort", () => {
    expect(page).toContain("new AbortController()");
    expect(page).toContain("abortRef.current?.abort()");
  });

  it("token 合批刷新（每个字都 setState 会把长回复拖卡）", () => {
    expect(page).toContain("setTimeout(flushPending, 40)");
  });

  it("非 SSE 兜底仍然认 JSON（中间层改写的场景）", () => {
    expect(page).toContain("await res.json()");
  });
});

describe("④ 旧写法不复辟", () => {
  it("面板里没有写死「3 张」的口径（允许只给 1 张或不出卡）", () => {
    const panel = read("src/components/explore/ChatPanel.tsx");
    expect(panel).not.toContain("每次会附 3 张候选卡");
  });

  it("输入区是多行 textarea（不是一条 input）", () => {
    const panel = read("src/components/explore/ChatPanel.tsx");
    expect(panel).toContain("<textarea");
    expect(panel).toContain("isComposing");
  });
});
