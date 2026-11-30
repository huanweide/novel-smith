/**
 * 角色卡头像 —— 文件名哈希、立绘提示词、图片校验（纯函数，零 LLM）
 *
 * 用户口径（2026-11-14）：头像位可选择「导入」或「AI 生成」；
 * 生图服务在设置里可配置。
 *
 * 存储判据：头像是图片二进制，不塞 characterSheets JSON（会把整张档案撑爆），
 * 落盘 data/avatars/<sagaId>/<hash>.png（data/ 整目录 gitignore，用户数据不出本机）；
 * 档案里只记 avatarVersion（版本号），前端用它做缓存失效。
 */

export interface PortraitSource {
  name: string;
  role?: string;
  title?: string;
  appearance?: string;
  personality?: string;
  background?: string;
  abilities?: string[];
  /** 2026-11-29：小说侧角色卡把性别/年龄存成独立字段，带上能少一次推断 */
  age?: string;
  gender?: string;
}

/** FNV-1a 32 位：文件名安全、确定性、可单测（人物重名靠 sagaId 目录隔离） */
export function avatarFileHash(name: string): string {
  const s = (name || "").trim() || "unnamed";
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** data/avatars/<sagaId>/<hash>.png —— 路径拼装（sagaId 已是 uuid，name 只以哈希出现） */
export function avatarFilePath(sagaId: string, name: string): string {
  return `${sagaId}/${avatarFileHash(name)}.png`;
}

/**
 * 立绘提示词：五要素缺一不可（用户 2026-11-25 点名）——
 *   背景场景 / 男女与年龄 / 外貌 / 身份服饰 / 气质神色。
 *
 * 确定性部分从档案拼；性别、年龄段这类档案里没有的，交给 refinePortraitPrompt
 * 用一次轻 LLM 补齐（人写作档案时常不写"女""二十出头"，规则读不出来，模型能读出来）。
 * 生图模型（Kolors 等）吃中文，不翻译成英文——档案本身就是人写的中文。
 */
export function composePortraitPrompt(sheet: PortraitSource, synopsis?: string): string {
  const block = (label: string, value: string | undefined, max: number): string | null => {
    const v = (value || "").trim();
    return v ? `${label}${v.slice(0, max)}` : null;
  };
  const five = [
    block("身份与衣着", [sheet.role, sheet.title].filter(Boolean).join("、"), 48),
    block("外貌", sheet.appearance, 110),
    block("气质神色", sheet.personality, 36),
    block("来历背景", sheet.background, 70),
  ].filter(Boolean) as string[];
  five.unshift(`${sheet.name || "一位旅人"}`);
  // 能力给出可视线索（剑修带剑、药师携药箱）——不整段抄，只取一项避免提示词臃肿
  const ability = (sheet.abilities || []).find((a) => (a || "").trim());
  if (ability) five.push(`随身线索：${ability.trim().slice(0, 28)}`);
  // 有明确性别/年龄就直接写进去（小说侧有这两个字段，别让模型去猜）
  const g = (sheet.gender || "").trim();
  const age = (sheet.age || "").trim();
  const who = [g && g !== "未知" ? g : "", age && age !== "未知" ? age : ""].filter(Boolean).join("，");
  if (who) five.push(`性别年龄：${who}`);
  if (synopsis) five.push(`画风贴合：${synopsis.slice(0, 56)}`);

  return [
    "中文古风人物立绘插画，竖幅半身像，胸口以上入画，正面微侧，眼睛看向观者。",
    "画面背景：素净留白，淡墨远山与纸纹质感，不抢人物。",
    `人物：${five.join("；")}。`,
    "性别与年龄段以档案描述为准；档案未写明时按姓名与身份合理推断，不得画成无关路人。",
    "高清，面部细节清晰，光线柔和统一，写实插画风格，不要文字水印。",
  ].join("\n");
}

/** 生图尺寸：立绘用竖版（768×1024，对标人物卡左侧立绘位） */
export const PORTRAIT_SIZE = "768x1024";

/**
 * 校验并拆出 base64（导入路径）。
 * 接受 dataURL（data:image/png;base64,....）或裸 base64；
 * 只认 PNG/JPEG/WEBP 三种魔数——不认的一律拒绝，不当图片存。
 */
export function parseImageUpload(raw: string, maxBytes = 4 * 1024 * 1024):
  { ok: true; mime: "png" | "jpeg" | "webp"; bytes: Buffer } | { ok: false; error: string } {
  const s = (raw || "").trim();
  if (!s) return { ok: false, error: "没有收到图片数据" };
  const b64 = s.startsWith("data:") ? s.slice(s.indexOf(",") + 1) : s;
  let buf: Buffer;
  try {
    buf = Buffer.from(b64, "base64");
  } catch {
    return { ok: false, error: "图片数据不是合法的 base64" };
  }
  if (buf.length === 0) return { ok: false, error: "图片数据为空" };
  if (buf.length > maxBytes) return { ok: false, error: `图片超过 ${Math.round(maxBytes / 1024 / 1024)}MB 上限` };
  // 魔数判定：不看扩展名（前端说是什么不重要，字节说是什么才重要）
  if (buf[0] === 0x89 && buf[1] === 0x50) return { ok: true, mime: "png", bytes: buf };
  if (buf[0] === 0xff && buf[1] === 0xd8) return { ok: true, mime: "jpeg", bytes: buf };
  if (buf.length > 12 && buf.slice(0, 4).toString() === "RIFF" && buf.slice(8, 12).toString() === "WEBP")
    return { ok: true, mime: "webp", bytes: buf };
  return { ok: false, error: "只支持 PNG / JPG / WEBP 图片" };
}

/** 生图响应的宽容解析：认 OpenAI 风格 data[0] 与 SiliconFlow 风格 images[0]（url 或 b64_json） */
export function extractImageFromResponse(payload: unknown):
  { ok: true; url?: string; b64?: string } | { ok: false; error: string } {
  const p = payload as any;
  if (!p || typeof p !== "object") return { ok: false, error: "生图响应不是 JSON 对象" };
  const item = (Array.isArray(p.data) && p.data[0]) || (Array.isArray(p.images) && p.images[0]) || null;
  if (!item) return { ok: false, error: "生图响应里没有图片项" };
  if (typeof item.b64_json === "string" && item.b64_json) return { ok: true, b64: item.b64_json };
  if (typeof item.url === "string" && item.url) return { ok: true, url: item.url };
  if (typeof item.image_url === "string" && item.image_url) return { ok: true, url: item.image_url };
  return { ok: false, error: "图片项里既没有 url 也没有 b64_json" };
}
