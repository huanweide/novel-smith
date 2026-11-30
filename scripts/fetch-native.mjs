/**
 * 取 better-sqlite3 的预编译二进制（取代 `npx prebuild-install`）。
 *
 * 为什么不用 prebuild-install（v3.2.0 实测，这是第 N 次踩）：
 *   它会去 github.com/releases 下载，国内直接 `getaddrinfo ENOTFOUND github.com`。
 *   .npmrc 里配的 `better_sqlite3_binary_host` 它不认（那是 node-pre-gyp 的键名），
 *   于是**下载失败后静默退回到 build/Release 里的旧文件并 exit 0** ——
 *   dist 尾部那句 `rebuild:node` 看着「恢复好了」，实际把好好的 node-v137
 *   换成了 electron 的 ABI，下次 `npm test` 全线 ERR_DLOPEN_FAILED。
 *   失败不报错、还把环境弄坏，这是最坏的一种工具行为。
 *
 * 现在：直接从 npmmirror 的目录结构取文件、校验体积、解压覆盖，失败就非零退出。
 *
 * 用法：
 *   node scripts/fetch-native.mjs node      # 本机 Node（process.versions.modules）
 *   node scripts/fetch-native.mjs electron  # Electron（按 electron-builder.yml 的版本查 ABI）
 *   node scripts/fetch-native.mjs node --abi=137   # 指定 ABI
 *
 * 为什么需要 --abi：`npm run dist` 尾部要「恢复到开发环境的 ABI」，但 npm 脚本里的
 * `node` 是 PATH 上那个——本机 bash 的 node 是 v22（ABI 127），而开发/测试用的是
 * C:\Program Files\nodejs\node.exe（v24，ABI 137）。不指定就会把环境恢复成 v22 的 ABI，
 * 下次 `npm test` 全线 ERR_DLOPEN_FAILED。所以 dist 里显式写 --abi。
 * 换 Node 大版本时记得同步改 package.json 的 dist 脚本（Node 24 = 137）。
 */
import { readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const HOST = "https://registry.npmmirror.com/-/binary/better-sqlite3";
const PKG = "node_modules/better-sqlite3/package.json";

/**
 * Electron 主版本 → NODE_MODULE_VERSION。
 * 只列本项目用得到的；查不到就要求显式补，不猜——猜错的表现是打包出来的
 * 应用能装能开、一读数据库就 ERR_DLOPEN_FAILED，最难排查的那类。
 * 依据：Electron 37 的 node ABI = 136（v3.1.162 起这套打包链一直用这个值）。
 */
const ELECTRON_ABI = {
  33: 130,
  34: 132,
  35: 133,
  36: 135,
  37: 136,
};

const want = (process.argv[2] || "").trim();
if (want !== "node" && want !== "electron") {
  console.error("[native] 用法：node scripts/fetch-native.mjs <node|electron>");
  process.exit(2);
}

const pkg = JSON.parse(readFileSync(PKG, "utf8"));
const version = pkg.version;
if (!version) {
  console.error(`[native] 读不到 better-sqlite3 版本：${PKG}`);
  process.exit(1);
}

let abi;
if (want === "node") {
  const explicit = (process.argv.find((a) => a.startsWith("--abi=")) || "").slice("--abi=".length);
  abi = explicit || process.versions.modules;
  if (!/^\d+$/.test(String(abi))) {
    console.error(`[native] ABI 不合法：${abi}`);
    process.exit(1);
  }
} else {
  const yml = readFileSync("electron-builder.yml", "utf8");
  const m = yml.match(/^\s*electronVersion:\s*(\d+)\./m);
  if (!m) {
    console.error("[native] electron-builder.yml 里没找到 electronVersion");
    process.exit(1);
  }
  abi = ELECTRON_ABI[Number(m[1])];
  if (!abi) {
    console.error(
      `[native] Electron ${m[1]} 的 ABI 未知。请在 scripts/fetch-native.mjs 的 ELECTRON_ABI 表里补一行，不要猜。`,
    );
    process.exit(1);
  }
}

const file = `better-sqlite3-v${version}-${want}-v${abi}-win32-x64.tar.gz`;
const url = `${HOST}/v${version}/${file}`;
const tmp = join(tmpdir(), file);

console.log(`[native] ${want} ABI=${abi} ← ${url}`);
const res = await fetch(url, { redirect: "follow" });
if (!res.ok) {
  console.error(`[native] 下载失败 HTTP ${res.status}`);
  process.exit(1);
}
const buf = Buffer.from(await res.arrayBuffer());
// 1MB 上下；小于 200KB 基本是把重定向页/错误页存下来了
if (buf.length < 200 * 1024) {
  console.error(`[native] 下载内容可疑（${buf.length} 字节），拒绝解压`);
  process.exit(1);
}
writeFileSync(tmp, buf);

const target = "node_modules/better-sqlite3/build/Release/better_sqlite3.node";
const before = existsSync(target) ? readFileSync(target).length : 0;

/**
 * 解压用 Windows 自带的 bsdtar（System32），不用 PATH 里的 `tar`。
 * node 进程的 PATH 是 Windows 的，没有 git bash 的 /bin ——
 * 直接 execFileSync("tar") 在这台机器上会 ENOENT，而且报错信息只有 pid/stdout/stderr 三个 null。
 */
const TAR = "C:\\Windows\\System32\\tar.exe";
if (!existsSync(TAR)) {
  console.error(`[native] 找不到 ${TAR}（Windows 10 1803+ 自带，缺了请手动解压 ${url}）`);
  process.exit(1);
}
execFileSync(TAR, ["-xzf", tmp, "-C", "node_modules/better-sqlite3"], { stdio: "inherit" });
rmSync(tmp, { force: true });

const after = readFileSync(target).length;
console.log(`[native] 已写入 ${target}（${before} → ${after} 字节）`);
