<!-- badges -->

[![License](https://img.shields.io/github/license/huanweide/novel-smith)](LICENSE) [![CI](https://github.com/huanweide/novel-smith/actions/workflows/ci.yml/badge.svg)](https://github.com/huanweide/novel-smith/actions/workflows/ci.yml) [![Stars](https://img.shields.io/github/stars/huanweide/novel-smith)](https://github.com/huanweide/novel-smith/stargazers) [![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)](https://github.com/huanweide/novel-smith/pulls)

<!-- /badges -->

<p align="center">
  <img src="assets/banner.svg" alt="Novel Smith">
</p>

<h1 align="center">🔨 Novel Smith</h1>

<p align="center"><strong>An AI writing workshop for long-form web novels — running entirely on your own machine.</strong></p>

<p align="center"><a href="README.md">中文</a> · <strong>English</strong></p>

> **Writing a long novel with AI usually falls apart halfway.** Around chapter 30 the protagonist turns into a different person, the clue you planted in chapter 12 is never picked up again, and the prose gets thinner every chapter. Novel Smith puts **AI drafting + tiered memory + a creative workshop** on your computer: AI helps you write from a single spark all the way to a finished book, characters stay consistent past chapter 100, settings file themselves, and you can step in and take over at any moment. **Not one byte of your unpublished manuscript ever leaves your machine.**

`AI writing` · `long-form web novels` · `creative workshop` · `tiered memory engine` · `Local-First` · `zero upload · data stays on your device` · `optional offline quality check`

[![Next.js](https://img.shields.io/badge/Next.js-16-000000?style=flat-square&logo=nextdotjs&logoColor=white)](https://nextjs.org) [![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)](https://react.dev) [![TypeScript](https://img.shields.io/badge/TypeScript-007ACC?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org) [![SQLite](https://img.shields.io/badge/SQLite-local-003B57?style=flat-square&logo=sqlite&logoColor=white)](https://www.sqlite.org) [![LLM](https://img.shields.io/badge/LLM-DeepSeek%20%2F%20OpenAI%20compatible-4D6BFE?style=flat-square)](https://platform.deepseek.com) [![Local-First](https://img.shields.io/badge/Local--First-zero%20upload-22C55E?style=flat-square)](https://github.com/huanweide/novel-smith)

**One-line idea → explore the setting → auto-fill the files → batch-write → export a book**

<p align="center">
  <img src="docs/screenshots/首页-两道门-主题暗肤.png" alt="Novel Smith home — build a world first, then decide: write it as a book, or step inside" width="820">
</p>

<p align="center">
  <a href="https://wbapp-fhrzoayg7znry5aqqsyov8.app.workbuddy.host/?sharecode=BU3MJIO66W"><b>▶ Live demo (UI walkthrough · no install · bring your own API key for AI)</b></a>
  &nbsp;·&nbsp;
  <a href="#quick-start"><b>🚀 One command to run locally</b></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/huanweide/novel-smith/releases/latest"><b>💻 Desktop app — download & go</b></a>
</p>

> ⚡ **Don't want to install Node or touch a terminal?** Grab the desktop build, double-click to install → [GitHub Releases · latest](https://github.com/huanweide/novel-smith/releases/latest) (installer only; updates itself after install). It is unsigned, so Windows SmartScreen will flag it on first run — just click **More info → Run anyway**.

---

## Why Novel Smith

### 🧠 Write 100 chapters without breaking character

A **tiered memory engine** keeps the last 4 chapters in full text, the 3 before those as summaries, and older chapters as AI-compressed facts — with S/A/B/C event decay (S is permanent, C is cleared after 5 chapters). On top of that, **whole-book consistency review** cross-checks every setting fact across all chapters with an LLM, catching the kind of drift that looks perfectly fine in any single chapter — "the ledger was gifted away in chapter 3, then it's back in the drawer in chapter 9." False positives are suppressed with explicit rules and chapter-number anchors. This is the biggest difference from a plain "let AI write for me" setup.

### 🔒 Unpublished work never leaves your machine

Everything lives in a single local SQLite file (`./data/novelforge.db`). Your manuscript and API key stay on your device — no account, no cloud, no telemetry. Backing up is just copying that file.

### 🎨 Creative Workshop — 17 built-in starter presets

Writing styles, worldviews, character cards, and world-book templates can be applied in one click, so beginners can start immediately. Presets are seeded on first open and synced to the latest version on upgrade (idempotent, no duplicates).

### 🎮 Game Mode — step into the world you wrote

You don't have to write a novel first. In the dedicated world-setting page, chat with the AI to establish the tone, rules, geography, factions, the cost of power, who you play, and an event that already happened. Every step explains *why* it's asked and what it's for; usable results become candidate cards you accept with a click. The game only starts once the world is solid, and the opening follows what you established. Already written a book? Use it as the world's foundation.

### 🎨 Eight interface themes, switched app-wide in one place

Paper & Cinnabar / Warm Paper / Deep Jasmine Night / Dracula / Ink-Gold Study / Nordic Night / Tokyo Night / Catppuccin Mocha — one switch re-skins the home, workbench, game mode, and explore page together. Every palette passes an automated WCAG contrast guard (106 cases across 15 palettes), so dark skins never blur text.

<p>
  <img src="docs/screenshots/主题画廊-八档.png" alt="Theme gallery: eight palettes" width="760">
</p>

### 🗺️ Zoned, nested map + AI-illustrated places

The gamebook map is organized by administrative tiers (world › domain › state › city › place), grouped into labeled zones. Clicking elsewhere is travel; clicking where you stand is entering. Each place can get an AI-generated portrait (toggle in Settings).

![Zoned nested map](docs/screenshots/游戏地图-分区嵌套.png)

### 🖌️ Drawing center — every image in one place

Places / characters / items in three columns with select-all, one-click generate, and one-click re-roll, each with a confirmation state. Auto-illustration can be enabled per category; images are stored by name hash, so renaming never triggers a repaint.

### 🎲 Gamebook Mode — first-person, inside your own novel

Turn a finished book into a first-person interactive world: a grid map shows who is where, character cards in the style of *Legend of Neverland / Ghost Valley* expose info and let you act (talk, gift, steal, observe, threaten, plus six custom signature moves), foreshadowing is tracked across five states, and storylines and a cross-chapter chronicle grow on their own. **Choosing an action only means you *try* it** — the process is written into the prose and the outcome is decided by what the text actually says; nothing is settled until it lands, and you can still change course next turn. Investigation has four layers (observe / ask around / sense / dig deeper): most of the time you only get subjective impressions like appearance and aura, cultivation is only readable when yours is higher, and background has to be earned through conversation. Minor NPCs don't get cards; dead characters leave the stage but their cards always remain openable.

### 📚 Fanfic — keep the original world, add yourself

Import an original work (or start from the built-in example preset). Only characters and world cards are extracted — profiles, locations, factions, power systems, and butterfly-effect rules; **the original plot text is left untouched**. Then say who you play and where you step in, and continue as a novel or start a gamebook session in the same world from one entry point.

![Fanfic setup — import the original, then choose novel or gamebook](docs/screenshots/同人小说-原作先行.png)

### 📋 Settings that grow themselves

After each chapter, characters, locations, and factions are extracted automatically into character cards and world-book entries (15 deterministic categories), with a relationship graph you can view in one click — no notebook required.

### 📤 One-click export

Export to TXT, Markdown, HTML, EPUB, or DOCX — all packaged locally.

### 🔍 (Optional) offline quality check

12 local rules flag, sentence by sentence, "what sounds like AI, why, and how to fix it" — no network, no model calls, no cost. It's a quality aid, not the point; you can skip it and export straight away.

---

## Who is this for?

**Novel Smith fits you if:**

- You're writing (or want to write) a medium-to-long web novel and need to maintain characters, foreshadowing, and worldbuilding over the long run;
- You've tried AI writing before and got burned by "it forgets everything by chapter 30";
- You don't want unpublished drafts uploaded anywhere;
- You want the "AI does the work, you make the calls" collaboration — not a soulless one-click book.

**Maybe hold off if:**

- You just want one prompt to spit out an entire novel (that isn't realistic, and we deliberately don't do it);
- You don't want to run anything locally or touch `npm` — start with the [live demo](https://wbapp-fhrzoayg7znry5aqqsyov8.app.workbuddy.host/?sharecode=BU3MJIO66W) to explore the UI and workflow (create projects, import settings, run local checks); **AI generation needs your own API key in Settings**, and the shared demo instance does not guarantee data persistence — to keep private drafts, run locally or deploy your own instance (below);
- You only write one-off short copy, social posts, or similar throwaway text.

**Current version: v3.2.2** · zero-config local SQLite · 17 built-in starter presets · 176 API routes · 4806 tests · 5 themes · MIT licensed

---

## Quick start

### The easy way (one command)

```bash
npm run dev:db
```

Then open `http://localhost:3001` in your browser.

### Step by step

```bash
git clone https://github.com/huanweide/novel-smith.git
cd novel-smith
cp .env.example .env          # local SQLite by default, no edits needed
npm install                   # installs dependencies, including native better-sqlite3
npm run dev:db                # create tables + start
# open http://localhost:3001
```

```text
$ npm run dev:db
✔ .env generated (DATABASE_URL="file:./data/novelforge.db")
✔ Prisma schema synced to ./data/novelforge.db
✔ 17 built-in starter presets seeded
  ▲ Next.js 16.3.8
  - Local:   http://localhost:3001
  ✓ Ready in 2.4s
```

> All data lives in `./data/novelforge.db` — a single local file, with no external database service. Both `.env` and `/data/` are git-ignored, so nothing gets uploaded to GitHub.

### Try it without an API key

```bash
npm run dev:db     # then open http://localhost:3001/detector
```

The AI-trace detector is a pure local rule engine that tells you, sentence by sentence, "why it sounds like AI and how to fix it." It's an optional aid — exporting your draft without ever using it is completely fine. Word count, consistency checks, foreshadowing tracking, character graphs, book dissection, and Word/EPUB export also need no key.

### Configure your first LLM provider

1. Top-right **Settings** → choose a provider (**SiliconFlow** is recommended: affordable in China, full DeepSeek support).
2. Enter your API key → click **Test connection** → confirm success → **Save settings**.

| Provider | Get a key | Indicative price | Recommended model |
| --- | --- | --- | --- |
| SiliconFlow | [siliconflow.cn](https://siliconflow.cn) | ~¥0.001 / 1K tokens | `deepseek-ai/DeepSeek-V4-Flash` |
| DeepSeek | [platform.deepseek.com](https://platform.deepseek.com) | ~¥0.002 / 1K tokens | `deepseek-v4-flash` |
| OpenAI | [platform.openai.com](https://platform.openai.com) | ~$0.005 / 1K tokens | `gpt-4o` |
| Groq | [console.groq.com](https://console.groq.com) | free tier | `llama-3.3-70b-versatile` |
| Custom | any OpenAI-compatible service | varies | varies |

---

## Optional: your own hosted instance (Vercel + Turso)

Want a permanently online version whose data is entirely yours? Three free tiers (GitHub + Vercel Hobby + Turso Free) are enough — one database per person. You'll need a GitHub account (to fork this repo), a [Vercel](https://vercel.com) account, and a [Turso](https://turso.tech) account.

```bash
turso db create novel-smith          # create the database
turso db show novel-smith --url      # get the libsql://... address
turso db tokens create novel-smith   # get an access token
```

Fork this repo → in Vercel choose **Add New Project → Import** and select your fork → set three environment variables:

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | the `libsql://...` address you just got |
| `DATABASE_AUTH_TOKEN` | the token you just got |
| `ALLOW_PUBLIC` | `true` (allow public access) |

Click **Deploy** — in about two minutes you'll have `https://<your-project>.vercel.app`, a Novel Smith instance that is entirely yours. Your data lives in your own Turso database, so Vercel restarts won't lose it. The storage layer routes by `DATABASE_URL` protocol: `file:` uses local better-sqlite3, `libsql://` / `https:` uses the pure-JS cloud driver.

> If you deploy publicly, set `ALLOW_PUBLIC=true` together with `ALLOW_PUBLIC_TOKEN=<a long random string>`. Note that the built-in `/api/*` guard is an IP/network allowlist, **not** authentication — see the project's security docs for details.

---

## Honest boundaries

- **Not a full-auto book machine** — every chapter outline and body needs your sign-off. You are the author; this is the workbench.
- **No key needed only for detection** — AI generation, continuation, and polishing require your own key; detection, consistency checks, foreshadowing tracking, and export are always free and offline.
- **No guarantee of passing review** — the rule engine only reduces "AI-ness"; it predicts no specific platform's algorithm.
- **Never writes for you** — the quality checker only flags traces and gives suggestions; even the one-click fixes run only when you explicitly click them.
- **Not an online service** — no account, no cloud sync, no "members unlock more chapters."

MIT licensed — see [LICENSE](LICENSE).

---

## Star

🔨 If this workshop helped you finish a story, **give it a Star** so more long-form writers can find it.

[![Star](https://img.shields.io/github/stars/huanweide/novel-smith?style=social)](https://github.com/huanweide/novel-smith/stargazers)

[![Star History Chart](https://api.star-history.com/svg?repos=huanweide/novel-smith&type=Date)](https://star-history.com/#huanweide/novel-smith&Date)

> Novel Smith · an AI novel workshop · Local-First · your data stays yours
