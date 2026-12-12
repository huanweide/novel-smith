/* 说书人 · 静态界面预览
 * 纯前端、零依赖、零网络请求：所有人物、剧情、回复均为内置虚构示例。
 * 不保存输入，刷新即还原；真实 AI 生成与存档请下载桌面版。
 */
(function () {
  "use strict";

  var app = document.getElementById("app");
  var toastEl = document.getElementById("toast");
  var toastTimer = null;

  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove("show"); }, 2600);
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  /* ───────── 内置示例数据（虚构） ───────── */
  var WORLD = {
    title: "青崖纪",
    chapter: "第一章 · 雨夜残页",
    hero: "沈砚",
    heroInitial: "沈",
    people: [
      { name: "周捕头", initial: "周", color: "#3E5546", role: "青崖镇捕头", relation: 62, mood: "警觉" },
      { name: "苏晚晴", initial: "苏", color: "#7A4A44", role: "药庐医师", relation: 71, mood: "担忧" },
      { name: "沈伯远", initial: "沈", color: "#5B5442", role: "沈家族老", relation: 18, mood: "疏远" }
    ]
  };

  var NOVEL_PARAS = [
    "雨落到后半夜才小了些。青崖镇的石板路被洗得发亮，沿街铺面早早就上了门板，只有更夫的灯笼在巷口一晃一晃。",
    "沈砚把斗笠压低，贴着墙根走。袖中那页残纸被体温焐得发软，纸上只剩半行字：「……矿道第七桩，勿让周家先行。」",
    "他原以为这只是一封寻常的旧信。直到傍晚，矿上又抬出一个人，浑身湿透，脸上没有伤，像是被什么东西活活吓破了胆。",
    "药庐的灯还亮着。苏晚晴推门出来时，手里端着一碗黑沉沉的药汤，看见他，脚步顿了一下。",
    "「你不该来。」她把药碗搁在窗台上，声音压得很低，「下午周家的人来问过你。」",
    "沈砚没有摘斗笠：「问我什么？」",
    "「问你三天前是不是去过旧渡口。」她看了一眼他的袖口，「还问，你手里是不是多了一张纸。」"
  ];

  var GAME_PARAS = [
    "城西的雨带着铁锈味。你站在矿道口外的老槐树下，听见里面传来水滴落在石板上的声音，一下，又一下。",
    "周捕头比你先到。他带着两个差役，灯笼照出他紧绷的下颌。「你信里说的命案，人在哪儿？」",
    "你还没来得及回答，矿道深处忽然传来一声闷响，像有什么沉重的东西拖过地面。两个差役对视一眼，谁也没敢先迈步。",
    "周捕头按住刀柄，压低声音：「你若还知道些什么，现在说，还来得及。」"
  ];

  var CHATS = {
    zhou: {
      name: "周捕头", sub: "青崖镇捕头 · 已结识 · 第 3 轮", initial: "周", color: "#3E5546", linked: true,
      messages: [
        { by: "npc", text: "这么晚传音，最好是有要紧事。" },
        { by: "me", text: "你可以过来，我发现了命案。" },
        { by: "npc", text: "城西又出事了？我这就带人过去。" },
        { by: "npc", text: "你报个方位，我抄近道走巷子。" }
      ],
      intent: "他应下了：带人前往城西矿道口（约定 · 待正文演出）",
      replies: [
        "矿道口？……行，我记下了。你别一个人往里走，先守在亮处。",
        "这事我会查。但你若瞒了我什么，到了现场，别怪我翻脸。",
        "先这样，我到了再说。"
      ]
    },
    su: {
      name: "苏晚晴", sub: "药庐医师 · 已结识 · 第 2 轮", initial: "苏", color: "#7A4A44", linked: true,
      messages: [
        { by: "npc", text: "你袖口的伤是新的。别瞒我，进来上药。" },
        { by: "me", text: "小伤。我只想知道，下午周家的人问了你什么。" },
        { by: "npc", text: "问你三天前有没有去过旧渡口。" },
        { by: "npc", text: "我没多说。但他们走的时候，留下了一句话——让你回来后去捕房一趟。" }
      ],
      intent: "她替你瞒下了行踪（好感 +3）",
      replies: [
        "你先把药拿着。周家现在到处找人，你别硬闯。",
        "旧渡口的事，等你愿意说了再告诉我。",
        "我这里暂时安全，你从后门走。"
      ]
    },
    shen: {
      name: "沈伯远", sub: "沈家族老 · 尚未结识", initial: "沈", color: "#5B5442", linked: false,
      messages: [],
      intent: "",
      replies: []
    }
  };

  var currentChat = "zhou";

  /* ───────── 首页 ───────── */
  function renderHome() {
    app.innerHTML =
      '<section class="home">' +
        '<div class="home-grid">' +
          '<div>' +
            '<span class="kicker"><i></i>AI 驱动的世界构建引擎 · v3.5.0 静态预览</span>' +
            '<h1>先造一个世界，<br>再决定写成书，<br>还是<em>走进去</em>。</h1>' +
            '<p class="lead">同一份人物、势力、地理与力量体系。</p>' +
            '<p class="lead-2">写成书，是章纲与正文；走进去，是第一人称的后果。</p>' +
            '<div class="home-actions">' +
              '<button class="btn btn-primary" data-go="#novel">开始写第一章</button>' +
              '<button class="btn" data-go="#game">走进青崖镇</button>' +
            '</div>' +
            '<p class="home-note">本地 SQLite 零配置 · 自带模型 Key · 稿件不出本机</p>' +
          '</div>' +
          '<aside class="continue-card">' +
            '<div class="cc-label"><span>世 界 线 · 进 行 中</span><i></i></div>' +
            '<h3 class="cc-title">《青崖纪》</h3>' +
            '<p class="cc-sub">第一章 · 你扮演 沈砚</p>' +
            '<div class="cc-avatars">' +
              '<span class="mini-ava" style="background:#3E5546">周</span>' +
              '<span class="mini-ava" style="background:#7A4A44">苏</span>' +
              '<span class="mini-ava" style="background:#5B5442">沈</span>' +
              '<span>+2 位在场</span>' +
            '</div>' +
            '<div class="cc-stats">' +
              '<div><b>18</b><small>条世界线</small></div>' +
              '<div><b>3,260</b><small>字正文</small></div>' +
              '<div><b>6</b><small>位人物</small></div>' +
            '</div>' +
            '<p class="cc-quote">「你报个方位，我抄近道走巷子。」</p>' +
            '<button class="cc-link" data-go="#game">继续这一章 →</button>' +
          '</aside>' +
        '</div>' +
        '<div class="doors">' +
          '<button class="door" data-go="#novel">' +
            '<div class="door-top"><span class="door-icon">📖</span><h3>写成一本书</h3><span class="door-no">01 / NOVEL</span></div>' +
            '<p>世界观、主角、冲突、势力、地图——先聊透，再动笔。</p>' +
            '<ul><li>章纲 · 先立结构</li><li>正文 · 逐章推进</li><li>成稿 · 审查后导出 EPUB / DOCX</li></ul>' +
            '<span class="door-more">看看小说工作台 →</span>' +
          '</button>' +
          '<button class="door" data-go="#game">' +
            '<div class="door-top"><span class="door-icon">🎮</span><h3>走进一个世界</h3><span class="door-no">02 / GAME</span></div>' +
            '<p>你上次停在《青崖纪》第一章，雨夜，矿道口。</p>' +
            '<ul><li>地图 · 分区嵌套，点远处是走一趟</li><li>传音 · 先结识，再往来，话会沿关系网传开</li><li>后果 · 动作只是试着去做，由正文落笔</li></ul>' +
            '<span class="door-more">进入第一人称现场 →</span>' +
          '</button>' +
        '</div>' +
        '<div class="home-stats">' +
          '<div><b>100</b><span>章之后，仍记得第 3 章埋的线</span></div>' +
          '<div><b>15</b><span>类世界书，写完自动归档</span></div>' +
          '<div><b>4962</b><span>项自动化测试守住每次发版</span></div>' +
          '<div><b>0</b><span>字节稿件离开你的电脑</span></div>' +
        '</div>' +
      '</section>';
  }

  /* ───────── 小说工作台 ───────── */
  function renderNovel() {
    var chapters = [
      { n: "第一章 · 雨夜残页", on: true },
      { n: "第二章 · 矿道第七桩", sub: "章纲已备 · 未开始" },
      { n: "第三章 · 旧渡口", sub: "伏笔待回收" }
    ];
    app.innerHTML =
      '<section class="workspace">' +
        '<div class="ws-bar">' +
          '<button class="btn btn-sm" data-go="#home">← 退出</button>' +
          '<h2 class="ws-title">青崖纪</h2><span class="ws-sub">小说模式 · 第 1 章</span>' +
          '<div class="seg"><button class="on">旁观</button><button data-demo="上帝视角">上帝</button><button data-demo="群像视角">群像</button></div>' +
          '<span class="spacer"></span>' +
          '<button class="btn btn-sm" data-demo="回退一轮">回退一轮</button>' +
          '<button class="btn btn-sm" data-demo="重写本章">重写</button>' +
          '<button class="btn btn-sm btn-primary" data-demo="结束本章">结束本章</button>' +
        '</div>' +
        '<div class="ws-grid novel-grid">' +
          '<aside class="panel left-col">' +
            '<div class="panel-h">章 节</div>' +
            '<div class="panel-b" style="padding:10px">' +
              chapters.map(function (c) {
                return '<button class="chapter-item' + (c.on ? " on" : "") + '" data-demo="' + esc(c.n) + '">' +
                  esc(c.n) + (c.sub ? "<small>" + esc(c.sub) + "</small>" : "") + '</button>';
              }).join("") +
            '</div>' +
            '<div class="panel-h">本 章 章 纲</div>' +
            '<div class="panel-b"><ul class="outline">' +
              '<li>雨夜回镇，残纸现身</li><li>矿道命案，周家先到一步</li><li>苏晚晴透露旧渡口追查</li><li>章末：捕房传唤</li>' +
            '</ul></div>' +
          '</aside>' +
          '<article class="paper">' +
            '<div class="paper-kicker"><span>卷一 · 青崖雨</span><span>3,260 字 / 第 8 轮</span></div>' +
            '<h2>第一章 · 雨夜残页</h2>' +
            '<div class="paper-tools">' +
              '<button class="btn btn-sm" data-demo="字号设置">字号</button>' +
              '<button class="btn btn-sm" data-demo="时间线位置">位置</button>' +
              '<button class="btn btn-sm" data-demo="本章伏笔">伏笔 3</button>' +
            '</div>' +
            NOVEL_PARAS.map(function (p, i) {
              if (i === 5) {
                return '<p>「你不该来。」她把药碗搁在窗台上，声音压得很低，「下午<span class="hl" data-demo="人物卡：周捕头">周家的人</span>来问过你。」</p>';
              }
              return "<p>" + esc(p) + "</p>";
            }).join("") +
            '<div class="choice-box"><h4>下一步 · 导演建议（仅演示）</h4>' +
              '<button class="choice" data-demo="把建议填入行动框">① 先不回捕房，绕去旧渡口查残纸来路</button>' +
              '<button class="choice" data-demo="把建议填入行动框">② 向苏晚晴追问周家问话的细节</button>' +
              '<button class="choice" data-demo="把建议填入行动框">③ 直接去捕房，试探周捕头知道多少</button>' +
            '</div>' +
          '</article>' +
          '<aside class="right-col">' +
            '<div class="panel" style="margin-bottom:14px">' +
              '<div class="panel-h">人 物 状 态</div>' +
              '<div class="panel-b">' +
                '<div class="field"><h5>沈砚 · 你</h5><p>位置：青崖镇 · 药庐外<br>状态：轻伤 · 警觉</p>' +
                  '<div class="bar"><i style="width:82%"></i></div><small>体力 82</small>' +
                  '<div class="bar"><i class="moss" style="width:64%"></i></div><small>精神 64</small>' +
                '</div>' +
                '<div class="field"><h5>本章到期伏笔</h5><p>· 残纸上的「第七桩」<br>· 三天前的旧渡口之行</p></div>' +
              '</div>' +
            '</div>' +
            '<div class="panel">' +
              '<div class="panel-h">关 系</div>' +
              '<div class="panel-b">' +
                WORLD.people.map(function (p) {
                  return '<div class="rel-row"><span class="mini-ava" style="background:' + p.color + '">' + p.initial + '</span><b>' + p.name + '</b><em>' + p.relation + '</em></div>';
                }).join("") +
              '</div>' +
            '</div>' +
            '<div class="panel" style="margin-top:14px">' +
              '<div class="panel-h">审 稿 提 示</div>' +
              '<div class="panel-b"><div class="review-item">「旧渡口」在第 1 章章纲中已标为未揭露，本章不宜由苏晚晴直接说破。</div>' +
              '<div class="review-item">周捕头此刻应在矿道，不应同时出现在捕房。</div></div>' +
            '</div>' +
          '</aside>' +
        '</div>' +
      '</section>';
  }

  /* ───────── 游戏本 ───────── */
  function renderGame() {
    app.innerHTML =
      '<section class="workspace">' +
        '<div class="ws-bar">' +
          '<button class="btn btn-sm" data-go="#home">← 退出</button>' +
          '<button class="btn btn-sm" data-demo="分区嵌套地图">地图</button>' +
          '<h2 class="ws-title">青崖纪</h2><span class="ws-sub">第一人称 · 第 1 章 · 矿道口</span>' +
          '<div class="seg"><button data-demo="沉浸视角">沉浸</button><button class="on">小说</button><button data-demo="上帝视角">上帝</button></div>' +
          '<span class="spacer"></span>' +
          '<button class="btn btn-sm" data-demo="跑团检定">跑团检定</button>' +
          '<button class="btn btn-sm" data-demo="难度设置">难度：困难</button>' +
          '<button class="btn btn-sm btn-primary" data-go="#chat">传音</button>' +
        '</div>' +
        '<div class="ws-grid game-grid">' +
          '<aside class="rail"><span class="rail-title">青崖镇 · 雨夜</span>' +
            '<button class="on" title="正文">文</button><button data-demo="人物志" title="人物志">人</button><button data-demo="行囊" title="行囊">囊</button><button data-demo="世界簿" title="世界簿">世</button>' +
          '</aside>' +
          '<article class="paper game-main">' +
            '<div class="paper-kicker"><span>卷一 · 矿道第七桩</span><span>第 3 轮 · 你在场</span></div>' +
            '<h2>矿道口</h2>' +
            GAME_PARAS.map(function (p) { return '<p>' + esc(p) + '</p>'; }).join("") +
            '<div class="choice-box"><h4>你 可 以 试 着 做</h4>' +
              '<button class="choice" data-demo="动作将由下一轮正文推演结果（静态预览不生成）">① 把残纸递给周捕头，提出先下矿道看看</button>' +
              '<button class="choice" data-demo="动作将由下一轮正文推演结果（静态预览不生成）">② 隐瞒残纸，只说自己是来查命案的</button>' +
              '<button class="choice" data-go="#chat">③ 先传音给苏晚晴，确认药庐是否安全</button>' +
            '</div>' +
          '</article>' +
          '<aside class="panel game-side">' +
            '<div class="panel-h">此 身</div>' +
            '<div class="panel-b">' +
              '<div class="who"><span class="avatar">沈</span><div><b>沈砚</b><small>旧渡口 · 矿道口外</small></div></div>' +
              '<div class="field"><h5>体力 82 · 精神 64</h5>' +
                '<div class="bar"><i style="width:82%"></i></div><div class="bar"><i class="moss" style="width:64%"></i></div>' +
              '</div>' +
              '<div class="field"><h5>此地人物 · 3</h5>' +
                WORLD.people.slice(0, 2).map(function (p) {
                  return '<div class="person-row"><span class="mini-ava" style="background:' + p.color + '">' + p.initial + '</span><b>' + p.name + '</b><button data-chat="' + (p.name === "周捕头" ? "zhou" : "su") + '">交谈</button></div>';
                }).join("") +
              '</div>' +
              '<div class="field"><h5>行囊 · 2</h5><p>半页残纸 · 火折子</p></div>' +
              '<div class="field"><h5>近事</h5><p>· 周捕头带人赶到<br>· 矿道深处传来异响<br>· 苏晚晴替你瞒下行踪</p></div>' +
              '<div class="side-actions">' +
                '<button data-go="#chat">传音</button><button data-demo="关系谱册">关系</button>' +
                '<button data-demo="人物志">人物志</button><button data-demo="存档与回退">回退</button>' +
              '</div>' +
            '</div>' +
          '</aside>' +
        '</div>' +
      '</section>';
  }

  /* ───────── 传音 ───────── */
  function chatMessagesHtml(chat) {
    if (!chat.linked) {
      return '<div class="msg-sys">你们还不认识，不能直接传音。</div>' +
        '<div class="panel-b" style="text-align:center;padding:36px 24px">' +
          '<p style="color:var(--muted);margin:0 0 16px">需先在剧情里设法结识，由 AI 结合交集、性格与处境推演对方是否愿意来往。</p>' +
          '<button class="btn btn-primary" data-demo="结识推演：正式版会结合剧情给出理由与结果">设法结识</button>' +
        '</div>';
    }
    var html = chat.messages.map(function (m) {
      return '<div class="msg ' + (m.by === "me" ? "me" : "") + '">' +
        '<span class="mini-ava" style="background:' + (m.by === "me" ? "#7A4A44" : chat.color) + '">' + (m.by === "me" ? "沈" : chat.initial) + '</span>' +
        '<div class="bubble">' + esc(m.text) + '</div></div>';
    }).join("");
    if (chat.intent) {
      html += '<div class="intent-card"><b>伏笔已记下</b> · ' + esc(chat.intent) + '</div>';
    }
    return html;
  }

  function renderChat() {
    var chat = CHATS[currentChat];
    app.innerHTML =
      '<section class="workspace">' +
        '<div class="ws-bar"><button class="btn btn-sm" data-go="#game">← 返回现场</button>' +
          '<h2 class="ws-title">传音</h2><span class="ws-sub">微信式会话 · 消息由内置示例演绎</span>' +
          '<span class="spacer"></span><button class="btn btn-sm" data-demo="新建群聊：至少选择两位已结识的人">开群</button>' +
        '</div>' +
        '<div class="chat-shell">' +
          '<aside class="chat-list">' +
            '<div class="chat-list-h">会话 · 3</div>' +
            Object.keys(CHATS).map(function (key) {
              var c = CHATS[key];
              var last = c.messages.length ? c.messages[c.messages.length - 1].text : "尚未结识";
              return '<button class="chat-item' + (key === currentChat ? " on" : "") + '" data-chat="' + key + '">' +
                '<span class="mini-ava" style="background:' + c.color + '">' + c.initial + '</span>' +
                '<span><b>' + c.name + '</b><small>' + esc(last) + '</small></span>' +
                '<span class="time">' + (c.linked ? "第3轮" : "未结识") + '</span>' +
              '</button>';
            }).join("") +
          '</aside>' +
          '<section class="chat-main">' +
            '<div class="chat-head"><b>' + chat.name + '</b><small>' + esc(chat.sub) + '</small></div>' +
            '<div class="chat-scroll" id="chat-scroll">' + chatMessagesHtml(chat) + '</div>' +
            '<div class="chat-input">' +
              (chat.linked
                ? '<textarea id="chat-text" maxlength="200" placeholder="对' + esc(chat.name) + '说……（静态预览不会真的调用 AI）"></textarea>' +
                  '<div class="chat-input-row"><span>Enter 发送 · 回复为预设示例</span><button class="btn btn-primary" id="chat-send">发送</button></div>'
                : '<div class="chat-input-row"><span>未结识的人无法收到传音</span><button class="btn" data-go="#game">回到剧情中结识</button></div>') +
            '</div>' +
          '</section>' +
        '</div>' +
      '</section>';
    scrollChatBottom(false);
  }

  function scrollChatBottom(smooth) {
    var el = document.getElementById("chat-scroll");
    if (el) { el.scrollTop = el.scrollHeight; if (smooth) el.style.scrollBehavior = "smooth"; }
  }

  var replyCursor = {};
  function sendChat() {
    var input = document.getElementById("chat-text");
    if (!input) return;
    var text = input.value.trim();
    if (!text) { toast("先说点什么"); return; }
    var chat = CHATS[currentChat];
    chat.messages.push({ by: "me", text: text });
    input.value = "";
    renderChat();
    scrollChatBottom(true);
    setTimeout(function () {
      if (currentChat !== "zhou" && currentChat !== "su") return;
      var c = CHATS[currentChat];
      if (!c.replies.length) return;
      var idx = replyCursor[currentChat] || 0;
      var reply = c.replies[idx % c.replies.length];
      replyCursor[currentChat] = idx + 1;
      c.messages.push({ by: "npc", text: reply });
      renderChat();
      scrollChatBottom(true);
    }, 650);
  }

  /* ───────── 路由与事件 ───────── */
  function route() {
    var hash = location.hash || "#home";
    if (hash === "#novel") renderNovel();
    else if (hash === "#game") renderGame();
    else if (hash === "#chat") renderChat();
    else renderHome();
    window.scrollTo({ top: 0, behavior: "instant" in window ? "instant" : "auto" });
  }

  document.addEventListener("click", function (e) {
    var goEl = e.target.closest("[data-go]");
    if (goEl) {
      var target = goEl.getAttribute("data-go");
      if (location.hash === target) route();
      else location.hash = target;
      return;
    }
    var chatEl = e.target.closest("[data-chat]");
    if (chatEl) {
      currentChat = chatEl.getAttribute("data-chat");
      if (location.hash !== "#chat") location.hash = "#chat";
      else renderChat();
      return;
    }
    var demoEl = e.target.closest("[data-demo]");
    if (demoEl) {
      toast("静态预览：「" + demoEl.getAttribute("data-demo") + "」需下载完整版体验");
      return;
    }
    if (e.target && e.target.id === "chat-send") sendChat();
  });

  document.addEventListener("keydown", function (e) {
    if (e.target && e.target.id === "chat-text" && e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendChat();
    }
  });

  window.addEventListener("hashchange", route);
  route();
})();
