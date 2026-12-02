/**
 * R6 兜底断言：打包产物版本号必须与 package.json 一致。
 *
 * 背景：electron-builder 用 artifactName `NovelSmith-${version}.${ext}` 自动注入版本，
 * 正常情况下不会漂移；但为防止「bump 版本号却忘改 package.json / 改错处」导致
 * 发布出一个文件名版本与实际不符的包，在 dist 末尾加一道外部判据门禁。
 *
 * 判据（Oracle Gate，纯文件检查，不靠自判）：
 *   1) release/ 下必须存在 nsis 安装包（-setup.exe）——自动更新主链路，
 *      electron-updater 的 latest.yml 只服务安装版。
 *   2) release/ 下必须存在便携 zip（-portable.zip）——2026-12-02 用户令：
 *      解压即用的免安装版，与安装版并存发布。
 *   3) 每个产物文件名必须包含 package.json.version
 *   4) 必须存在 latest.yml（electron-updater 的版本清单），且 path 指向安装版而非 zip
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const cwd = process.cwd();
let version;
try {
  version = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")).version;
} catch (e) {
  console.error("[check-dist-version] 无法读取 package.json version：", e.message);
  process.exit(1);
}

const releaseDir = join(cwd, "release");
if (!existsSync(releaseDir)) {
  console.error(`[check-dist-version] release/ 目录不存在，dist 似乎未产出任何包（version=${version}）`);
  process.exit(1);
}

const files = readdirSync(releaseDir);
// 双产物（2026-12-02 起）：setup.exe（自动更新主链路）+ NovelSmith-<版本>.zip（解压即用，不自动更新）。
// zip 文件名沿用 win.artifactName（zip target 无独立配置节）。
const installers = files.filter((f) => /^NovelSmith-.*-setup\.exe$/i.test(f));
const portableZips = files.filter((f) => /^NovelSmith-.*\.zip$/i.test(f));
const latestYml = files.filter((f) => /^latest.*\.yml$/i.test(f));

const errors = [];
if (installers.length === 0) {
  errors.push(`未找到 nsis 安装包（期望 NovelSmith-<version>-setup.exe），release 内容：${files.join(", ")}`);
}
if (portableZips.length === 0) {
  errors.push(`未找到便携 zip（期望 NovelSmith-<version>.zip），release 内容：${files.join(", ")}`);
}
if (portableZips.length > 0 && !portableZips.some((f) => f.includes(version))) {
  errors.push(`release/ 的便携 zip 都不含当前版本 v${version}（现有：${portableZips.join(", ")}），可能版本漂移`);
}
// 判据只认「本次版本」：必须存在一个含当前版本的安装包。
// 历史版本的安装包（本地 release/ 常留着上几个版本的产物）不算漂移——那是残留，
// 只提示不影响门禁；否则本地 dist 只要有旧包就必挂（CI 干净环境才碰不到）。
const matched = installers.filter((f) => f.includes(version));
const staleInstallers = installers.filter((f) => !f.includes(version));
if (installers.length > 0 && matched.length === 0) {
  errors.push(`release/ 下没有任何含当前版本 v${version} 的安装包（现有：${installers.join(", ")}），可能版本漂移`);
}
if (staleInstallers.length > 0) {
  console.warn("[check-dist-version] 注意：release/ 里有历史版本安装包（不影响门禁，但禁止上传）：");
  console.warn("  " + staleInstallers.join(", "));
}
if (latestYml.length === 0) {
  errors.push("未生成 latest.yml（自动更新版本清单缺失）");
} else {
  // latest.yml 的更新地址必须指向安装版——若被 zip 抢占，安装版用户的自动更新会下载到
  // 便携 zip 并解压失败（zip 没有安装目录，electron-updater 无法处理）。
  const ymlText = readFileSync(join(releaseDir, latestYml[0]), "utf8");
  const pathMatch = ymlText.match(/^path:\s*(.+)$/m);
  const path_ = pathMatch ? pathMatch[1].trim() : "";
  if (!/-setup\.exe$/i.test(path_)) {
    errors.push(`latest.yml 的 path 没指向安装版（现为 "${path_}"，自动更新会被 zip 抢占）`);
  }
}

if (errors.length > 0) {
  console.error("[check-dist-version] FAIL（版本一致性断言未通过）：");
  for (const e of errors) console.error("  - " + e);
  process.exit(1);
}

console.log(
  `[check-dist-version] OK：version=v${version}，安装包 ${matched.length} 个，便携 zip ${portableZips.length} 个，latest.yml 指向安装版`,
);
console.log("  安装包：" + matched.join(", "));
console.log("  便携 zip：" + portableZips.join(", "));
if (portableZips.length > 0) {
  console.log("  提醒：便携 zip 收不到自动更新，上传 Release 时需在说明里注明「更新请重新下载」");
}
process.exit(0);
