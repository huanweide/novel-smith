/**
 * 章纲只读验证（2026-11-30）。
 *
 * 验三件事：
 *   ① 模型会不会按「只输出摘要」的格式写（爱加小标题、爱分点，都会被打断）；
 *   ② 它会不会把「表里记不下的」也写进去（这是章纲存在的唯一理由）；
 *   ③ 写出来的长度是不是 150–300 字的量级。
 *
 * **只读**：不写数据库。跑完即弃。
 *
 * 用法：node_modules/.bin/tsx scripts/verify-digest.ts
 */
import { getEffectiveConfig, createLLMClient } from "../src/core/llm/client";
import { buildDigestPrompt, cleanDigest, digestMemorySection } from "../src/core/game/narrative/digest";

const content = `火光烧了整夜。

天亮时，渡口只剩焦木，河面上漂着一层黑灰。上岸的人蹲在灰里翻，翻出一只烧变形的铜锁，看了很久，又放回去。

沈观澜站在坡上，刀还在鞘里。他本来是来杀人的。

"往后我姓陈。"他对身后那个一直没说话的人说。

那人没应。半晌才问："你埋了？"
"埋了。"

渡口边的茶棚没塌，只是没人敢进去。掌柜的把桌椅都搬到门外太阳底下，像是怕屋里也烧起来。有人问他昨晚看见什么，他说没看见，说完又补一句："这地方往后没人敢来了。"

当天下午，官府的人到了，只在灰里插了面旗就走了。没人收尸——也找不着尸。

入夜，两个人往南走。走了约莫三里，他回头看了一眼，那个方向已经没有火光了。`;

async function main() {
  const config = await getEffectiveConfig();
  const client = createLLMClient(config) as any;
  console.log("=== 模型 ===", config.writerModel);
  console.log("=== 正文长度 ===", content.length, "字");

  const t0 = Date.now();
  const answer = await client.chat({
    model: config.writerModel,
    messages: [
      { role: "system", content: buildDigestPrompt({ index: 2, title: "刀在雨里", content }) },
      { role: "user", content: "写这一章的章纲。" },
    ],
    temperature: 0.3,
    maxTokens: 800,
    role: "writer",
  });
  const raw = typeof answer?.content === "string" ? answer.content : "";
  console.log(`\n=== 原始输出（${Date.now() - t0}ms）===`);
  console.log(raw.trim());

  const digest = cleanDigest(raw);
  console.log(`\n=== 清理后（${digest.length} 字）===`);
  console.log(digest);

  console.log("\n=== 它会怎么进下一章提示词 ===");
  console.log(
    digestMemorySection([
      { index: 2, title: "刀在雨里", digest },
    ]).slice(0, 700)
  );

  process.exit(0);
}

main().catch((e) => {
  console.error("验证失败：", e);
  process.exit(1);
});
