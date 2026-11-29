import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * 架构守卫：依赖方向（2026-11-29）
 *
 * 为什么这条测试存在：
 * 2026-11-29 整理代码时，我是靠手工 grep 才发现「领域层向 UI 层借类型」——
 * `core/workspace-derive.ts` 和 `lib/character-filter.ts` 都 import 了
 * `@/components/workspace/types`。编译期不报错（`import type` 会被擦除），
 * 运行时也没症状，所以它能安静地活很久，直到有人想拆那一层才发现拆不掉。
 *
 * 这类问题**只有测试能守住**：lint 不管、tsc 不管、review 容易漏。
 *
 * 判据（可复用到任何前端项目）：
 *   依赖只能单向流动 —— 类型层 ← 领域层 ← UI 层。
 *   反过来就是「下层向上层伸手」，等于上层永远不能删、不能换。
 *
 * 注意：这里只查**导入路径**，不查运行时行为。
 * 已知例外写在下面 `KNOWN_EXCEPTIONS` 里，并且必须写理由；
 * 例外的存在本身也是文档——它说明「这里我们刻意违反了一次」。
 */

const SRC = path.resolve(__dirname, "..");

/** 递归收集某目录下的 .ts/.tsx 文件（跳过测试文件自身与生成代码） */
function collect(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "generated" || entry.name === "node_modules") continue;
      collect(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/** 取出一个文件里所有的 import/require 说明符 */
function specifiersOf(code: string): string[] {
  const out: string[] = [];
  // import ... from "x" / import "x"
  for (const m of code.matchAll(/(?:^|\n)\s*(?:import|export)[^;\n]*?from\s*["']([^"']+)["']/g)) {
    out.push(m[1]);
  }
  for (const m of code.matchAll(/(?:^|\n)\s*import\s*["']([^"']+)["']/g)) {
    out.push(m[1]);
  }
  return out;
}

interface Rule {
  /** 哪个目录不许向上伸手 */
  from: string;
  /** 禁止指向的路径前缀 */
  forbid: string[];
  /** 这条规则为什么成立 */
  why: string;
}

const RULES: Rule[] = [
  {
    from: "core",
    forbid: ["@/components/", "@/app/"],
    why: "core 是领域逻辑，必须能脱离 UI 单独跑（CLI / 服务端 / 测试）。认识 components 就再也拆不出去",
  },
  {
    from: "lib",
    forbid: ["@/components/", "@/app/"],
    why: "lib 是基础设施，被 core 与 UI 共用。它一旦引用 UI，core 就间接依赖了 UI",
  },
  {
    from: "components",
    forbid: ["@/app/"],
    why: "components 是被页面消费的；反过来引用页面会造成循环依赖，且组件无法复用",
  },
  {
    from: "types",
    forbid: ["@/core/", "@/lib/", "@/components/", "@/app/"],
    why: "types 是最底层纯类型层，必须零依赖。它一旦引用任何东西，就会变成新的耦合中心",
  },
];

/**
 * 已知例外：写在这里就等于「承认违反了一次，并且知道为什么」。
 * 加新条目必须同时写理由 —— 没有理由的例外会在下次整理时被清掉。
 */
const KNOWN_EXCEPTIONS: Array<{ file: string; spec: string; why: string }> = [
  // 目前为空：2026-11-29 整理后已全部清零。
  // 若将来出现，格式：{ file: "core/xxx.ts", spec: "@/components/yyy", why: "…" }
];

describe("架构守卫 · 依赖方向", () => {
  for (const rule of RULES) {
    it(`${rule.from}/ 不许向上依赖 ${rule.forbid.join(" 或 ")}`, () => {
      const files = collect(path.join(SRC, rule.from));
      const violations: string[] = [];

      for (const file of files) {
        const rel = path.relative(SRC, file).replace(/\\/g, "/");
        const code = fs.readFileSync(file, "utf8");
        for (const spec of specifiersOf(code)) {
          const hit = rule.forbid.some((f) => spec.startsWith(f));
          if (!hit) continue;
          const excused = KNOWN_EXCEPTIONS.some((e) => e.file === rel && spec.startsWith(e.spec));
          if (excused) continue;
          violations.push(`${rel}  →  ${spec}`);
        }
      }

      // 失败信息要能直接指导修复，不能只说 "expected [] to equal []"
      expect(
        violations,
        `依赖方向反了（${rule.why}）。\n不合法的导入：\n  ${violations.join("\n  ") || "（无）"}`,
      ).toEqual([]);
    });
  }

  it("types/ 目录保持零依赖（新增文件不许带 import）", () => {
    const files = collect(path.join(SRC, "types"));
    const dirty = files
      .map((f) => ({ rel: path.relative(SRC, f).replace(/\\/g, "/"), specs: specifiersOf(fs.readFileSync(f, "utf8")) }))
      .filter((x) => x.specs.length > 0)
      .map((x) => `${x.rel}  →  ${x.specs.join(", ")}`);
    expect(dirty, `纯类型层不许有 import（有依赖就不是纯类型层）：\n  ${dirty.join("\n  ") || "（无）"}`).toEqual([]);
  });
});
