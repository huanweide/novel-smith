"use client";

/**
 * AttributeLayersPanel —— 五层属性（2026-11-25，2026-11-26 改并排）
 *
 * 抄《鬼谷八荒》"按影响什么决策分层"的骨架，不抄修仙名词：
 * 生存基线 / 行动能力 / 本事门槛 / 资源探索 / 立场倾向。
 * 一个字段都不新增——只是把散在各页的已有档案按决策影响归位。
 *
 * 2026-11-26 用户："学鬼谷的属性分栏，一眼看全"。
 * 此前是手风琴（一次只开一层），一屏看不到别的层；现在改成**并排卡片**，
 * 五层同时铺开、每层最多列 3 条（点卡片看全部），像鬼谷的个人/战斗/资质几栏。
 */
import { useState } from "react";
import { buildAttributeLayers, type AttributeInputs, type LayerKey } from "@/core/game/attribute-layers";

const LAYER_MARK: Record<LayerKey, string> = {
  survival: "一", agency: "二", craft: "三", resource: "四", stance: "五",
};

/** 每张卡默认露几条；展开后全看 */
const PREVIEW = 3;

export function AttributeLayersPanel({ inputs }: { inputs: AttributeInputs }) {
  const layers = buildAttributeLayers(inputs);
  const [expanded, setExpanded] = useState<LayerKey | null>(null);

  // 五层全空（新卡还没填）：与其铺五个空框，不如给一句能马上做的事
  const allEmpty = layers.every((l) => l.lines.length === 0);
  if (allEmpty) {
    return (
      <div className="al-panel">
        <div className="al-title">
          <span>五层属性</span>
          <em>按「影响什么决策」分层 · 不是一堆散数字</em>
        </div>
        <p className="al-blank">
          这五层都要靠档案填。点「底细」页的<b>一键填充档案</b>，AI 会按正文里关于他的原话补全身份、性情与本事。
        </p>
      </div>
    );
  }

  return (
    <div className="al-panel">
      <div className="al-title">
        <span>五层属性</span>
        <em>按「影响什么决策」分层 · 不是一堆散数字</em>
      </div>
      <div className="al-grid">
        {layers.map((layer) => {
          const risk = layer.lines.some((l) => l.warning);
          const open = expanded === layer.key;
          const shown = open ? layer.lines : layer.lines.slice(0, PREVIEW);
          const rest = layer.lines.length - shown.length;
          return (
            <div key={layer.key} className={`al-card${risk ? " risk" : ""}${open ? " open" : ""}`}>
              <div className="al-card-h">
                <span className="al-mark">{LAYER_MARK[layer.key]}</span>
                <b>{layer.name}</b>
                <span className="al-count">{layer.lines.length || "—"}</span>
              </div>
              <em className="al-affects" title={layer.affects}>{layer.affects}</em>
              {layer.lines.length > 0 ? (
                <>
                  <ul className="al-lines">
                    {shown.map((l, i) => (
                      <li key={i} className={l.warning ? "warn" : ""}>
                        {l.label && <em>{l.label}</em>}
                        <span>{l.value}</span>
                        {l.warning && <small>{l.warning}</small>}
                      </li>
                    ))}
                  </ul>
                  {(rest > 0 || open) && (
                    <button className="al-more" onClick={() => setExpanded(open ? null : layer.key)}>
                      {open ? "收起" : `还有 ${rest} 条`}
                    </button>
                  )}
                </>
              ) : (
                <p className="al-empty">{layer.empty}</p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
