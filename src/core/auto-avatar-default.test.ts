/**
 * 自动生成角色图：默认开 + 只有一份开关（2026-11-29）
 *
 * 用户原话：「设置可以自己打开 现在我们默认开 不是说了设置ui内有单独配置生图模型
 * ＋是否自动生成角色图片，一样的，已经有这种配置设置了我们」。
 *
 * 这一组钉的不是"有没有这个功能"，而是**它到底接没接上**：
 *   ① 库默认是开（schema + 迁移 + 运行时兜底三处一致）；
 *   ② 设置页勾了能存进去（GET 回、PUT 认）——以前勾了发上来，PUT 不认、GET 不回，
 *      开关看起来存在，实际永远 false；
 *   ③ 设置页与角色卡面板共用同一个开关，不再各存一份 localStorage；
 *   ④ 小说侧打开无立绘的卡会按开关自动画一张，批量建卡路径不被波及。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("自动生成角色图 · 默认开", () => {
  it("数据库默认就是开，不是靠应用层猜", () => {
    const schema = read("prisma/schema.prisma");
    expect(schema).toContain("autoAvatar      Boolean  @default(true)");
    const migration = read("prisma/migrations/20261129150000_auto_avatar_default_on/migration.sql");
    // SQLite 改不了列默认：必须重建表 + 把已有设置行也开
    expect(migration).toContain('"autoAvatar" BOOLEAN NOT NULL DEFAULT true');
    expect(migration).toContain('UPDATE "AppSettings" SET "autoAvatar" = true');
  });

  it("运行时兜底也是开：读不到设置不该等于关", () => {
    const svc = read("src/core/game/avatar-service.ts");
    expect(svc).toContain("return s?.autoAvatar !== false");
    expect(svc).not.toContain("s?.autoAvatar === true");
  });

  it("设置页勾了真的存得进、读得回（修静默失效）", () => {
    const api = read("src/app/api/settings/route.ts");
    expect(api).toContain("autoAvatar: settings.autoAvatar !== false");
    expect(api).toContain('if (typeof autoAvatar === "boolean") data.autoAvatar = autoAvatar');
    const page = read("src/app/settings/page.tsx");
    expect(page).toContain("const [autoAvatar, setAutoAvatar] = useState(true)");
    expect(page).toContain("setAutoAvatar(s.autoAvatar !== false)");
    expect(page).toContain("autoAvatar,");
  });
});

describe("自动生成角色图 · 只有一份开关", () => {
  const panel = read("src/components/game/saga/PersonPanel.tsx");

  it("角色卡面板不再自存 localStorage 开关", () => {
    expect(panel).not.toContain("novel-smith:auto-avatar");
    expect(panel).not.toContain("AUTO_AVATAR_KEY");
    expect(panel).toContain('fetch("/api/settings")');
    expect(panel).toContain("body: JSON.stringify({ autoAvatar: next })");
  });

  it("小说侧打开无立绘的卡会按开关自动画，失败不弹窗、可手动重试", () => {
    const portrait = read("src/components/workspace/CharacterPortrait.tsx");
    expect(portrait).toContain('fetch("/api/settings")');
    expect(portrait).toContain("d.autoAvatar === false");
    // 自动那次不弹红条：玩家没点任何东西
    expect(portrait).toContain('post({ generate: true }, "gen", true)');
    // 一次会话只试一次，失败不反复烧额度
    expect(portrait).toContain("novel-smith:portrait-auto:");
    // 手动按钮仍在（关闭开关后的唯一入口）
    expect(portrait).toContain("生成立绘");
  });

  it("切换角色时立绘组件重挂，不把上一个人的图/版本带过来", () => {
    const dialog = read("src/components/workspace/CharacterDialog.tsx");
    expect(dialog).toContain("key={character.id}");
  });
});
