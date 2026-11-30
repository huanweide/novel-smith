/**
 * launch-3001.mjs —— novel-smith 3001 的启动器（完全脱离控制台）
 *
 * 为什么不用 start-novel-server.cmd 的 `start` 开新窗口：
 *   那条路已经实测失败两次。日志末尾留一个 `^C`，任务 LastTaskResult=1。
 *   原因写在 start-novel-server.cmd 自己的注释里：用户身份的 ONLOGON 任务，
 *   父控制台收到 Ctrl+C 时会连坐杀掉子进程（0x8007042B PROCESS_ABORTED）。
 *   `start` 开的新窗口仍属于同一个 console group，躲不掉。
 *
 * 正确做法（跟天道书院 supervisor 同一套，已验证能活）：
 *   spawn(detached: true, stdio: 'ignore') + unref()
 *   → 子进程有自己的进程组，与父控制台彻底断开，父进程退出也不连带。
 *
 * 用法：node scripts/launch-3001.mjs
 * 由计划任务 NovelSmith-3001 调用（登录时），也可以手动跑。
 */

import { spawn } from 'node:child_process';
import { openSync, closeSync, mkdirSync, readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PORT = 3001;
const HOST = '127.0.0.1';
const NEXT_BIN = path.join(ROOT, 'node_modules', 'next', 'dist', 'bin', 'next');
const LOG = path.join(ROOT, 'server.log');
const ERRLOG = path.join(ROOT, 'data', 'serve-3001.err.log');
/**
 * 自己起的服务自己记得（2026-11-29）。
 *
 * 踩坑现场：build 完端口还监听，launch 看到「已在监听」就跳过 →
 * safe-build 报「服务已恢复」，其实跑的是**构建前的旧进程**，
 * 旧 HTML 引用的 chunk 已经被新构建覆盖 → 页面 500 / chunk 404。
 * 更糟的是旧进程是 Highest 权限起的，普通 taskkill 杀不掉，只能借计划任务。
 *
 * 所以：启动成功后把 pid 写在这里；下次启动前先读它、杀掉、等端口释放。
 * 只杀自己记过的 pid——端口若被别的程序占着，仍然跳过，不乱杀。
 */
const PIDFILE = path.join(ROOT, 'data', 'serve-3001.pid');

function probe(port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const s = new net.Socket();
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(timeoutMs);
    s.once('connect', () => finish(true));
    s.once('timeout', () => finish(false));
    s.once('error', () => finish(false));
    s.connect(port, HOST);
  });
}

const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

/** 杀掉上次记下的 pid；返回是否真的发出过终止信号 */
function killRecorded() {
  if (!existsSync(PIDFILE)) return false;
  const pid = Number(readFileSync(PIDFILE, 'utf8').trim());
  if (!pid) return false;
  try {
    process.kill(pid); // Windows 上是 TerminateProcess
    return true;
  } catch {
    return false;
  }
}

(async () => {
  if (await probe(PORT)) {
    const killed = killRecorded();
    if (!killed) {
      console.log(`[${stamp()}] ${PORT} 已被别的程序占用（没有本项目的 pid 记录），跳过启动`);
      process.exit(0);
    }
    // 等它真的让出端口（最多 6 秒）
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 300));
      if (!(await probe(PORT))) break;
    }
    if (await probe(PORT)) {
      console.log(`[${stamp()}] 旧进程没让出 ${PORT}（可能权限更高），需要手动结束后再启动`);
      process.exit(1);
    }
    console.log(`[${stamp()}] 已结束旧服务，准备用新构建重启`);
  }

  mkdirSync(path.join(ROOT, 'data'), { recursive: true });

  const outFd = openSync(LOG, 'a');
  const errFd = openSync(ERRLOG, 'a');

  const child = spawn(process.execPath, [NEXT_BIN, 'start', ROOT, '-p', String(PORT)], {
    cwd: ROOT,
    detached: true,          // 独立进程组
    stdio: ['ignore', outFd, errFd],
    windowsHide: true,
    env: { ...process.env }  // 显式传环境，避免空环境块导致 node 初始化异常
  });

  child.unref();             // 父进程退出不连带
  closeSync(outFd);
  closeSync(errFd);

  // 记下 pid：下次启动先按它杀（见 PIDFILE 注释里的踩坑）
  try { writeFileSync(PIDFILE, String(child.pid)); } catch { /* 写不了就退回"跳过"老路 */ }

  console.log(`[${stamp()}] 已拉起 next start，pid=${child.pid}`);

  // 等它真的开监听再退出（最多 30 秒），这样计划任务的结果码能反映真实状态
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (await probe(PORT)) {
      console.log(`[${stamp()}] ${PORT} 已就绪`);
      process.exit(0);
    }
  }

  console.error(`[${stamp()}] 30 秒内 ${PORT} 未就绪，去看 ${ERRLOG}`);
  try { unlinkSync(PIDFILE); } catch { /* 没有就算了 */ }
  process.exit(1);
})();
