/**
 * 战斗记录本地存储：data/battles/<sagaId>.json
 *
 * 不新增数据库表，也不往 GameState 正文里塞 —— 战斗是独立模块，
 * 但和小说共用同一段世界与角色。文件随游戏本走，跨章保留。
 */

import { mkdir, readFile, writeFile } from "fs/promises";
import path from "path";
import type { BattleRecord } from "./battle-types";

const MAX_BATTLES = 20;

function battlesDir(): string {
  return path.join(process.cwd(), "data", "battles");
}

function fileOf(sagaId: string): string {
  return path.join(battlesDir(), `${String(sagaId || "").replace(/[^a-zA-Z0-9_-]/g, "_")}.json`);
}

export async function readBattles(sagaId: string): Promise<BattleRecord[]> {
  if (!sagaId) return [];
  try {
    const raw = await readFile(fileOf(sagaId), "utf8");
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as BattleRecord[]) : [];
  } catch {
    return [];
  }
}

export async function writeBattles(sagaId: string, list: BattleRecord[]): Promise<void> {
  await mkdir(battlesDir(), { recursive: true });
  await writeFile(fileOf(sagaId), JSON.stringify(list.slice(-MAX_BATTLES), null, 2), "utf8");
}

export async function saveBattle(sagaId: string, battle: BattleRecord): Promise<BattleRecord> {
  const list = await readBattles(sagaId);
  const idx = list.findIndex((b) => b.id === battle.id);
  if (idx >= 0) list[idx] = battle;
  else list.push(battle);
  await writeBattles(sagaId, list);
  return battle;
}

export async function getBattle(sagaId: string, battleId: string): Promise<BattleRecord | null> {
  const list = await readBattles(sagaId);
  return list.find((b) => b.id === battleId) || null;
}
