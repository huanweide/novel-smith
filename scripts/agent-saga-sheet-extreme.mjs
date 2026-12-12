/**
 * 极端数据 · 角色卡排版压力测试（2026-11-27）
 *
 * 用户原话：
 *   「让一个人有 15 个亲人关系，大家族资料，战力第一，让他 UI 效果都很好、直观、
 *     好看、界面排版布局优秀。」
 *
 * 造一个人：裴钧，裴氏第七代家主，北境第一。
 * 15 条家族关系（12 个裴姓 + 3 个姻亲）、4 条亲密、3 条其余 = 22 条关系；
 * 8 项本事、9 件物品（含一件"杂物"、一件损坏）、2 章他自己的正文。
 *
 * 用法：
 *   "/c/Program Files/nodejs/node.exe" scripts/agent-saga-sheet-extreme.mjs
 *   SAGA=<id> 换游戏本；CLEAN=1 删掉这个人。
 */
import Database from "better-sqlite3";
import path from "node:path";

const SAGA = process.env.SAGA || "cmwteaig6000290slbl2vfmi4";
const NAME = "裴钧";
const db = new Database(path.join(process.cwd(), "data", "novelforge.db"));

const saga = db.prepare("SELECT id, title, characterSheets FROM GameSaga WHERE id = ?").get(SAGA);
if (!saga) throw new Error(`没有这个游戏本：${SAGA}`);
const sheets = JSON.parse(saga.characterSheets || "{}");

if (process.env.CLEAN === "1") {
  delete sheets[NAME];
  db.prepare("UPDATE GameSaga SET characterSheets = ?, updatedAt = ? WHERE id = ?").run(
    JSON.stringify(sheets),
    new Date().toISOString(),
    SAGA
  );
  console.log(`已删除 ${NAME}`);
  process.exit(0);
}

sheets[NAME] = {
  name: NAME,
  role: "家主",
  title: "镇北侯 · 裴氏第七代",
  age: "三十四",
  faction: "裴氏 · 镇北侯府",
  realm: "域界巅峰（北境第一，三次登天梯未败）",
  appearance:
    "身高八尺，左眉一道旧疤从眉骨断到颧骨。常年铁甲不离身，坐的时候不靠椅背。手指上有常年握刀磨出的厚茧，写字的姿势却极稳。",
  personality: "极稳，不解释。对家里人护短到不讲理，对外人不留余地。很少发火，发火时反而更慢。",
  speech: "话少，一句话只留一半。叫晚辈只叫排行不叫名字（「三郎，过来」），从不喊人全名。",
  background:
    "裴氏自北境立族，到他这一代共四房十九口，三代人只做一件事：守桥。他十七岁那年北仓失火，父亲与长兄一夜俱亡，他从军中的一名校尉被推上家主之位；" +
    "此后十七年，他把四个弟弟送进边军、把两个妹妹嫁进三部、把族里三十七个旁支归到一个账本上，才换来北境人一句「裴家还在」。他手上那把刀是父亲的，刀鞘上的裂痕一直没修——" +
    "他说修了就忘了是谁的。府里西堂至今挂着一幅烧焦的旧匾，字只剩半个。",
  abilities: [
    "断岳九式（近战 +25）",
    "铁甲不卸（防御 +18，昼夜不脱）",
    "裴氏家法（族内检定 +20）",
    "识人（察言观色 +12）",
    "马战（骑战 +15）",
    "镇北令（一次调动边军十二骑）",
    "冷眼（威慑 +10，先手压制）",
    "夜眼（夜战无减值）",
  ],
  status: {
    hp: 96,
    spirit: 71,
    injury: "右肋旧裂，逢阴雨作痛",
    mood: "压着火",
    location: "镇北侯府 · 西堂",
  },
  relations: [
    { name: "裴老太君", relation: "祖母", level: 40, kind: "kin" },
    { name: "裴承宗", relation: "父亲（已殁）", level: 32, kind: "kin" },
    { name: "李氏", relation: "母亲", level: 30, kind: "kin" },
    { name: "徐氏", relation: "妻子", level: 38, kind: "kin" },
    { name: "裴锦", relation: "长兄（三年前殁于北仓）", level: 26, kind: "kin" },
    { name: "裴铖", relation: "三弟", level: 22, kind: "kin" },
    { name: "裴银屏", relation: "二姐", level: 18, kind: "kin" },
    { name: "裴七", relation: "幼弟", level: 15, kind: "kin" },
    { name: "裴知微", relation: "长子", level: 28, kind: "kin" },
    { name: "裴知白", relation: "次女", level: 24, kind: "kin" },
    { name: "裴铉", relation: "叔父", level: 12, kind: "kin" },
    { name: "崔氏", relation: "婶母", level: 8, kind: "kin" },
    { name: "裴知远", relation: "侄", level: 10, kind: "kin" },
    { name: "裴阿鸾", relation: "侄女", level: 6, kind: "kin" },
    { name: "裴知礼", relation: "族侄（旁支过继）", level: 4, kind: "kin" },
    { name: "陈伯", relation: "老仆", level: 30, kind: "close" },
    { name: "韩璧", relation: "副将", level: 24, kind: "close" },
    { name: "沈砚", relation: "幕僚", level: 20, kind: "close" },
    { name: "秦照", relation: "义弟", level: 26, kind: "close" },
    { name: "郑敏", relation: "朝廷使者", level: -6, kind: "other" },
    { name: "雷九", relation: "漕帮舵主", level: -12, kind: "other" },
    { name: "苏问渠", relation: "天机阁账房", level: 2, kind: "other" },
  ],
  notes: "族里账本在徐氏手上；三弟不服，先别让他碰兵符。",
  pursuit: {
    what: "查清三年前北仓那把火是谁放的",
    step: 2,
    of: 5,
    since: 2,
    place: "镇北侯府",
    yield: { name: "一封烧剩半截的信", category: "quest", note: "边角有官印" },
  },
  deeds: [
    { round: 2, text: "把三弟的兵符收了，没惊动老太君" },
    { round: 3, text: "在西堂见了漕帮雷九的人，一句话没说到头" },
    { round: 4, text: "让陈伯去查三年前北仓的守夜名册" },
  ],
  chapters: [
    {
      title: "西堂夜话",
      round: 3,
      text:
        "西堂的灯点到三更还没灭。裴钧把名册摊在膝上，一页一页地翻，翻到第七页停住。\n" +
        "陈伯站在门边不敢出声。他抬头看了一眼：「三年前北仓的守夜，是铖儿当值。」\n" +
        "陈伯的喉结动了一下。裴钧把名册合上，压在镇北令下面，没有再问。",
    },
    {
      title: "收符",
      round: 4,
      text:
        "裴铖进门的时候还带着酒气。裴钧没让他坐，只把兵符推到桌子中间。\n" +
        "「三弟，这个先放我这儿。」\n" +
        "裴铖盯着那块铜，半天笑了一下：「大哥是疑我。」裴钧没接这句话，转头去看窗外的雪。雪下得很密，落在院里的石狮子上不化。",
    },
  ],
  isPlayer: false,
  live: true,
  avatarVersion: 0,
};

db.prepare("UPDATE GameSaga SET characterSheets = ?, updatedAt = ? WHERE id = ?").run(
  JSON.stringify(sheets),
  new Date().toISOString(),
  SAGA
);

// 物品：进这个人名下（owner），面板按 owner 过滤出他的个人背包
const sess = db
  .prepare("SELECT id FROM GameSession WHERE sagaId = ? ORDER BY updatedAt DESC LIMIT 1")
  .get(SAGA);
if (sess) {
  const st = db
    .prepare("SELECT id, items FROM GameState WHERE sessionId = ? ORDER BY round DESC LIMIT 1")
    .get(sess.id);
  if (st) {
    const items = JSON.parse(st.items || "[]").filter((i) => i.owner !== NAME);
    items.push(
      { name: "断岳刀", quantity: 1, category: "equipment", source: "父亲的刀，鞘上有裂", acquiredRound: 1, owner: NAME },
      { name: "铁甲", quantity: 1, category: "equipment", source: "甲片换了三次，甲身没换", acquiredRound: 1, owner: NAME },
      { name: "镇北令", quantity: 1, category: "quest", source: "可调边军十二骑，用一次少一次", acquiredRound: 1, owner: NAME },
      { name: "烧剩半截的信", quantity: 1, category: "quest", source: "北仓火场拾得，边角有官印", acquiredRound: 4, owner: NAME },
      { name: "金疮药", quantity: 3, category: "consumable", source: "右肋旧裂用", acquiredRound: 3, owner: NAME },
      { name: "安神香", quantity: 2, category: "consumable", source: "老太君房里拿的", acquiredRound: 2, owner: NAME },
      { name: "碎银", quantity: 47, category: "currency", source: "府里月例", acquiredRound: 1, owner: NAME },
      { name: "北仓守夜名册", quantity: 1, category: "material", source: "纸边被烟熏黄", acquiredRound: 4, owner: NAME },
      { name: "旧匾残字", quantity: 1, category: "other", source: "西堂烧焦那幅旧匾的一块", acquiredRound: 1, owner: NAME },
      { name: "裴铖的兵符", quantity: 1, category: "quest", source: "收了，压在名册下面", acquiredRound: 4, owner: NAME, damaged: true }
    );
    db.prepare("UPDATE GameState SET items = ? WHERE id = ?").run(JSON.stringify(items), st.id);
    console.log(`物品已写入会话 ${sess.id} 第 ${st.round} 轮：${items.filter((i) => i.owner === NAME).length} 件`);
  }
}

console.log(`已注入 ${NAME}：关系 ${sheets[NAME].relations.length} 条 / 本事 ${sheets[NAME].abilities.length} 项 / 正文 ${sheets[NAME].chapters.length} 章`);
console.log(`游戏本：${saga.title}（${SAGA}）`);
