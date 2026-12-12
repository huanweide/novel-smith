/**
 * 战斗 / 切磋模块的数据形状（2026-12-05）。
 *
 * 它只是把正文里的战斗推演单独封装成一个好看、可回看的模块：
 * 内部仍是一轮一轮的 LLM 推演，不是数值游戏。
 * 记录按游戏本存到 data/battles/<sagaId>.json，跨章保留，不占正文。
 */

export type BattleSide = "left" | "right";

export interface BattleMove {
  actor: string;
  side: BattleSide;
  /** 招式 / 物品 / 武器 / 临时动作 */
  move: string;
  moveType?: "skill" | "item" | "weapon" | "other";
  /** 这一招在正文里的动作描写 */
  text: string;
  /** 对对方造成的体力伤害（0 = 没打中/非伤害） */
  damage?: number;
  /** 这一招的档位：驱动舞台特效的强度与方向（2026-12-05） */
  tier?: "critical_success" | "success" | "partial" | "fail" | "critical_fail";
  /** 自身状态变化：吸血 / 越战越勇 / 领域等 */
  effect?: string;
}

export interface BattleRound {
  index: number;
  moves: BattleMove[];
  /** 双方这一轮交锋的叙事正文 */
  narration: string;
  /** 意外、旁观者反应、新突袭者等 */
  events?: string[];
}

export interface BattleNewcomer {
  name: string;
  side: BattleSide;
  reason?: string;
}

export interface BattleRecord {
  id: string;
  sagaId: string;
  title: string;
  mode: "battle" | "spar";
  /** 参与者的角色名（头像按名字取角色卡） */
  left: string[];
  right: string[];
  /** 当前体力（0-100），key = 角色名 */
  hp: Record<string, number>;
  maxHp: Record<string, number>;
  rounds: BattleRound[];
  status: "active" | "finished" | "exited";
  result?: string;
  /** 系统结算出的优势方；收手/言和为 draw。旧记录可能没有，展示时按 result 兼容推断。 */
  outcome?: "left" | "right" | "draw";
  /**
   * 触发这一场的正文轮次（2026-12-05 用户令）：
   * 战斗卡必须跟在那一段正文后面，而不是全堆在正文末尾。
   */
  triggerRound?: number;
  /**
   * 触发时的会话（2026-12-06 QA）：章号每章从 1 重新计数。
   * 战录回写正文时必须按 sessionId 定位，否则跨章后可能写进另一章的同轮次。
   * 旧记录没有该字段，只能回退到“该游戏本最新的同轮状态”。
   */
  sessionId?: string;
  createdAt: number;
  updatedAt: number;
}
