"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { Icon, type IconName } from "@/components/ui/icons";
import { ThemeToggle, THEMES, applyTheme, type ThemeId } from "@/components/ui/ThemeToggle";
import { Switch } from "@/components/ui/switch";
import { loadCustomBannedWords, saveCustomBannedWords, DEFAULT_BANNED_WORDS } from "@/lib/banned-words";
import { gameAudio, MUSIC_CATEGORIES, MUSIC_SONGS, type BgmLoopMode } from "@/components/game/saga/game-audio";
import { useShortcutHelp } from "@/components/ShortcutProvider";

interface ProviderDef {
  key: string;
  name: string;
  defaultModel: string;
  desc: string;
  defaultBaseUrl?: string;
}

const PROVIDERS: ProviderDef[] = [
  { key: "siliconflow", name: "硅基流动 (SiliconFlow)", defaultModel: "deepseek-ai/DeepSeek-V4-Flash", desc: "国产，便宜，DeepSeek V4 全系" },
  { key: "deepseek", name: "DeepSeek 官方", defaultModel: "deepseek-v4-flash", desc: "DeepSeek 官方 API，兼容 OpenAI 格式" },
  { key: "openai", name: "OpenAI", defaultModel: "gpt-4o", desc: "GPT-4o / GPT-4.1 系列" },
  { key: "groq", name: "Groq", defaultModel: "llama-3.3-70b-versatile", desc: "极速推理，开源模型" },
  { key: "local", name: "本地推理 (Ollama)", defaultModel: "", desc: "本机 GPU 跑模型，零 API 费用，需先装 Ollama", defaultBaseUrl: "http://localhost:11434/v1" },
  { key: "custom", name: "自定义 (OpenAI 兼容)", defaultModel: "", desc: "任何兼容 OpenAI API 的服务" },
];

function SectionHeader({ icon, children }: { icon: IconName; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2.5 mb-3">
      <span className="settings-badge"><Icon name={icon} size={15} /></span>
      <label className="text-sm font-semibold text-[var(--nv-text-secondary)]">{children}</label>
    </div>
  );
}

export default function SettingsPage() {
  const [provider, setProvider] = useState("deepseek");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [hasExistingKey, setHasExistingKey] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [agentOperate, setAgentOperate] = useState(() => {
    try { return localStorage.getItem("nf-agent-mode") !== "readonly"; } catch { return true; }
  });
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; error?: string } | null>(null);
  const [statusMsg, setStatusMsg] = useState("");
  const [statusType, setStatusType] = useState<"success" | "error" | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [disableThinking, setDisableThinking] = useState(false);
  // 流式输出开关：开=逐字上屏；关=一次性出文（生成中转圈，完成后整章出现）
  const [streaming, setStreaming] = useState(true);
  // 生成后分析汇报方式：silent=右下角小窗（默认）/ auto=自动采纳 / panel=正文下方完整面板
  const [postGenMode, setPostGenMode] = useState<"silent" | "auto" | "panel">("silent");
  const changePostGenMode = (v: "silent" | "auto" | "panel") => {
    setPostGenMode(v);
    try { localStorage.setItem("nf-postgen-mode", v); } catch { /* localStorage 不可用时仅本次生效 */ }
  };
  // 分工模型（参考 Pagekin）：写稿/审稿/摘要各自可指定模型，留空=跟随上面的默认模型
  const [writerModel, setWriterModel] = useState("");
  const [reviewerModel, setReviewerModel] = useState("");
  const [summarizeModel, setSummarizeModel] = useState("");
  // 库中已生效的模型值（与输入框编辑态分离）：芯片高亮与「已生效」反馈以此为准
  const [savedModels, setSavedModels] = useState({ llmModel: "", writerModel: "", reviewerModel: "", summarizeModel: "" });
  const [modelSaveMsg, setModelSaveMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // 生图（角色卡头像 AI 生成，2026-11-14）：服务与文本 LLM 分开配置；Key 留空=跟随文本 Key
  const [imageBaseUrl, setImageBaseUrl] = useState("");
  const [imageApiKey, setImageApiKey] = useState("");
  const [imageModel, setImageModel] = useState("");
  /** 新角色自动画头像（2026-11-29 用户定默认开）：与生图模型同一栏，关掉＝只手动画 */
  const [autoAvatar, setAutoAvatar] = useState(true);
  /** 地图地点场景图（2026-12-02）：全屏地图上画地点图；关掉＝地图只显名字块 */
  const [placeImage, setPlaceImage] = useState(true);
  /** 自动生图按类开关（默认关）：正文里那类东西冒出来就按档案自动画 */
  const [autoPlaceImage, setAutoPlaceImage] = useState(false);
  const [autoItemImage, setAutoItemImage] = useState(false);
  /** 主题画廊当前项（客户端挂载后从 <html> class 读，SSR 阶段为 null 不渲染选中态） */
  const [currentTheme, setCurrentTheme] = useState<ThemeId | null>(null);
  useEffect(() => {
    const m = document.documentElement.className.match(/theme-[a-z]+/);
    if (m) setCurrentTheme(m[0] as ThemeId);
  }, []);
  useEffect(() => {
    try {
      const v = localStorage.getItem("nf-postgen-mode");
      if (v === "auto" || v === "panel" || v === "silent") setPostGenMode(v);
    } catch { /* ignore */ }
  }, []);
  // 声音（2026-12-08）：BGM 与交互音效完全独立开关 / 音量 / 分类循环或单曲循环
  const [bgmOn, setBgmOn] = useState(true);
  const [sfxOn, setSfxOn] = useState(true);
  const [bgmVolume, setBgmVolume] = useState(0.32);
  const [sfxVolume, setSfxVolume] = useState(0.38);
  const [bgmTrack, setBgmTrack] = useState("wuxia-moon");
  const [bgmLoop, setBgmLoop] = useState<BgmLoopMode>("category");
  useEffect(() => {
    const sync = () => {
      setBgmOn(!gameAudio.getBgmMuted());
      setSfxOn(!gameAudio.getSfxMuted());
      setBgmVolume(gameAudio.getBgmVolume());
      setSfxVolume(gameAudio.getSfxVolume());
      setBgmTrack(gameAudio.getTrackChoice());
      setBgmLoop(gameAudio.getLoopMode());
    };
    sync();
    return gameAudio.subscribe(sync);
  }, []);
  const changeBgmOn = (v: boolean) => {
    setBgmOn(v);
    gameAudio.setBgmMuted(!v);
  };
  const changeSfxOn = (v: boolean) => {
    setSfxOn(v);
    gameAudio.setSfxMuted(!v);
  };
  const changeBgmVolume = (v: number) => {
    setBgmVolume(v);
    gameAudio.setBgmVolume(v);
  };
  const changeSfxVolume = (v: number) => {
    setSfxVolume(v);
    gameAudio.setSfxVolume(v);
  };
  const changeBgmTrack = (id: string) => {
    setBgmTrack(id);
    gameAudio.setTrackChoice(id);
  };
  const changeBgmLoop = (mode: BgmLoopMode) => {
    setBgmLoop(mode);
    gameAudio.setLoopMode(mode);
  };
  // FE-N7 违禁词自定义词库
  const [bannedWords, setBannedWords] = useState("");
  const [bannedSaved, setBannedSaved] = useState(false);
  const { openHelp: openShortcutHelp, list: listShortcuts } = useShortcutHelp();

  // 检查更新（委托主进程 electron-updater）
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateMsg, setUpdateMsg] = useState("");
  const [updateType, setUpdateType] = useState<"success" | "error" | "info" | null>(null);

  async function handleCheckUpdate() {
    setCheckingUpdate(true);
    setUpdateMsg("正在检查更新…");
    setUpdateType("info");
    try {
      const res = await fetch("/api/system/check-update", { method: "POST" });
      const data = await res.json();
      if (data.status === "available") {
        setUpdateMsg(`发现新版本 v${data.version}，正在后台下载，将在你退出或重启应用时自动安装。`);
        setUpdateType("info");
      } else if (data.status === "not-available") {
        setUpdateMsg("当前已是最新版本。");
        setUpdateType("success");
      } else if (data.status === "unavailable") {
        setUpdateMsg("当前版本未启用自动更新模块，请前往官网下载最新版。");
        setUpdateType("error");
      } else if (data.status === "timeout") {
        setUpdateMsg("检查更新超时，请稍后重试。");
        setUpdateType("error");
      } else {
        setUpdateMsg("检查更新失败：" + (data.message || "未知错误"));
        setUpdateType("error");
      }
    } catch (e: any) {
      setUpdateMsg("检查更新请求失败：" + (e?.message || e));
      setUpdateType("error");
    } finally {
      setCheckingUpdate(false);
    }
  }

  useEffect(() => {
    loadSettings();
  }, []);

  useEffect(() => {
    try {
      setBannedWords(loadCustomBannedWords().join("\n"));
    } catch {
      /* ignore */
    }
  }, []);

  async function loadSettings() {
    try {
      const res = await fetch("/api/settings");
      if (res.ok) {
        const s = await res.json();
        setProvider(s.llmProvider || "siliconflow");
        setModel(s.llmModel || "");
        setBaseUrl(s.llmBaseUrl || "");
        setDisableThinking(!!s.disableThinking);
        setStreaming(s.streaming !== false);
        setWriterModel(s.writerModel || "");
        setReviewerModel(s.reviewerModel || "");
        setSummarizeModel(s.summarizeModel || "");
        setSavedModels({
          llmModel: s.llmModel || "",
          writerModel: s.writerModel || "",
          reviewerModel: s.reviewerModel || "",
          summarizeModel: s.summarizeModel || "",
        });
        setImageBaseUrl(s.imageBaseUrl || "");
        setImageModel(s.imageModel || "");
        // 缺字段按「开」——老库/老响应不该把默认开悄悄降级成关
        setAutoAvatar(s.autoAvatar !== false);
        setPlaceImage(s.placeImage !== false);
        setAutoPlaceImage(s.autoPlaceImage === true);
        setAutoItemImage(s.autoItemImage === true);
        // 生图 Key 不回显（后端只给掩码）；已有就提示一句
        setImageApiKey("");
        setHasExistingKey(!!s.hasKey);
        if (s.hasKey) setApiKey("");
        // 已有配置时自动检索一次模型列表（后端用库中 Key）
        if (s.hasKey) fetchModels({ provider: s.llmProvider, baseUrl: s.llmBaseUrl });
      } else {
        setStatusMsg("加载设置失败（HTTP " + res.status + "）");
        setStatusType("error");
      }
    } catch (err) {
      setStatusMsg("加载设置失败：" + (err instanceof Error ? err.message : "请重试"));
      setStatusType("error");
    }
  }

  async function fetchModels(opts?: { provider?: string; apiKey?: string; baseUrl?: string }) {
    const p = opts?.provider ?? provider;
    const k = opts?.apiKey ?? apiKey.trim();
    const b = opts?.baseUrl ?? baseUrl;
    if (!k && !hasExistingKey) {
      setModelsError("请先填入 API Key 再检索模型");
      return;
    }
    setModelsLoading(true);
    setModelsError(null);
    try {
      const res = await fetch("/api/settings/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: p, apiKey: k || undefined, baseUrl: b || undefined }),
      });
      const data = await res.json();
      if (res.ok) {
        setModels(data.models || []);
        if (!data.models || data.models.length === 0) {
          setModelsError("未检索到模型，可直接手动输入模型 ID");
        }
      } else {
        setModelsError(data.error || "检索失败");
      }
    } catch (e) {
      setModelsError(String(e));
    } finally {
      setModelsLoading(false);
    }
  }

  /**
   * 点选模型芯片 = 切换 + 立即保存（2026-12-11）。
   * 旧交互只有 datalist 填文本，必须滚到页底点「保存设置」才生效且全程无反馈，
   * 用户体感「切换了但没保存住」。现在点一下即 PUT 单字段（绝不动 Key），
   * 服务端 clearLLMCache 后下一次生成即用新模型；反馈就地显示，3 秒自动淡出。
   */
  async function pickModel(field: "llmModel" | "writerModel" | "reviewerModel" | "summarizeModel", value: string) {
    const label: Record<string, string> = {
      llmModel: "默认模型", writerModel: "写稿模型", reviewerModel: "审稿模型", summarizeModel: "摘要/填表模型",
    };
    setModelSaveMsg({ ok: true, text: `正在切换${label[field]}…` });
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        // 只发这一个字段：不带 llmApiKey / 其他编辑中的值，避免半成品状态被顺手保存
        body: JSON.stringify({ [field]: value }),
      });
      if (res.ok) {
        setSavedModels((prev) => ({ ...prev, [field]: value }));
        if (field === "llmModel") setModel(value);
        if (field === "writerModel") setWriterModel(value);
        if (field === "reviewerModel") setReviewerModel(value);
        if (field === "summarizeModel") setSummarizeModel(value);
        setModelSaveMsg({ ok: true, text: `已生效：${label[field]} → ${value}` });
      } else {
        const d = await res.json().catch(() => ({}));
        setModelSaveMsg({ ok: false, text: `切换失败：${d.error || "HTTP " + res.status}` });
      }
    } catch {
      setModelSaveMsg({ ok: false, text: "网络错误，切换失败" });
    }
    setTimeout(() => setModelSaveMsg(null), 3000);
  }

  /** 模型芯片列表：点选即存；当前生效值高亮。手工输入的值不在列表里也补一个芯片。 */
  function ModelChips({ field, editingValue, allowFollow }: { field: "llmModel" | "writerModel" | "reviewerModel" | "summarizeModel"; editingValue: string; allowFollow?: boolean }) {
    const saved = savedModels[field];
    const list = models.length > 0 ? models : saved ? [saved] : [];
    const extra = editingValue && !list.includes(editingValue) ? [editingValue] : [];
    const shown = [...extra, ...list].slice(0, 28);
    if (shown.length === 0 && !(allowFollow && saved)) return null;
    return (
      <div className="flex flex-wrap gap-1.5 mt-2 max-h-32 overflow-y-auto pr-1">
        {allowFollow && !!saved && (
          <button
            type="button"
            onClick={() => pickModel(field, "")}
            title="清空此分工模型，回到跟随默认模型"
            className="px-2.5 py-1 rounded-lg text-[11px] border border-[var(--nv-border-2)] text-[var(--nv-text-muted)] hover:border-[var(--nv-accent)] hover:text-[var(--nv-accent)] transition-colors"
          >
            跟随默认
          </button>
        )}
        {shown.map((m) => {
          const active = m === saved;
          return (
            <button
              key={m}
              type="button"
              onClick={() => pickModel(field, m)}
              title={active ? "当前生效 · 点此重新确认" : "点击切换并立即保存"}
              className={
                "px-2.5 py-1 rounded-lg text-[11px] font-mono border transition-colors " +
                (active
                  ? "border-[var(--nv-accent)] bg-[var(--nv-accent)]/10 text-[var(--nv-accent)] font-semibold"
                  : "border-[var(--nv-border-2)] text-[var(--nv-text-secondary)] hover:border-[var(--nv-accent)] hover:text-[var(--nv-accent)]")
              }
            >
              {active ? "✓ " : ""}{m}
            </button>
          );
        })}
      </div>
    );
  }

  function handleProviderChange(key: string) {
    setProvider(key);
    const def = PROVIDERS.find((p) => p.key === key);
    // 切换 provider 时，若用户尚未手动填写模型则填入该 provider 默认模型；
    // 若已填（来自上一 provider 的模型 ID），清空避免把不匹配的模型保存到库里污染新 provider。
    if (def?.defaultModel && !model) {
      setModel(def.defaultModel);
    } else if (model && model !== def?.defaultModel) {
      setModel("");
    }
    // 预设 provider（非 custom/local）不显示 Base URL 框，强制使用代码默认值：
    // 同步计算 nextBaseUrl（不依赖异步 setState 后的闭包），切到预设时传空，
    // 避免从 custom 模式残留的错误 URL 泄漏给 /api/settings/models 拼错地址。
    let nextBaseUrl = "";
    if (key === "custom" || key === "local") {
      if (def?.defaultBaseUrl && !baseUrl) setBaseUrl(def.defaultBaseUrl);
      nextBaseUrl = baseUrl || def?.defaultBaseUrl || "";
    } else {
      setBaseUrl("");
      nextBaseUrl = "";
    }
    setTestResult(null);
    if (key !== "local" && (apiKey.trim() || hasExistingKey)) {
      fetchModels({ provider: key, baseUrl: nextBaseUrl });
    }
  }

  async function handleTest(keyArg?: string) {
    const key = (keyArg ?? apiKey).trim();
    if (provider !== "local" && !key && !hasExistingKey) {
      setTestResult({ ok: false, error: "请先填入 API Key" });
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch("/api/settings/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider,
          apiKey: key || undefined,
          baseUrl: baseUrl || undefined,
          model: model || undefined,
        }),
      });
      const data = await res.json();
      setTestResult(data);
    } catch (e) {
      setTestResult({ ok: false, error: String(e) });
    } finally {
      setTesting(false);
    }
  }

  async function handleSave() {
    const key = apiKey.trim();
    // v3.1.54 P0 修复：原判断漏了 `&& !hasExistingKey`，与 UI「已保存 · 留空则不修改」
    // 的承诺（见 L309 / L321 占位符）直接矛盾——已配置过 Key 的用户出于安全不回显，
    // 输入框天然为空，于是想单独改「模型 / Base URL」都会被这里拦下，
    // 必须把整串 Key 重新粘一遍才能保存。本文件其余 4 处（L97/142/337/396）
    // 均已正确带上 hasExistingKey 兜底，此处属疏漏。
    if (provider !== "local" && !key && !hasExistingKey) {
      setStatusMsg("请填入 API Key");
      setStatusType("error");
      return;
    }
    setSaving(true);
    setStatusMsg("");
    setStatusType(null);
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          llmProvider: provider,
          // 留空一律传 undefined（而非空串），否则会把库里已存的 Key 覆盖成空 —— 违背「留空则不修改」
          llmApiKey: key || undefined,
          llmModel: model || undefined,
          llmBaseUrl: baseUrl || undefined,
          disableThinking,
          streaming,
          writerModel,
          reviewerModel,
          summarizeModel,
          imageBaseUrl,
          imageApiKey: imageApiKey.trim() || undefined, // 留空不覆盖已存 Key
          imageModel,
          autoAvatar,
          placeImage,
          autoPlaceImage,
          autoItemImage,
        }),
      });
      if (res.ok) {
        setStatusMsg("设置已保存");
        setStatusType("success");
        // 留空保存（只改模型/BaseURL）时 key 为空，不能因此把「已保存」标记清掉，
        // 否则界面会倒退成「未配置 Key」，测试连接/模型检索按钮随之被禁用。
        setHasExistingKey((prev) => !!key || prev);
        setApiKey("");
        // 保存后自动连接验证
        await handleTest(key);
        // 用刚保存的 Key 刷新模型列表（本地推理跳过检索）
        if (provider !== "local") fetchModels({ provider, apiKey: key });
      } else {
        const d = await res.json().catch(() => ({}));
        setStatusMsg(`保存失败：${d.error || "未知错误"}`);
        setStatusType("error");
      }
    } catch {
      setStatusMsg("网络错误，保存失败");
      setStatusType("error");
    } finally {
      setSaving(false);
    }
  }

  function handleSaveBannedWords() {
    try {
      const arr = bannedWords
        .split(/\r?\n/)
        .map((w) => w.trim())
        .filter(Boolean);
      saveCustomBannedWords(arr);
      setBannedSaved(true);
      setTimeout(() => setBannedSaved(false), 2000);
    } catch {
      /* ignore */
    }
  }

  const selectedProvider = PROVIDERS.find((p) => p.key === provider);

  return (
    <main className="min-h-screen bg-[var(--nv-void)] text-[var(--nv-text-secondary)]">
      {/* 顶栏 */}
      <header className="border-b border-[var(--nv-border-2)] bg-[var(--nv-void)]/90 backdrop-blur-sm sticky top-0 z-10">
        <div className="max-w-2xl mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <Link href="/" className="text-[var(--nv-text-muted)] hover:text-[var(--nv-text-secondary)] text-sm transition-colors">
              ← 返回
            </Link>
            <div className="flex items-center gap-2.5">
              <Icon name="settings" size={20} className="text-[var(--nv-text-secondary)]" />
              <h1 className="text-base font-bold text-[var(--nv-text-primary)]">设置</h1>
            </div>
          </div>
        </div>
      </header>

      <div className="max-w-2xl mx-auto px-6 py-10 space-y-8 animate-in fade-in slide-in-from-bottom-2">
        {/* 品牌化头部：让设置页也像工坊的一页，而不是一张后台表单 */}
        <div>
          <div className="text-[10px] font-bold tracking-[0.3em] text-[var(--nv-primary)]">SETTINGS</div>
          <h2
            className="mt-3 text-[28px] font-black leading-tight text-[var(--nv-text-primary)]"
            style={{ fontFamily: 'var(--zm-song, "Noto Serif SC", "Songti SC", STSong, SimSun, serif)' }}
          >
            把工坊，调成你的样子。
          </h2>
          <p className="mt-2 text-xs text-[var(--nv-text-tertiary)]">模型、主题、生图与数据位置，都在这一页。</p>
        </div>

        {/* 说明 */}
        <div className="p-4 rounded-2xl surface-elevated">
          <p className="text-sm text-[var(--nv-text-tertiary)] leading-relaxed">
            说书人不自带任何 API Key。填入你自己的 Key，选择模型，所有 AI 写作功能即可使用。
            <br />
            <span className="text-[var(--nv-text-muted)] text-xs">
              Key 保存在本地数据库，不会上传到任何第三方。切换提供商后会自动检索该服务商的可用模型。
            </span>
          </p>
        </div>

        {/* 外观 / 主题 */}
        <section>
          <SectionHeader icon="palette">
            0. 外观
          </SectionHeader>
          <div className="flex items-center justify-between p-4 rounded-2xl surface-elevated">
            <div>
              <p className="text-sm text-[var(--nv-text-primary)] font-medium">界面风格</p>
              <p className="text-xs text-[var(--nv-text-muted)] mt-1">
                五档主题，全站生效、偏好保存在本机：宣纸朱墨（默认浅色）/ GitHub 晴白 / Notion 文稿 / 柔和深夜 / 墨金书房。游戏模式固定为纸本浅色，避免深色下文字看不清。
              </p>
            </div>
            <ThemeToggle />
          </div>
          {/* 主题画廊：全部档位卡片化——底色条即该主题的页面底，一眼看出切换效果 */}
          <div className="mt-3 grid grid-cols-2 gap-2.5 md:grid-cols-3">
            {THEMES.map((t) => {
              const active = currentTheme === t.id;
              return (
                <button
                  key={t.id}
                  onClick={() => { applyTheme(t.id); setCurrentTheme(t.id); }}
                  className={`nf-hover-lift rounded-xl border p-3 text-left transition-colors ${
                    active
                      ? "border-[var(--nv-creative)] bg-[var(--nv-creative)]/[0.08]"
                      : "border-[var(--nv-border-2)] bg-[var(--nv-surface-1)] hover:border-[var(--nv-creative)]/40"
                  }`}
                  title={t.desc}
                >
                  <span
                    className="mb-2 block h-8 w-full rounded-lg border p-1.5"
                    style={{ background: t.swatch, borderColor: "rgba(127,127,127,.35)" }}
                    aria-hidden
                  >
                    {/* 迷你界面示意：一个圆点 + 标题条 + 两行正文，让色块像一页界面 */}
                    <span className="flex items-center gap-1">
                      <span className="h-1.5 w-1.5 rounded-full bg-[rgba(127,127,127,.55)]" />
                      <span className="h-1 w-6 rounded-full bg-[rgba(127,127,127,.45)]" />
                    </span>
                    <span className="mt-1 block h-0.5 w-full rounded-full bg-[rgba(127,127,127,.28)]" />
                    <span className="mt-0.5 block h-0.5 w-2/3 rounded-full bg-[rgba(127,127,127,.28)]" />
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-[11.5px] font-semibold text-[var(--nv-text-primary)]">{t.name}</span>
                    {active && (
                      <span className="shrink-0 rounded-full bg-[var(--nv-creative)]/20 px-1.5 py-0.5 text-[8.5px] text-[var(--nv-creative)]">当前</span>
                    )}
                  </span>
                  <span className="mt-0.5 block truncate text-[9.5px] text-[var(--nv-text-muted)]">{t.desc}</span>
                </button>
              );
            })}
          </div>
        </section>

        {/* 检查更新 */}
        <section>
          <SectionHeader icon="refresh">
            系统 · 检查更新
          </SectionHeader>
          <div className="flex items-center justify-between gap-4 p-4 rounded-2xl surface-elevated">
            <div>
              <p className="text-sm text-[var(--nv-text-primary)] font-medium">自动更新</p>
              <p className="text-xs text-[var(--nv-text-muted)] mt-1">
                发现新版本后会后台自动下载，在你退出或重启应用时静默安装，无需手动操作。
              </p>
              {updateMsg && (
                <p
                  className={`text-xs mt-2 ${
                    updateType === "success"
                      ? "text-success"
                      : updateType === "error"
                      ? "text-danger"
                      : "text-[var(--nv-text-secondary)]"
                  }`}
                >
                  {updateMsg}
                </p>
              )}
            </div>
            <button
              onClick={() => handleCheckUpdate()}
              disabled={checkingUpdate}
              className="shrink-0 px-4 py-2.5 rounded-xl bg-[var(--nv-primary)] text-white text-sm font-medium transition-all duration-200 active:scale-[0.98] disabled:opacity-60 disabled:cursor-not-allowed flex items-center gap-1.5"
            >
              {checkingUpdate ? (
                <Icon name="loader" size={14} className="animate-spin" />
              ) : (
                <Icon name="refresh" size={14} />
              )}
              {checkingUpdate ? "检查中…" : "检查更新"}
            </button>
          </div>
        </section>

        {/* 提供商选择 */}
        <section>
          <SectionHeader icon="cloud">
            1. 选择 LLM 提供商
          </SectionHeader>
          <div className="space-y-2">
            {PROVIDERS.map((p) => {
              const active = provider === p.key;
              return (
                <button
                  key={p.key}
                  onClick={() => handleProviderChange(p.key)}
                  className={`w-full text-left px-4 py-3.5 rounded-xl border transition-all duration-200 active:scale-[0.98] ${
                    active
                      ? "bg-[var(--nv-primary)]/[0.08] border-[var(--nv-primary)]/30 shadow-[0_0_16px_rgba(99,102,241,0.1)]"
                      : "bg-[var(--nv-surface-2)] border-[var(--nv-border-2)] hover:border-[var(--nv-border-2)] hover:bg-[var(--nv-surface-2)]"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    {active && (
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--nv-primary)] shadow-[0_0_6px_rgba(99,102,241,0.5)]" />
                    )}
                    <span className={`font-medium text-sm ${active ? "text-[var(--nv-text-primary)]" : "text-[var(--nv-text-tertiary)]"}`}>
                      {p.name}
                    </span>
                  </div>
                  <div className="text-xs text-[var(--nv-text-muted)] mt-1 ml-3.5">{p.desc}</div>
                </button>
              );
            })}
          </div>
        </section>

        {/* API Key */}
        <section>
          <SectionHeader icon="key">
            2. API Key
            {hasExistingKey && (
              <span className="text-xs text-success/80 ml-2 font-normal">（已保存 <Icon name="check" size={15} className="inline-block align-text-bottom shrink-0" /> 留空则不修改）</span>
            )}
          </SectionHeader>
          {provider === "local" && (
            <p className="text-xs text-[var(--nv-text-muted)] -mt-1 mb-3">本地推理无需 API Key，填好上方 Ollama Base URL 与模型名即可。</p>
          )}
          <div className="flex gap-2">
            <div className="flex-1 relative">
              <input
                type={showKey ? "text" : "password"}
                className="input-glass w-full rounded-xl px-4 py-3 text-sm font-mono pr-10"
                placeholder={hasExistingKey ? "••••••••（留空保持不变）" : "sk-..."}
                value={apiKey}
                onChange={(e) => {
                  setApiKey(e.target.value);
                  setTestResult(null);
                }}
              />
              <button
                onClick={() => setShowKey(!showKey)}
                aria-label={showKey ? "隐藏 API Key" : "显示 API Key"}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-[var(--nv-text-muted)] hover:text-[var(--nv-text-tertiary)] transition-colors"
              >
                <Icon name={showKey ? "eyeOff" : "eye"} size={15} />
              </button>
            </div>
            <button
              onClick={() => handleTest()}
              disabled={testing || (provider !== "local" && !apiKey.trim() && !hasExistingKey)}
              className="btn-ghost px-5 py-3 rounded-xl text-sm font-medium shrink-0 disabled:opacity-40"
            >
              {testing ? (
                <span className="flex items-center gap-1.5">
                  <Icon name="loader" size={14} className="animate-spin" /> 测试中...
                </span>
              ) : (
                "测试连接"
              )}
            </button>
          </div>
          {testResult && (
            <div
              className={`mt-3 text-xs px-4 py-3 rounded-xl border transition-all duration-200 ${
                testResult.ok
                  ? "bg-success/[0.06] text-success border-success/20"
                  : "bg-danger/[0.06] text-danger border-danger/20"
              }`}
            >
              {testResult.ok ? (
                <span className="flex items-center gap-1.5">
                  <Icon name="check" size={13} /> 连接成功，AI 功能可用
                </span>
              ) : (
                <span className="flex items-center gap-1.5">
                  <Icon name="alert" size={13} /> {testResult.error}
                </span>
              )}
            </div>
          )}
        </section>

        {/* Model（可下拉检索） */}
        <section>
          <SectionHeader icon="bot">
            3. 模型
            {models.length > 0 && (
              <span className="text-xs text-[var(--nv-text-muted)] ml-2 font-normal">
                （已检索到 {models.length} 个，可下拉选择或手动输入）
              </span>
            )}
          </SectionHeader>
          <div className="flex gap-2">
            <input
              list="model-list"
              type="text"
              className="input-glass w-full rounded-xl px-4 py-3 text-sm font-mono"
              placeholder={selectedProvider?.defaultModel || "选择或输入模型 ID"}
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
            <datalist id="model-list">
              {models.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
            <button
              onClick={() => fetchModels()}
              disabled={modelsLoading || provider === "local" || (!apiKey.trim() && !hasExistingKey)}
              className="btn-ghost px-5 py-3 rounded-xl text-sm font-medium shrink-0 disabled:opacity-40"
            >
              {modelsLoading ? (
                <span className="flex items-center gap-1.5">
                  <Icon name="loader" size={14} className="animate-spin" /> 检索中...
                </span>
              ) : (
                "检索模型"
              )}
            </button>
          </div>
          {modelsError && <p className="text-xs text-danger mt-2">{modelsError}</p>}
          <p className="text-xs text-[var(--nv-text-muted)] mt-2">
            切换提供商或点「检索模型」会自动拉取该服务商的可用模型列表（需已填 Key）。也可直接手动输入模型 ID。
          </p>
          {/* 点选即存（2026-12-11）：旧 datalist 选中只是填文本，必须再点页底保存且无反馈，
              用户体感「切换没保存住」。现在检索后点模型芯片=切换+立即保存+就地反馈。 */}
          <ModelChips field="llmModel" editingValue={model} />
          {modelSaveMsg && (
            <p className={"text-xs mt-2 font-medium " + (modelSaveMsg.ok ? "text-[var(--nv-accent)]" : "text-danger")}>
              {modelSaveMsg.ok ? "✓ " : "✕ "}{modelSaveMsg.text}
            </p>
          )}
          {/* 思考模式开关：GLM/Qwen3 等混合推理模型默认先思考再输出，首字可达 2 分钟；关闭后秒级出字。
              统一复用 Switch 组件——这里手写过 absolute+translate，Tailwind v4 下过渡属性错配（动画失效）。 */}
          <div className="flex items-center gap-3 mt-4 select-none group">
            <Switch checked={disableThinking} onCheckedChange={setDisableThinking} size="md" />
            <span className="text-sm text-[var(--nv-text-secondary)] group-hover:text-[var(--nv-text-primary)] transition-colors">
              关闭思考模式（速度优先）
            </span>
            <span className="text-xs text-[var(--nv-text-muted)]">
              GLM / Qwen3 等模型默认先「思考」再写（首字可达 2 分钟）；开启后直接输出，首字秒级。填表/审校等结构化任务建议保持开启。
            </span>
          </div>

          {/* 流式开关与生成后分析已下移到独立的「写作行为」区，入口更显眼 */}

          {/* ── 分工模型：写稿 / 审稿 / 摘要各用各的（留空=跟随默认模型） ── */}
          <div className="mt-5 pt-4 border-t border-[var(--nv-border-2)]">
            <p className="text-xs font-semibold text-[var(--nv-text-secondary)] mb-3">
              分工模型 <span className="font-normal text-[var(--nv-text-muted)]">（可选，留空 = 全部跟随上面的默认模型；大纲生成跟随默认）</span>
            </p>
            <div className="space-y-2.5">
              {([
                { key: "writer" as const, label: "写稿模型", desc: "生成正文 —— 用质量最好的模型", value: writerModel, set: setWriterModel, ph: "跟随默认" },
                { key: "reviewer" as const, label: "审稿模型", desc: "审校 / 逻辑自查 —— 可与写稿不同", value: reviewerModel, set: setReviewerModel, ph: "跟随默认" },
                { key: "summarize" as const, label: "摘要 / 填表模型", desc: "章节摘要、三卡抽取、填表等轻任务 —— 用快模型省钱提速", value: summarizeModel, set: setSummarizeModel, ph: "跟随默认" },
              ]).map((row) => (
                <div key={row.key} className="flex items-start gap-2.5">
                  <span className="w-28 shrink-0 text-xs text-[var(--nv-text-secondary)] pt-2" title={row.desc}>
                    {row.label}
                  </span>
                  <div className="flex-1 min-w-0">
                    <input
                      list="model-list"
                      type="text"
                      value={row.value}
                      onChange={(e) => row.set(e.target.value)}
                      placeholder={row.ph}
                      aria-label={row.label}
                      className="input-glass w-full rounded-lg px-3 py-1.5 text-xs font-mono"
                    />
                    <ModelChips field={row.key === "writer" ? "writerModel" : row.key === "reviewer" ? "reviewerModel" : "summarizeModel"} editingValue={row.value} allowFollow />
                  </div>
                </div>
              ))}
            </div>
            <p className="text-[10px] text-[var(--nv-text-muted)] mt-2">
              点模型芯片即切换并立即生效（打 ✓ 的是当前生效值）；手动输入后请点下方「保存设置」。
            </p>
          </div>
        </section>

        {/* 写作行为（2026-12-05）：流式/非流式与生成后分析集中一处，入口一眼可见 */}
        <section>
          <SectionHeader icon="zap">写作行为</SectionHeader>
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-4 rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-4 py-3.5">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-[var(--nv-text-primary)]">流式生成（逐字上屏）</div>
                <div className="mt-1 text-xs leading-relaxed text-[var(--nv-text-tertiary)]">
                  开：写作时逐字显示，实时看到进度。关：一次性出文，生成中只显示进度，完成后整章一次出现。对速度与结果没有影响，纯显示偏好。
                </div>
              </div>
              <Switch checked={streaming} onCheckedChange={setStreaming} size="md" className="shrink-0" />
            </div>

            <div className="rounded-xl border border-[var(--nv-border-2)] px-4 py-3.5">
              <div className="text-sm font-medium text-[var(--nv-text-primary)]">生成后分析</div>
              <div className="mt-1 text-xs leading-relaxed text-[var(--nv-text-tertiary)]">
                AI 写完一章后，后台自动整理角色、场景、道具、线索并写回资料库。选择怎么向你汇报：
              </div>
              <div className="mt-3 grid gap-2 sm:grid-cols-3">
                {([
                  { id: "silent", label: "小窗汇报", desc: "完成后右下角弹小窗，点一下确认（推荐）" },
                  { id: "auto", label: "自动采纳", desc: "分析完直接写入，不弹窗、不打扰" },
                  { id: "panel", label: "完整面板", desc: "在正文下方展开「本章分析」，逐项勾选" },
                ] as const).map((opt) => {
                  const active = postGenMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => changePostGenMode(opt.id)}
                      aria-pressed={active}
                      className={`rounded-xl border px-3 py-2.5 text-left transition-colors ${
                        active
                          ? "border-[var(--nv-primary)] bg-[var(--nv-primary-soft)]"
                          : "border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] hover:border-[var(--nv-border-3)]"
                      }`}
                    >
                      <span className="flex items-center gap-1.5 text-xs font-medium text-[var(--nv-text-primary)]">
                        {active && <Icon name="check" size={12} className="text-[var(--nv-primary)]" />}
                        {opt.label}
                      </span>
                      <span className="mt-1 block text-[10px] leading-relaxed text-[var(--nv-text-tertiary)]">{opt.desc}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        {/* 声音与氛围（2026-12-08）：BGM 与交互音效独立静音/音量 + 分类曲库 */}
        <section>
          <SectionHeader icon="radio">声音与氛围</SectionHeader>
          <div className="space-y-4">
            <div className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-4 py-3.5 space-y-3">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-[var(--nv-text-primary)]">背景音乐（BGM）</div>
                  <div className="mt-0.5 text-xs text-[var(--nv-text-tertiary)]">
                    武侠古风、仙侠（仙剑风）、修仙、白噪（纯音乐）、轻流行与战意六类曲库；白噪为实时合成的环境声，不占磁盘。投骰子时自动压低背景音量。
                  </div>
                </div>
                <Switch checked={bgmOn} onCheckedChange={changeBgmOn} size="md" className="shrink-0" />
              </div>
              <div className="flex items-center gap-3">
                <span className="text-xs text-[var(--nv-text-secondary)] shrink-0">音乐音量</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(bgmVolume * 100)}
                  onChange={(e) => changeBgmVolume(Number(e.target.value) / 100)}
                  className="w-full accent-[var(--nv-primary)]"
                  aria-label="背景音乐音量"
                />
                <span className="w-9 text-right text-xs tabular-nums text-[var(--nv-text-tertiary)]">
                  {Math.round(bgmVolume * 100)}%
                </span>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-4 py-3.5 space-y-3">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-[var(--nv-text-primary)]">交互音效（SFX）</div>
                  <div className="mt-0.5 text-xs text-[var(--nv-text-tertiary)]">
                    涵盖正文推演落定、弹窗轻开、传音回复、互动落定盖章与骰声，克制不吵闹，可单独静音。
                  </div>
                </div>
                <Switch checked={sfxOn} onCheckedChange={changeSfxOn} size="md" className="shrink-0" />
              </div>
              <div className="flex items-center gap-3">
                <span className="text-xs text-[var(--nv-text-secondary)] shrink-0">音效音量</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(sfxVolume * 100)}
                  onChange={(e) => changeSfxVolume(Number(e.target.value) / 100)}
                  className="w-full accent-[var(--nv-primary)]"
                  aria-label="交互音效音量"
                />
                <button
                  type="button"
                  onClick={() => { gameAudio.arm(); void gameAudio.testSound(); }}
                  className="rounded-lg border border-[var(--nv-border-2)] px-2.5 py-1 text-[11px] text-[var(--nv-text-secondary)] hover:border-[var(--nv-border-3)] shrink-0"
                >
                  试听
                </button>
                <span className="w-9 text-right text-xs tabular-nums text-[var(--nv-text-tertiary)]">
                  {Math.round(sfxVolume * 100)}%
                </span>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--nv-border-2)] px-4 py-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-medium text-[var(--nv-text-primary)]">曲目与循环方式</div>
                  <div className="mt-0.5 text-xs text-[var(--nv-text-tertiary)]">
                    默认「同类循环」（播完自动切同风格下一首），也可固定「单曲循环」。
                  </div>
                </div>
                <div className="flex gap-1.5">
                  {([
                    { id: "category", label: "同类循环" },
                    { id: "single", label: "单曲循环" },
                  ] as const).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => changeBgmLoop(m.id)}
                      className={`rounded-lg border px-2.5 py-1 text-xs transition-colors ${
                        bgmLoop === m.id
                          ? "border-[var(--nv-primary)] bg-[var(--nv-primary-soft)] text-[var(--nv-text-primary)]"
                          : "border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] text-[var(--nv-text-secondary)]"
                      }`}
                    >
                      {bgmLoop === m.id ? "✓ " : ""}{m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2.5 pt-1">
                {MUSIC_CATEGORIES.map((cat) => (
                  <div key={cat.id} className="flex flex-wrap items-center gap-2">
                    <span className="w-16 text-xs font-medium text-[var(--nv-text-secondary)]">{cat.label}</span>
                    <div className="flex flex-wrap gap-2">
                      {MUSIC_SONGS.filter((t) => t.category === cat.id).map((t) => {
                        const active = bgmTrack === t.id;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => changeBgmTrack(t.id)}
                            aria-pressed={active}
                            title={t.desc}
                            className={`rounded-lg border px-3 py-1.5 text-xs transition-colors ${
                              active
                                ? "border-[var(--nv-primary)] bg-[var(--nv-primary-soft)] text-[var(--nv-text-primary)]"
                                : "border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] text-[var(--nv-text-secondary)] hover:border-[var(--nv-border-3)]"
                            }`}
                          >
                            {active ? "✓ " : ""}{t.title}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
              <p className="text-[10px] leading-relaxed text-[var(--nv-text-tertiary)]">
                曲目与音效均来自 GitHub CC0 1.0 开源公共领域曲库，已本地离线化，无需联网、无版权风险。
              </p>
            </div>
          </div>
        </section>

        {/* 自定义 / 本地 Base URL */}
        {provider === "custom" || provider === "local" ? (
          <section>
            <label className="text-sm font-semibold text-[var(--nv-text-secondary)] block mb-3">
              {provider === "local" ? "Ollama Base URL" : "API Base URL"}
            </label>
            <input
              type="text"
              className="input-glass w-full rounded-xl px-4 py-3 text-sm font-mono"
              placeholder={provider === "local" ? "http://localhost:11434/v1" : "https://your-api.com/v1"}
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
            />
            <p className="text-xs text-[var(--nv-text-muted)] mt-2">
              {provider === "local"
                ? "本机 Ollama 默认地址；确保已运行 ollama serve 且已 pull 模型。只需填到 /v1，会自动拼接 /chat/completions。"
                : "只需填到 /v1 即可，会自动拼接 /chat/completions"}
            </p>
          </section>
        ) : null}

        {/* ── 生图设置（角色卡头像 AI 生成）：服务与文本 LLM 分开，Key 留空=跟随文本 Key ── */}
        <section>
          <SectionHeader icon="sparkles">
            生图（角色卡头像 AI 生成）
          </SectionHeader>
          <div className="p-4 rounded-2xl surface-elevated space-y-2.5">
            <p className="text-xs text-[var(--nv-text-tertiary)] leading-relaxed">
              人物卡头像位的「AI 生成」走这套配置。生图服务和写作服务常不是同一家——Key 留空则跟随上面的文本 Key（同一家服务商时最省事）。
              <span className="text-[var(--nv-text-muted)]"> 兼容 SiliconFlow（Kolors/Flux）与 OpenAI 风格的 /images/generations 接口。</span>
            </p>
            <div className="flex items-center gap-2.5">
              <span className="w-28 shrink-0 text-xs text-[var(--nv-text-secondary)]">Base URL</span>
              <input
                type="text"
                value={imageBaseUrl}
                onChange={(e) => setImageBaseUrl(e.target.value)}
                placeholder="留空 = https://api.siliconflow.cn/v1"
                aria-label="生图 Base URL"
                className="input-glass flex-1 min-w-0 rounded-lg px-3 py-1.5 text-xs font-mono"
              />
            </div>
            <div className="flex items-center gap-2.5">
              <span className="w-28 shrink-0 text-xs text-[var(--nv-text-secondary)]">API Key</span>
              <input
                type="password"
                value={imageApiKey}
                onChange={(e) => setImageApiKey(e.target.value)}
                placeholder={hasExistingKey ? "已保存 · 留空则跟随文本 Key" : "留空 = 跟随文本 Key"}
                aria-label="生图 API Key"
                className="input-glass flex-1 min-w-0 rounded-lg px-3 py-1.5 text-xs font-mono"
              />
            </div>
            <div className="flex items-center gap-2.5">
              <span className="w-28 shrink-0 text-xs text-[var(--nv-text-secondary)]">自动生成角色图</span>
              <label className="flex min-w-0 flex-1 items-start gap-2 text-xs">
                <input
                  type="checkbox"
                  className="mt-[3px] shrink-0"
                  checked={autoAvatar}
                  onChange={(e) => setAutoAvatar(e.target.checked)}
                  aria-label="新角色自动生成角色图"
                />
                <span className="text-[var(--nv-text-tertiary)] leading-relaxed">
                  新建角色卡、正文里出现新角色时，按档案自动画一张立绘（会消耗生图额度）。
                  小说角色卡与游戏本共用这一个开关；关掉后仍可在角色卡上手动生成。
                </span>
              </label>
            </div>
            <div className="flex items-center gap-2.5">
              <span className="w-28 shrink-0 text-xs text-[var(--nv-text-secondary)]">自动 · 地图</span>
              <label className="flex min-w-0 flex-1 items-start gap-2 text-xs">
                <input type="checkbox" className="mt-[3px] shrink-0" checked={autoPlaceImage} onChange={(e) => setAutoPlaceImage(e.target.checked)} aria-label="自动给地点画图" />
                <span className="text-[var(--nv-text-tertiary)] leading-relaxed">
                  正文里冒出新地点、玩家走到新地方时，按地图语义自动画一张（每轮最多 2 张，消耗额度）。
                </span>
              </label>
            </div>
            <div className="flex items-center gap-2.5">
              <span className="w-28 shrink-0 text-xs text-[var(--nv-text-secondary)]">自动 · 物品</span>
              <label className="flex min-w-0 flex-1 items-start gap-2 text-xs">
                <input type="checkbox" className="mt-[3px] shrink-0" checked={autoItemImage} onChange={(e) => setAutoItemImage(e.target.checked)} aria-label="自动给物品画图" />
                <span className="text-[var(--nv-text-tertiary)] leading-relaxed">
                  物品卡外貌被正文改写、关键物品到手时自动画一张（消耗额度）。
                </span>
              </label>
            </div>
            <div className="flex items-center gap-2.5">
              <span className="w-28 shrink-0 text-xs text-[var(--nv-text-secondary)]">地图地点生图</span>
              <label className="flex min-w-0 flex-1 items-start gap-2 text-xs">
                <input
                  type="checkbox"
                  className="mt-[3px] shrink-0"
                  checked={placeImage}
                  onChange={(e) => setPlaceImage(e.target.checked)}
                  aria-label="地图上给地点生成场景图"
                />
                <span className="text-[var(--nv-text-tertiary)] leading-relaxed">
                  游戏本全屏地图上，可给任何地点画一张场景图（会消耗生图额度）。
                  关掉后地图只显示名字块，「画一张图」按钮收起；已画好的图仍能看。
                </span>
              </label>
            </div>
            <div className="flex items-center gap-2.5">
              <span className="w-28 shrink-0 text-xs text-[var(--nv-text-secondary)]">生图模型</span>
              <input
                type="text"
                list="image-model-options"
                value={imageModel}
                onChange={(e) => setImageModel(e.target.value)}
                placeholder="留空 = Kwai-Kolors/Kolors（可点选或手填）"
                aria-label="生图模型"
                className="input-glass flex-1 min-w-0 rounded-lg px-3 py-1.5 text-xs font-mono"
              />
              <datalist id="image-model-options">
                <option value="Kwai-Kolors/Kolors" label="硅基流动 · 默认，实测可用" />
                <option value="Kwai-Kolors/Kolors-IP-Adapter-FaceID" label="硅基流动 · 人脸一致性" />
                <option value="black-forest-labs/FLUX.1-schnell" label="硅基流动 · FLUX 快速" />
                <option value="black-forest-labs/FLUX.1-dev" label="硅基流动 · FLUX 精细" />
              </datalist>
            </div>
            <p className="text-[10px] text-[var(--nv-text-muted)] mt-1">
              硅基流动的 Kolors 免费额度就够用；写稿用别家时只想用一家的 Key，把两个 Key 填成同一个即可。改完记得点下方「保存设置」。
            </p>
          </div>
        </section>

        {/* FE-N7 违禁词预检词库 */}
        <section>
          <SectionHeader icon="shield">
            4. 违禁词预检词库
          </SectionHeader>
          <div className="p-4 rounded-2xl surface-elevated space-y-3">
            <p className="text-xs text-[var(--nv-text-tertiary)] leading-relaxed">
              导出前会自动扫描正文中的违禁词。内置 {DEFAULT_BANNED_WORDS.length} 个各平台普遍禁止的引流 / 广告 / 联系方式词，你可在此追加自己投稿平台的专有违禁词（每行一个）。扫描结果仅供参考，是否违禁由你判断，工具不自动删改。
            </p>
            <textarea
              value={bannedWords}
              onChange={(e) => setBannedWords(e.target.value)}
              placeholder={"每行一个，例如：\n微信\n加群\n代写"}
              className="input-glass w-full rounded-xl px-4 py-3 text-sm font-mono h-32 resize-none"
            />
            <div className="flex items-center gap-3">
              <button onClick={handleSaveBannedWords} className="btn-primary px-5 py-2.5 rounded-xl text-sm font-medium">
                保存词库
              </button>
              {bannedSaved && (
                <span className="text-xs text-success flex items-center gap-1">
                  <Icon name="check" size={13} /> 已保存
                </span>
              )}
            </div>
          </div>
        </section>

        {/* FE-N5 快捷键速查 */}
        <section>
          <SectionHeader icon="zap">
            5. 键盘快捷键
          </SectionHeader>
          <div className="p-4 rounded-2xl surface-elevated space-y-3">
            <p className="text-xs text-[var(--nv-text-tertiary)] leading-relaxed">
              工作台支持全局快捷键，提升长篇写作流畅度。首次进入工作台会自动弹出速查；在输入框内打字时，非 Ctrl/⌘ 组合（如 N、[、]）不会触发，避免打断输入。
            </p>
            <ul className="space-y-1.5">
              {[
                { d: "保存当前章节", c: "Ctrl / ⌘ + S" },
                { d: "切换左侧栏", c: "[（左方括号）" },
                { d: "切换右侧栏", c: "]（右方括号）" },
                { d: "新建章节", c: "N" },
                { d: "命令面板", c: "Ctrl / ⌘ + K" },
              ].map((s) => (
                <li key={s.c} className="flex items-center justify-between gap-3 rounded-lg bg-[var(--nv-surface-1)] px-3 py-2">
                  <span className="text-xs text-[var(--nv-text-secondary)]">{s.d}</span>
                  <kbd className="shrink-0 rounded border border-[var(--nv-border-2)] bg-[var(--nv-surface-2)] px-2 py-0.5 text-[11px] font-medium text-[var(--nv-text-primary)]">
                    {s.c}
                  </kbd>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* 记忆衰减说明（v0.46.58） */}
        <section>
          <SectionHeader icon="history">
            6. 记忆衰减
          </SectionHeader>
          <div className="p-4 rounded-2xl surface-elevated space-y-3">
            <p className="text-xs text-[var(--nv-text-tertiary)] leading-relaxed">
              记忆衰减模拟人类的自然遗忘曲线：越久远的章节记忆越模糊，系统按重要度自动降级或清理，防止旧设定无限堆积挤占上下文。
            </p>
            <ul className="space-y-1">
              {[
                { t: "S 级 · 核心记忆", d: "永久保留，不衰减", tier: "s" },
                { t: "A 级 · 重要", d: "超过 30 章降级为 B", tier: "a" },
                { t: "B 级 · 一般", d: "超过 15 章降级为 C", tier: "b" },
                { t: "C 级 · 琐碎", d: "超过 5 章直接删除", tier: "c" },
              ].map((r) => (
                <li key={r.t} className="flex items-center justify-between gap-3 rounded-lg bg-[var(--nv-surface-1)] px-3 py-2">
                  <span className={`mem-tier mem-tier-${r.tier}`}>{r.t}</span>
                  <span className="text-[11px] text-[var(--nv-text-muted)]">{r.d}</span>
                </li>
              ))}
            </ul>
            <p className="text-xs text-[var(--nv-text-tertiary)] leading-relaxed">
              <span className="text-accent-label">执行方式：</span>
              部署到 Vercel 等平台时由定时任务（cron）自动触发；本地运行时为<b>手动</b>——写作页底部「记忆衰减」按钮可预览受影响内容并执行清理。衰减只影响章节摘要里的重要性事件，<b>不改动正文与未收尾线索</b>。
            </p>
          </div>
        </section>

        {/* Agent 助手模式（v0.46.58） */}
        <section>
          <SectionHeader icon="sparkles">
            7. Agent 助手 · 墨灵
          </SectionHeader>
          <div className="p-4 rounded-2xl surface-elevated space-y-3">
            <p className="text-xs text-[var(--nv-text-tertiary)] leading-relaxed">
              墨灵是会使用项目工具的写作 Agent：能查询角色/词条/大纲，也能直接填写、修改、生成（如「把huanweide的性格改成更外放」）。
              开启「可操作」时墨灵可修改项目数据；改为「只读」后仅查信息、不写任何数据，速度更快。
            </p>
            <button
              type="button"
              role="switch"
              aria-checked={agentOperate}
              aria-label={agentOperate ? "墨灵 Agent 当前为可操作模式，点击切换为只读" : "墨灵 Agent 当前为只读模式，点击切换为可操作"}
              onClick={() => {
                const next = agentOperate ? "readonly" : "operate";
                try { localStorage.setItem("nf-agent-mode", next); } catch { /* ignore */ }
                setAgentOperate(!agentOperate);
              }}
              className={`flex items-center justify-between w-full rounded-xl border px-4 py-3 transition-colors ${
                agentOperate ? "border-[var(--nv-success)]/40 bg-[var(--nv-success)]/10" : "border-[var(--nv-border-2)] bg-[var(--nv-surface-1)]"
              }`}
            >
              <span className="flex items-center gap-2.5">
                <span className={`text-sm font-medium ${agentOperate ? "text-[var(--nv-success)]" : "text-[var(--nv-text-secondary)]"}`}>
                  {agentOperate ? "可操作模式（当前）" : "只读模式（当前）"}
                </span>
                <span className="text-[10px] text-[var(--nv-text-muted)]">
                  {agentOperate ? "墨灵可查询并修改项目数据" : "墨灵仅查信息，不改数据，响应更快"}
                </span>
              </span>
              {/* 外层本身是 button，不能嵌套 Switch 的 button——手写但用同一套 flex 定界正解：
                  轨道 w-9(36px) − padding4 − 滑块 w-4(16px) = 位移 16px，过渡属性跟 v4 的 translate 对齐。 */}
              <span className={`inline-flex h-5 w-9 shrink-0 items-center rounded-full p-[2px] transition-colors ${agentOperate ? "bg-[var(--nv-success)]" : "bg-[var(--nv-surface-3)]"}`}>
                <span className={`block h-4 w-4 shrink-0 rounded-full bg-[var(--nv-text-primary)] transition-[translate] duration-200 ${agentOperate ? "translate-x-[16px]" : "translate-x-0"}`} />
              </span>
            </button>
          </div>
        </section>

        {/* 保存 */}
        <div className="flex items-center gap-4 pt-6 border-t border-[var(--nv-border-2)]">
          <button
            onClick={handleSave}
            disabled={saving}
            className="btn-primary px-6 py-3 rounded-xl text-sm font-semibold disabled:opacity-50"
          >
            {saving ? (
              <span className="flex items-center gap-1.5">
                <Icon name="loader" size={14} className="animate-spin" /> 保存中...
              </span>
            ) : (
              <span className="flex items-center gap-1.5">
                <Icon name="save" size={15} /> 保存设置
              </span>
            )}
          </button>
          {statusMsg && (
            <span
              className={`text-sm transition-all duration-300 ${
                statusType === "success" ? "text-success" : "text-danger"
              }`}
            >
              {statusMsg}
            </span>
          )}
        </div>
      </div>
    </main>
  );
}
