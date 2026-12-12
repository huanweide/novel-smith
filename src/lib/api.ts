/**
 * Novel Smith · API 响应统一封装
 * 全站 API 路由的错误/成功返回统一结构，避免前端 {error} 与 {ok} 混用导致的解析不一致。
 * 用法：
 *   return jsonFail("预设不存在", 404);
 *   return jsonOk({ id });
 *
 * 与 `@/lib/api-error` 的分工（2026-11-29 改名后不再撞名）：
 *   · `jsonFail(msg, status, code)` —— **你已知错在哪**，自己写一句用户能懂的话；
 *   · `jsonError(err)`             —— **你只捕获到一个异常**，交给它去分类翻译
 *                                      （Prisma 错误码 / 网络 / LLM 未配 Key 都会变成人话）。
 * 原先两者都叫 jsonError：TS 能挡住传错参，但读代码要先回 import 才知道是哪个。
 */

import { NextResponse } from "next/server";

export interface ApiErrorBody {
  error: string;
  code?: string;
}

/** 显式业务失败：{ error, code? } + HTTP 状态。**不要**拿它接异常，异常用 jsonError */
export function jsonFail(message: string, status = 500, code?: string): NextResponse {
  const body: ApiErrorBody = code ? { error: message, code } : { error: message };
  return NextResponse.json(body, { status });
}

/** 统一成功响应 */
export function jsonOk<T>(data: T, status = 200): NextResponse {
  return NextResponse.json(data, { status });
}
