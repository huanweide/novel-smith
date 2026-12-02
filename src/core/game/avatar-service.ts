/**
 * 头像生成服务（2026-11-27）
 *
 * 为什么从路由里抽出来：生成头像现在有两个入口——
 *   ① 玩家在角色卡上点「画一张 / 重 roll」；
 *   ② **正文里冒出来一个新角色，建卡时自动画一张**（用户要求）。
 * 第二个入口在引擎里，不能 HTTP 调自己的路由，所以逻辑收到这里。
 *
 * 三条铁律（沿用 avatar route 的）：
 *   · 生图失败不炸卡：返回 { ok:false, error }，调用方保留旧头像并如实提示；
 *   · 提示词先由一次轻 LLM 调用精炼（补性别与年龄段——规则读不出「苏绾」是女名）；
 *   · 落盘只在 data/avatars/<sagaId>/，档案 JSON 里只记 avatarVersion。
 */

import { prisma } from "@/lib/prisma";
import { writeFile, mkdir, unlink } from "fs/promises";
import path from "path";
import { avatarFileHash, composePortraitPrompt, PORTRAIT_SIZE } from "./avatar";
import { composeItemPrompt } from "./item-cards";
import { readNarrative, writeEnvelope, envelopeSeeds } from "./narrative/ledger";
import { parseExtensions, serializeExtensions } from "./session-extensions";
import { tierHint, tierOf } from "./place-grammar";
import { generateImage, IMAGE_DEFAULTS, sniffMime } from "@/core/llm/image-client";
import { completeText } from "@/core/llm/client";

export interface AvatarResult {
  ok: boolean;
  error?: string;
  avatarVersion?: number;
  /** 实际用的提示词（面板上要给玩家看、要能改） */
  prompt?: string;
}

function avatarsDir(sagaId: string): string {
  return path.join(process.cwd(), "data", "avatars", sagaId);
}

/** 提示词精炼：把档案翻成一句给画师的话（失败就回退确定性提示词） */
export async function refinePortraitPrompt(sheet: Record<string, any>, draft: string): Promise<string> {
  try {
    const refined = await completeText(
      [
        "你是插画师的提示词作者。根据中文小说角色档案改写一句中文人物立绘提示词。",
        "五要素必须齐全且明确：①画面背景场景 ②性别与大致年龄段（档案没写也要按名字身份推断，不许含糊）③外貌 ④身份与服饰 ⑤气质神色。",
        "只输出一句提示词本身，不要解释、不要分点、不要引号，60–110 字。",
      ].join(""),
      `角色名：${sheet?.name || "未知"}\n身份：${sheet?.role || "不详"}${sheet?.title ? ` · ${sheet.title}` : ""}\n势力：${sheet?.faction || "不详"}\n境界：${sheet?.realm || "不详"}\n外貌：${sheet?.appearance || "档案未填，按名字与身份合理推断"}\n性格：${sheet?.personality || "不详"}\n背景：${(sheet?.background || "不详").slice(0, 120)}\n\n初稿（供参考，可改写得更准，尤其补全性别年龄与背景）：${draft}`,
      { maxTokens: 160, temperature: 0.4 }
    );
    const t = (refined || "").trim().replace(/^["「]|["」]$/g, "");
    return t.length >= 30 && t.length <= 180 ? t : draft;
  } catch {
    return draft;
  }
}

/**
 * 给一个人画一张脸。
 *
 * @param promptOverride 玩家自己写的提示词。给了就用它**原样**（不再精炼）——
 *                       玩家既然写了，就不该被模型"改良"。
 * @param roll           重 roll 的变体序号（同一个提示词换构图）
 * @param skipRefine     自动建卡时用：省掉精炼那一次调用（新卡字段本来就少，精炼收益低）
 */
export async function generateAvatarFor(input: {
  sagaId: string;
  name: string;
  promptOverride?: string;
  roll?: number;
  skipRefine?: boolean;
}): Promise<AvatarResult> {
  const name = String(input.name || "").trim();
  if (!name) return { ok: false, error: "缺少角色名" };

  const saga = await prisma.gameSaga.findUnique({
    where: { id: input.sagaId },
    select: { characterSheets: true, projectId: true },
  });
  if (!saga) return { ok: false, error: "游戏本不存在" };

  const all: Record<string, any> =
    saga.characterSheets && typeof saga.characterSheets === "object"
      ? { ...(saga.characterSheets as Record<string, any>) }
      : {};
  const sheet = all[name] || { name };

  const settings = await prisma.appSettings.findUnique({ where: { id: "default" } });
  const apiKey = settings?.imageApiKey || settings?.llmApiKey || "";
  if (!apiKey) return { ok: false, error: "还没配置生图 API Key——设置里填一个（或直接用文本 Key）" };

  // 世界观一句话：画面上该有什么样的天光、屋宇
  let synopsis = "";
  if (saga.projectId) {
    const proj = await prisma.project
      .findUnique({ where: { id: saga.projectId }, select: { synopsis: true } })
      .catch(() => null);
    synopsis = proj?.synopsis || "";
  }

  const custom = String(input.promptOverride || "").trim();
  let prompt = custom
    ? custom.slice(0, 300)
    : input.skipRefine
      ? composePortraitPrompt(sheet, synopsis)
      : await refinePortraitPrompt(sheet, composePortraitPrompt(sheet, synopsis));

  // 重 roll：带一个随机变体后缀，确保换一张而不是同一张构图（Kolors 对提示词尾部敏感）
  if (typeof input.roll === "number" && Number.isFinite(input.roll)) {
    const variants = ["构图略微侧身", "光线偏暖侧光", "背景加一株竹影", "衣纹更飘逸", "神色更沉静", "机位稍仰"];
    prompt = `${prompt}。${variants[Math.abs(Math.floor(input.roll)) % variants.length]}`;
  }

  const result = await generateImage(
    {
      baseUrl: settings?.imageBaseUrl || IMAGE_DEFAULTS.baseUrl,
      apiKey,
      model: settings?.imageModel || "",
    },
    prompt,
    PORTRAIT_SIZE
  );
  if (!result.ok || !result.bytes) {
    return { ok: false, error: result.error || "生成失败", prompt };
  }
  const bytes: Buffer = result.bytes;
  const mime = result.mime || sniffMime(undefined, bytes);

  const dir = avatarsDir(input.sagaId);
  await mkdir(dir, { recursive: true });
  const fileBase = avatarFileHash(name);
  await writeFile(path.join(dir, `${fileBase}.${mime}`), bytes);
  // 换格式覆盖后清掉旧扩展名，不留死文件（尽力而为）
  for (const ext of ["png", "jpeg", "webp"]) {
    if (ext !== mime) {
      try { await unlink(path.join(dir, `${fileBase}.${ext}`)); } catch { /* 没有就算了 */ }
    }
  }

  const prevVersion = Number(sheet.avatarVersion || 0);
  const nextVersion = prevVersion + 1;
  all[name] = {
    ...sheet,
    name,
    avatarVersion: nextVersion,
    // 玩家自己写的提示词记下来：重 roll 时以它为准，别每次都变
    ...(custom ? { avatarPrompt: custom.slice(0, 300) } : {}),
    updatedAt: new Date().toISOString(),
  };
  await prisma.gameSaga.update({
    where: { id: input.sagaId },
    data: { characterSheets: all },
  });

  return { ok: true, avatarVersion: nextVersion, prompt };
}

/**
 * 给一件物品画一张外观图（2026-11-30）。
 *
 * 用户口径：「物品也都有外貌介绍用于生图，物品栏同样显示」
 * 「也是可设置默认生图」——跟随 `AppSettings.autoAvatar` 这个总开关，不另开一个。
 *
 * 与人物立绘的三处差别：
 *   · 提示词没有人物（玩家要看的是剑本身，不是"某人拿着剑"）；
 *   · 文件名带 `item-` 前缀：角色与物品可能同名（「照夜刀」既是人名也是刀），不撞车；
 *   · 版本落在**那张世界卡**上（`avatarVersion`），不是 characterSheets。
 *
 * 写回用「重读 → 只改这一张 → 写回」：生图要好几秒，这中间主流程可能已经推进了一轮，
 * 拿旧账本整份写回会把它抹掉（本项目踩过：后台写卡覆盖主流程进度）。
 */
export async function generateItemImage(input: {
  sagaId: string;
  cardId: string;
  /** 玩家手写的提示词：给了就原样用，不再拼 */
  promptOverride?: string;
  roll?: number;
}): Promise<AvatarResult> {
  const sagaId = String(input.sagaId || "");
  const cardId = String(input.cardId || "");
  if (!sagaId || !cardId) return { ok: false, error: "缺少游戏本或物品" };

  const saga = await prisma.gameSaga.findUnique({
    where: { id: sagaId },
    select: { causality: true, projectId: true },
  });
  if (!saga) return { ok: false, error: "游戏本不存在" };

  const ledger = readNarrative(saga.causality);
  const card = (ledger.worldCards || []).find((c) => c.id === cardId);
  if (!card) return { ok: false, error: "物品词条不存在" };

  const settings = await prisma.appSettings.findUnique({ where: { id: "default" } });
  const apiKey = settings?.imageApiKey || settings?.llmApiKey || "";
  if (!apiKey) return { ok: false, error: "还没配置生图 API Key——设置里填一个（或直接用文本 Key）" };

  let synopsis = "";
  if (saga.projectId) {
    const proj = await prisma.project
      .findUnique({ where: { id: saga.projectId }, select: { synopsis: true } })
      .catch(() => null);
    synopsis = proj?.synopsis || "";
  }

  const custom = String(input.promptOverride || card.avatarPrompt || "").trim();
  let prompt = custom ? custom.slice(0, 300) : composeItemPrompt(card, synopsis);
  if (typeof input.roll === "number" && Number.isFinite(input.roll)) {
    const variants = ["换一个角度俯拍", "光线更冷", "加一层薄雾", "特写只拍刃口", "背景加暗金纹", "摆放于石台"];
    prompt = `${prompt}。${variants[Math.abs(Math.floor(input.roll)) % variants.length]}`;
  }

  const result = await generateImage(
    { baseUrl: settings?.imageBaseUrl || IMAGE_DEFAULTS.baseUrl, apiKey, model: settings?.imageModel || "" },
    prompt,
    PORTRAIT_SIZE
  );
  if (!result.ok || !result.bytes) return { ok: false, error: result.error || "生成失败", prompt };
  const bytes: Buffer = result.bytes;
  const mime = result.mime || sniffMime(undefined, bytes);

  const dir = avatarsDir(sagaId);
  await mkdir(dir, { recursive: true });
  /**
   * 文件名按 **cardId** 哈希，不按标题。
   *
   * 按标题的话，物品改名（裹布的剑 → 神龙剑）就是换了一个文件，
   * 而读取接口为了算出文件名还得每次查一遍账本。
   * 按 cardId：读取只认 id，零查询；改名后旧图仍在（同一件东西），
   * 等新图生成时覆盖同一个文件——版本号负责让前端不吃缓存。
   */
  const fileBase = `item-${avatarFileHash(cardId)}`;
  await writeFile(path.join(dir, `${fileBase}.${mime}`), bytes);
  for (const ext of ["png", "jpeg", "webp"]) {
    if (ext !== mime) {
      try { await unlink(path.join(dir, `${fileBase}.${ext}`)); } catch { /* 没有就算了 */ }
    }
  }

  // 重读后再写：只动这一张卡的版本号，别碰别人这一轮刚写的东西
  const fresh = await prisma.gameSaga.findUnique({ where: { id: sagaId }, select: { causality: true } });
  const freshLedger = readNarrative(fresh?.causality);
  const nextVersion = Number(card.avatarVersion || 0) + 1;
  const cards = (freshLedger.worldCards || []).map((c) =>
    c.id === cardId
      ? {
          ...c,
          avatarVersion: Number(c.avatarVersion || 0) + 1,
          ...(custom ? { avatarPrompt: custom.slice(0, 300) } : {}),
        }
      : c
  );
  await prisma.gameSaga.update({
    where: { id: sagaId },
    data: {
      causality: JSON.stringify(
        writeEnvelope(fresh?.causality, envelopeSeeds(fresh?.causality), { ...freshLedger, worldCards: cards })
      ),
    },
  });

  return { ok: true, avatarVersion: nextVersion, prompt };
}

/**
 * 给一处地方画一张场景图（2026-12-02）。
 *
 * 与物品图的三处差别：
 *   · 数据在 **session.extensions.places**（不是 saga.causality）——地点账挂在局上；
 *   · 文件名前缀 `place-`，按**地名**哈希（地点由正文/玩家随口起名，没有稳定 id）；
 *   · 提示词没有人物也不问来历：要的是这地方本身的样子（地形/标志物/此刻状态）。
 *
 * 与物品图同一个铁律：生图要好几秒，写回前**重读** extensions 只动 avatars 这一栏，
 * 不碰主流程这一轮刚写的 states / worldEvents。
 */
export async function generatePlaceImage(input: {
  sessionId: string;
  name: string;
  promptOverride?: string;
  roll?: number;
}): Promise<AvatarResult> {
  const sessionId = String(input.sessionId || "");
  const name = String(input.name || "").trim();
  if (!sessionId || !name) return { ok: false, error: "缺少局或地名" };

  const session = await prisma.gameSession.findUnique({
    where: { id: sessionId },
    select: { extensions: true, saga: { select: { projectId: true } } },
  });
  if (!session) return { ok: false, error: "这一局不存在" };

  const ext = parseExtensions(session.extensions);
  const brief = ext.places?.states?.[name]?.brief || "";

  const settings = await prisma.appSettings.findUnique({ where: { id: "default" } });
  const apiKey = settings?.imageApiKey || settings?.llmApiKey || "";
  if (!apiKey) return { ok: false, error: "还没配置生图 API Key——设置里填一个（或直接用文本 Key）" };

  let synopsis = "";
  if (session.saga?.projectId) {
    const proj = await prisma.project
      .findUnique({ where: { id: session.saga.projectId }, select: { synopsis: true } })
      .catch(() => null);
    synopsis = proj?.synopsis || "";
  }

  const custom = String(input.promptOverride || "").trim();
  let prompt = custom
    ? custom.slice(0, 300)
    : [
        `「${name}」的场景插画。${tierHint(name, tierOf(name))}。`,
        brief ? `此刻的样子：${brief}。` : "",
        synopsis ? `世界观氛围参考：${synopsis.slice(0, 80)}。` : "",
        "游戏概念场景插画，突出地形与标志物，无人物，无文字。",
      ]
        .filter(Boolean)
        .join("")
        .slice(0, 300);
  if (typeof input.roll === "number" && Number.isFinite(input.roll)) {
    const variants = ["换一个俯瞰视角", "光线更冷", "加一层薄雾", "黄昏时刻", "雨后", "机位更低"];
    prompt = `${prompt}。${variants[Math.abs(Math.floor(input.roll)) % variants.length]}`;
  }

  const result = await generateImage(
    { baseUrl: settings?.imageBaseUrl || IMAGE_DEFAULTS.baseUrl, apiKey, model: settings?.imageModel || "" },
    prompt,
    PORTRAIT_SIZE
  );
  if (!result.ok || !result.bytes) return { ok: false, error: result.error || "生成失败", prompt };
  const bytes: Buffer = result.bytes;
  const mime = result.mime || sniffMime(undefined, bytes);

  const dir = path.join(process.cwd(), "data", "avatars", sessionId);
  await mkdir(dir, { recursive: true });
  const fileBase = `place-${avatarFileHash(name)}`;
  await writeFile(path.join(dir, `${fileBase}.${mime}`), bytes);
  for (const extName of ["png", "jpeg", "webp"]) {
    if (extName !== mime) {
      try { await unlink(path.join(dir, `${fileBase}.${extName}`)); } catch { /* 没有就算了 */ }
    }
  }

  // 重读 → 只改 avatars → 写回：生图这好几秒里主流程可能已经推进了一轮
  const fresh = await prisma.gameSession.findUnique({
    where: { id: sessionId },
    select: { extensions: true },
  });
  const freshExt = parseExtensions(fresh?.extensions);
  const places = freshExt.places || { current: "", known: [name], visits: {} };
  const nextVersion = Number(places.avatars?.[name] || 0) + 1;
  const nextExt = serializeExtensions({
    ...freshExt,
    places: { ...places, avatars: { ...(places.avatars || {}), [name]: nextVersion } },
  });
  await prisma.gameSession.update({
    where: { id: sessionId },
    data: { extensions: JSON.stringify(nextExt) },
  });

  return { ok: true, avatarVersion: nextVersion, prompt };
}

/**
 * 设置里那个开关（2026-11-29 起默认开，用户定）。
 *
 * 判据写 `!== false` 而不是 `=== true`：没有设置行、老库字段读出 null，
 * 都按「开」——默认值不该被一次读不到就悄悄降级成关（那种失败最难发现：
 * 玩家没关过，图就是不画）。
 */
export async function autoAvatarEnabled(): Promise<boolean> {
  const s = await prisma.appSettings.findUnique({ where: { id: "default" }, select: { autoAvatar: true } });
  return s?.autoAvatar !== false;
}

/**
 * 地图地点场景图的开关（2026-12-02，与 autoAvatar 同一套判据与默认）：
 * 关掉＝地图不出现画图按钮、生成接口 409；已画的图仍能看（GET 不受影响）。
 */
export async function placeImageEnabled(): Promise<boolean> {
  const s = await prisma.appSettings.findUnique({ where: { id: "default" }, select: { placeImage: true } });
  return s?.placeImage !== false;
}

/** 自动生图 · 地图类（默认关：画图烧额度，玩家自己决定哪类要自动）。判据同 autoAvatar 的 !== false。 */
export async function autoPlaceImageEnabled(): Promise<boolean> {
  const s = await prisma.appSettings.findUnique({ where: { id: "default" }, select: { autoPlaceImage: true } });
  return s?.autoPlaceImage === true;
}

/** 自动生图 · 物品类（默认关）。 */
export async function autoItemImageEnabled(): Promise<boolean> {
  const s = await prisma.appSettings.findUnique({ where: { id: "default" }, select: { autoItemImage: true } });
  return s?.autoItemImage === true;
}
