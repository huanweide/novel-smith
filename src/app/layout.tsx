import type { Metadata } from "next";
import "./globals.css";
import "./history-panel.css";
import { SystemStatusBanner } from "@/components/system-status-banner";
import { NewBuildBanner } from "@/components/ui/new-build-banner";
import { ToastProvider } from "@/components/ui/toast";
import { CommandPalette } from "@/components/CommandPalette";
import { ShortcutProvider } from "@/components/ShortcutProvider";
import { GlobalAudioBar } from "@/components/GlobalAudioBar";

export const metadata: Metadata = {
  title: "说书人 Storyloom — AI 长篇写作工坊",
  description: "基于大语言模型的长篇小说智能写作系统",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    title: "说书人 Storyloom",
    statusBarStyle: "black-translucent",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="zh-CN"
      className={`h-full antialiased`}
      suppressHydrationWarning
    >
      <head>
        <meta name="theme-color" content="#0B1322" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <link rel="apple-touch-icon" href="/icon-192.png" />
        <script
          dangerouslySetInnerHTML={{
            __html: `
/* 首屏前应用主题，避免闪烁（三套浅色 + 两套深色；旧主题自动迁移） */
(function(){
  try {
    var ALL = ['theme-yunbi','theme-xuan','theme-github','theme-notion','theme-dusk','theme-inkgold'];
    var BASE = ['dark','light'];
    var LIGHT = { 'theme-xuan': 1, 'theme-github': 1, 'theme-notion': 1 };
    var DEFAULT = 'theme-yunbi';
    var ALIAS = { 'theme-paper': 'theme-xuan', 'theme-doc': 'theme-notion', 'theme-solarized': 'theme-xuan', 'theme-catppuccin': 'theme-dusk', 'theme-dracula': 'theme-dusk', 'theme-nord': 'theme-dusk', 'theme-tokyo': 'theme-dusk', 'theme-gruvbox': 'theme-inkgold', 'theme-azure': 'theme-dusk' };
    var d = document.documentElement;
    var saved = localStorage.getItem('nf-theme') || DEFAULT;
    // 一次性迁移：旧默认「宣纸朱墨」→ 新默认「云笔星夜」；用户仍可在主题菜单选回任何旧主题
    if (!localStorage.getItem('nf-theme-migrated-yunbi')) {
      localStorage.setItem('nf-theme-migrated-yunbi', '1');
      if (saved === 'theme-xuan') { saved = DEFAULT; localStorage.setItem('nf-theme', DEFAULT); }
    }
    var t = ALL.indexOf(saved) >= 0 ? saved : (ALIAS[saved] || DEFAULT);
    // 清掉所有历史 theme-* 类，避免更早版本的残留类与新主题同时生效。
    var oldClasses = d.className.split(/\s+/).filter(function(c){ return c.indexOf('theme-') === 0; });
    for (var q = 0; q < oldClasses.length; q++) d.classList.remove(oldClasses[q]);
    for (var j = 0; j < BASE.length; j++) d.classList.remove(BASE[j]);
    d.classList.add(t);
    d.classList.add(LIGHT[t] ? 'light' : 'dark');
    localStorage.setItem('nf-theme', t);
  } catch(e){}
})();`,
          }}
        />
        <script
          dangerouslySetInnerHTML={{
            __html: `
/* 清除所有 Service Worker——说书人 Storyloom 不需要离线缓存 */
if('serviceWorker' in navigator){
  navigator.serviceWorker.getRegistrations().then(function(regs){
    regs.forEach(function(r){ r.unregister(); });
  });
}`,
          }}
        />
      </head>
      <body className="min-h-full flex flex-col">
        <noscript>
          <div style={{ padding: "1.5rem", textAlign: "center", color: "#F8F7F2", background: "#0E1424", fontFamily: "system-ui, sans-serif" }}>
            本应用需要启用 JavaScript 才能运行。请在现代浏览器中开启 JavaScript 后访问 说书人 Storyloom。
          </div>
        </noscript>
        <SystemStatusBanner />
        <NewBuildBanner />
        <ToastProvider>
          <GlobalAudioBar />
          <ShortcutProvider>{children}</ShortcutProvider>
        </ToastProvider>
        <CommandPalette />
      </body>
    </html>
  );
}
