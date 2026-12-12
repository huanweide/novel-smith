/**
 * 前置地理骨架（2026-11-28）
 *
 * 用户原话：
 *   「地图是可以往外看的，至少地区需要前置设定，比如这里是东荒-天神州-天临城 三个嵌套」
 *
 * 说的是一件事：**层级不该等玩家走到才长出来**。
 * 地图打开就该知道"我在东荒的天神州的天临城"，而不是先看见一个孤零零的"天临城"，
 * 等哪天正文恰好提到"青州"才补上一层。
 *
 * 所以这份骨架在建本那一刻就写进档案（`sourceSnapshot.geoChain`），
 * 开局第一次进地图就已经是三层。
 *
 * 写法随便玩家：`东荒 › 天神州 › 天临城` / `东荒>天神州>天临城` /
 * `东荒 / 天神州 / 天临城`，一行一条链，可以写好几行（几个互不相干的地界）。
 *
 * 纯函数、零 IO。
 */

import { tierOf } from "./place-grammar";

/** 分隔符：中文书名号箭头、ASCII 箭头、斜杠、长短横、波浪、逗号顿号 */
const SEP = /\s*(?:›|»|>|→|》|\/|／|—+|－|-{1,2}|~|～|、|,|，|\|)\s*/;

export interface GeoChain {
  /** 每条链，从外到内：["东荒","天神州","天临城"] */
  chains: string[][];
  /** 子 → 父。直接可以塞进 places.parents */
  parents: Record<string, string>;
  /** 所有地名（按出现顺序去重），可以塞进 places.known */
  names: string[];
}

export const EMPTY_GEO_CHAIN: GeoChain = { chains: [], parents: {}, names: [] };

function cleanName(raw: unknown, max = 24): string {
  return String(raw ?? "")
    .replace(/[「」『』《》"'“”]/g, "")
    .replace(/[。！？；：、\s]+$/u, "")
    .trim()
    .slice(0, max);
}

/** 一行文字 → 一条链（去空、去重、防自嵌套） */
function parseLine(line: string): string[] {
  const parts = String(line || "")
    .split(SEP)
    .map((s) => cleanName(s))
    .filter((s) => s.length >= 1);
  const out: string[] = [];
  for (const p of parts) {
    if (!out.length || out[out.length - 1] !== p) out.push(p);
  }
  // 单字地名（"京""州"）当层级太含糊，至少两个字——中文里没有两个字以内的地名层级
  return out.filter((s) => s.length >= 2);
}

/**
 * 解析玩家/作者写的地理层级。
 *
 * 接受三种输入：
 *   · 字符串（多行，一行一条链）
 *   · 一维数组（每个元素一行，或本身就是一条链？——按"每个元素是一行"处理，因为它更常见）
 *   · 二维数组（每个元素就是一条链，最明确）
 */
export function parseGeoChain(raw: unknown): GeoChain {
  const chains: string[][] = [];
  const push = (chain: string[]) => {
    if (chain.length >= 1) chains.push(chain);
  };

  if (typeof raw === "string") {
    for (const line of raw.split(/\r?\n/)) push(parseLine(line));
  } else if (Array.isArray(raw)) {
    for (const item of raw) {
      if (Array.isArray(item)) {
        push(item.map((s) => cleanName(s)).filter((s) => s.length >= 2));
      } else if (typeof item === "string") {
        for (const line of item.split(/\r?\n/)) push(parseLine(line));
      }
    }
  }

  // 子 → 父。同一条链里后一个是前一个的子。
  // 同一个地名在两条链里出现，取**更深的父**（更具体的归属）。
  const parents: Record<string, string> = {};
  const tierOfParent: Record<string, number> = {};
  for (const chain of chains) {
    for (let i = 1; i < chain.length; i++) {
      const child = chain[i];
      const parent = chain[i - 1];
      if (child === parent) continue;
      const pt = tierOf(parent);
      if (parents[child] && (tierOfParent[child] ?? -1) >= pt) continue;
      parents[child] = parent;
      tierOfParent[child] = pt;
    }
  }

  // 防环：一路往上，撞到自己就断开这条（宁可少一层，不能让树挂死）
  for (const child of Object.keys(parents)) {
    const seen = new Set<string>([child]);
    let cursor: string | undefined = parents[child];
    while (cursor) {
      if (seen.has(cursor)) {
        delete parents[child];
        break;
      }
      seen.add(cursor);
      cursor = parents[cursor];
    }
  }

  const names: string[] = [];
  for (const chain of chains) for (const n of chain) if (!names.includes(n)) names.push(n);
  return { chains, parents, names };
}

/**
 * 从世界书 geography 条目反推骨架。
 *
 * 只做一件事：把条目**标题**按层排成链（界→域→州→城）。
 * 不读正文猜——正文那条路已经在 place-tree 里了（用来挂单个地方），
 * 这里是"整个世界的骨架有几层"，猜错会把地图顶层搞乱。
 *
 * 规矩：每层**只取一个**（同一层有两个就说明这世界是多枝的，不硬串成一条线）；
 * 至少要有两层才成链。
 */
export function chainFromLoreTitles(titles: unknown): string[][] {
  const list = Array.from(new Set(
    (Array.isArray(titles) ? titles : [])
      .map((t) => cleanName(t))
      .filter((t) => t.length >= 2),
  )).filter((t) => tierOf(t) <= 3); // 只要界/域/州/城，场所不进骨架

  const byTier = new Map<number, string[]>();
  for (const t of list) {
    const tier = tierOf(t);
    byTier.set(tier, [...(byTier.get(tier) || []), t]);
  }
  // 每层必须唯一，否则这条链是在瞎编
  const tiers = [...byTier.keys()].sort((a, b) => a - b);
  if (tiers.length < 2) return [];
  if (tiers.some((t) => (byTier.get(t) || []).length !== 1)) return [];
  return [tiers.map((t) => byTier.get(t)![0])];
}

/** 给提示词/界面的一句话：东荒 › 天神州 › 天临城 */
export function formatGeoChain(chain: string[]): string {
  return (chain || []).join(" › ");
}

/**
 * 从「地图卡」里读地理链（2026-12-01 用户令「地图也能聊出来」）。
 *
 * 真机形态：探讨时聊地理，模型给的是**区域卡**——
 *   标题：「外环——秩序与枷锁」
 *   正文：「1. 铁壁岛（起点，海军本部）：…  2. 白鸥港（外环最大自由贸易港）：…」
 * 这里把「标题里的区域」当父、正文里的编号地点当子，串成「外环 › 铁壁岛」。
 *
 * 为什么不直接让玩家手填：地图是聊出来的，不是填表填出来的。
 * 三条判据（宁缺勿编）：
 *   - 区域名最多 12 字、不许带句读（那是句子不是地名）；
 *   - 地点必须出现在**编号项**后面（`1.` `2.` `·`），散文里的名词不算；
 *   - 地点名到 `（：，` 为止，最多 12 字——括号里是说明，不是名字的一部分。
 */
export function chainsFromMapCards(cards: Array<{ title?: string; content?: string }>): string[] {
  const out: string[] = [];
  for (const c of Array.isArray(cards) ? cards : []) {
    const region = regionFromTitle(c?.title);
    if (!region) continue;
    for (const place of placesFromList(String(c?.content || ""))) out.push(`${region} › ${place}`);
  }
  return Array.from(new Set(out));
}

/** 标题 → 区域名：「外环——秩序与枷锁」→「外环」；「伟大航路 · 前半段」→「伟大航路」 */
function regionFromTitle(title?: string): string {
  const head = String(title || "").split(/[—–\-·•：:|｜（(《]/)[0] || "";
  const name = cleanName(head, 12);
  // 区域名是短名词：2-8 字、不带「的」、不带句读——「从东海到伟大航路的完整航路」是句子，不是地名
  if (name.length < 2 || name.length > 8) return "";
  if (/[。！？；，、的]/.test(name)) return "";
  return name;
}

/** 正文里的编号地点：「1. 铁壁岛（…）」→「铁壁岛」 */
function placesFromList(content: string): string[] {
  const out: string[] = [];
  const re = /(?:^|\s)(?:\d{1,2}[.、)）]|[·•])\s*([^\s]{1,40})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content))) {
    const raw = m[1] || "";
    const name = cleanName(raw.split(/[（(：:，,。；;—–·]/)[0] || "", 12);
    if (name.length < 2) continue;
    if (/^\d/.test(name)) continue;
    if (!/[\u4e00-\u9fa5]/.test(name)) continue;
    out.push(name);
    if (out.length >= 12) break;
  }
  return Array.from(new Set(out));
}
