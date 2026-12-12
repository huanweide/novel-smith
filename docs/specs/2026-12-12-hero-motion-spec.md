# 首页 Hero 动效规格（2026-12-12）

> 用户口径：不要两套、不要逐端适配；一块结构 + 一套令牌，动效在同一条时间轴上。

## 一、技术路径（从底层到表面）

| 层 | 落点 | 说明 |
|---|---|---|
| 令牌 | `html.theme-*` 里的 `--nv-*` | 颜色、圆角、边线全来自这里；动效只吃 token，不吃主题名 |
| 透视 | `.yb-float { perspective: 1200px; perspective-origin: 50% 40% }` | 3D 的"镜头"放在容器上，卡片自己只做 `rotateY/rotateX` |
| 姿态 | `pointerToTilt(px, py, rect)` → `rotateY(deg) rotateX(pitch)` | **没有点击**：指针在卡片内的位置连续决定角度（左右 ±18°、上下 ±10°），移到哪边就往哪边倒，移开回正 |
| 亮度 | `tiltIntensity(deg)` → CSS 变量 `--yb-tilt` | 拧得越偏，卡片顶光越强（`.yb-term::after` 的径向渐变透明度） |
| 悬浮 | `.yb-term:hover / .is-hot` | 边框转 accent、外发光、内顶光、`brightness(1.04)`；**始终悬浮**：指针在卡片上时漂移照旧（周期放慢到 22s），倾倒与漂浮互不打断 |
| 漂移 | `@keyframes ybFloat` | ±6px / 18s ease-in-out alternate；reduced-motion 直接关 |
| 落字 | `.yb-char` + `@keyframes ybChar` | 逐字从上方 −28px、带 rotateX(28deg) 与 blur(5px) 落下，28ms/字，0.55s 一个 |
| 叠升 | `.yb-stat-num` + `@keyframes ybStackRise` | 2000 万字从 0 计数（`CountUp`），字身 `translateY(30px)+blur(8px)` 升上来 |
| 蓝光 3D | `.yb-glow3d` | 三层错位 text-shadow + 两层 `--nv-info` 光晕，配合上面的叠升形成"从零升起并叠加"的观感 |

### 为什么不是两套

- 结构：`components/home/home-hero.tsx` 唯一，`h1` 唯一；
- 样式：`.yb-*` 段内不允许出现 `html.theme-*` 与写死色值（有测试）；
- 主题只做一件事：换 `--nv-*` 的值。

## 二、时间轴（刷新后 0–2.6s）

| 时间 | 事件 |
|---|---|
| 0ms | 胶囊升起 |
| 120–1100ms | 标题三行逐字落下（28ms/字） |
| 420ms | 副文升起 |
| 540ms | 两个 CTA 升起 |
| 660ms | 体量条升起（300 万字 / 100 万字 / 数十条世界线） |
| 820ms | 2000 万字叠升，计数 2.2s 内跑完 |
| 720ms | 两扇门升起 |
| 820ms+ | 六张能力卡依次升起（60ms/张） |

## 三、可访问性

- `prefers-reduced-motion: reduce`：落字/漂移/叠升/芯片弹出全部关闭，直接给终态；
- 终端是 `role="img"` + `aria-label`（"悬浮中，向右倾倒 16.46°"），没有任何点击语义；
- `CountUp` 在无 `matchMedia` / 无 `IntersectionObserver` 环境降级为终值，不抛错。

## 四、验收

```bash
npx vitest run src/components/home src/app/mode-doors.test.ts
npx tsc --noEmit
npm run build
```

截图：`taste/_after/m-hover.png`（悬浮高亮）、`m-tilt.png`（右转 12° 的 3D 姿态）、`m-fall.png`（落字中）。


## 第十轮修订（2026-12-12 18:1x，架构审查后）

**唯一驱动**：`src/components/home/tilt-driver.ts`
- 事件只有一处：`document` 上的 `pointermove`（被动），只受"指针是否在卡片矩形 ±32px 内"约束；
  不再依赖漂浮动画的抖动、负 margin 命中盒或某一层元素是否收到事件。
- 数学只有一处：`pointerToTilt()`（左右 ±22°、上下 ±10°、离开中线最小 5°）。
- 时间只有一处：指数逼近 `1 - e^(-lerp·dt/1000)`，与帧率无关；离开 120ms 回正（hover intent）。
- 输出只有一处：四个 CSS 变量 `--yb-deg/--yb-pitch/--yb-lift/--yb-scale`（外加 `--yb-tilt` 给顶光）。
- CSS 里 `.yb-term` 用这些变量拼 transform，**不再有 transition: transform**（此前 rAF 与 CSS 过渡叠成两层平滑）。

**验收（唯一标准：真实鼠标悬停跟随 3D）**

| 层 | 断言 |
|---|---|
| 数学层 `tilt-driver.test.ts` | 右缘推 60 帧 → `deg>19 且 ≤22`、`lift>20`、`scale>1.01`；左缘为负；越界 120ms 后回 0；越界一瞬又回来不回正；destroy 后不再响应 |
| 接线层 `hero-unified.test.tsx` | 对 `document` 派发 pointermove → `--yb-deg` 是角度且绝对值 >10、`--yb-lift` >5 |
| 真实浏览器（Playwright，默认设置） | 鼠标到卡片 90% 处：`--yb-deg=18.60deg`、`--yb-lift=28.6px`、`--yb-scale=1.020`；移到页面左上后 `0.00deg / 0.0px` |
