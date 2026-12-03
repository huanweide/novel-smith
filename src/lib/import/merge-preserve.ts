/**
 * 导入合并保真（2026-12-03）
 *
 * AI 合并可能漏回字段、把旧卡有效信息写空，或用一句空话概括掉旧细节。
 * 这里不判断新内容真假，只守一条底线：**合并不能把已经落库的有效信息弄坏**。
 * 空值不覆盖旧值；旧文本较长而新文本把它砍掉一半以上时，保留旧文本并追加新内容。
 */
export function preserveExistingFields(
  existing: Record<string, unknown>,
  merged: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...merged };
  const isEmpty = (v: unknown): boolean =>
    v == null ||
    (typeof v === "string" && !v.trim()) ||
    (Array.isArray(v) && v.length === 0) ||
    (typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 0);

  for (const [key, oldVal] of Object.entries(existing)) {
    const newVal = out[key];
    if (isEmpty(newVal) && !isEmpty(oldVal)) {
      out[key] = oldVal;
      continue;
    }
    if (typeof oldVal === "string" && typeof newVal === "string") {
      const oldText = oldVal.trim();
      const newText = newVal.trim();
      if (oldText.length >= 40 && newText.length < oldText.length * 0.5 && !newText.includes(oldText)) {
        out[key] = newText ? `${oldText}\n\n【补充】\n${newText}` : oldText;
      }
    }
  }
  return out;
}
