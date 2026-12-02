# 字幕工作台 · Subtitle Workbench

一个纯浏览器运行的字幕编辑工作台：**一边听看片段一边改字、拖动整数毫秒入出点**，
播放高亮、句表与 Canvas 画面始终来自同一套时间规则与同一个已确认修订；
支持本地视频导入、代码生成带时间标记的测试画面、文字/时间编辑、字素级拆分、
相邻合并、撤销重做、IndexedDB 工程恢复，以及导出本题规定的 JSON 字幕包。

**逐词计时（卡拉OK）**：一句字幕里哪个词正在说由编辑者手工对准，绝不按字符长度平均分配整句时长、
不做语音识别。原文按完整字素边界划为带稳定身份的连续词片（词与显式空白段），全部原文恰好覆盖一次；
每个词有严格正时长的整数毫秒半开区间，按词序不交叠、允许静默间隙且全部位于父字幕范围；
媒体时刻只高亮实际命中的词，间隙/停顿不亮任何词。

技术栈：**React 18 + TypeScript（strict）+ Vite 5 + Canvas 2D + HTMLMediaElement + IndexedDB + Vitest**。
无后端、无账号、无外部服务；所有数据只保存在本机浏览器。

---

## 1. 本地启动

要求：Node.js ≥ 20（开发机已验证 Node 22.14.0 / npm 10.9.2）。

```bash
# 1. 安装依赖（国内网络可使用 npmmirror；本仓库 package.json 未写死源）
npm install

# 2. 开发服务器（默认 http://localhost:5173，监听 0.0.0.0）
npm run dev

# 3. 生产构建（先 tsc 类型检查，再 vite build，输出 dist/）
npm run build

# 4. 本地预览生产包（http://localhost:4173）
npm run preview

# 5. 核心逻辑单元测试（Vitest，纯函数，94 个用例）
npm test            # 单次运行
npm run test:watch # 监听模式

# 6. 仅类型检查
npm run typecheck
```

> 依赖安装如遇 npm 家目录权限问题，可加 `npm_config_cache=/tmp/npm-cache`。

## 2. Docker 一键启动（交付物含 Dockerfile / Compose / nginx）

```bash
docker compose up --build
# 打开 http://localhost:8080
```

- 多阶段构建：`node:22-alpine` 内 `npm ci && npm run build`，`nginx:1.27-alpine` 托管 `dist/`。
- Dockerfile 默认使用 `https://registry.npmmirror.com`（可用 build-arg `NPM_REGISTRY` 覆盖）。
- 容器内 nginx 对静态资源与视频/字体文件配置了缓存与 Range 支持，`/` 回退 `index.html`。
- 停止：`docker compose down`。

## 3. 测试账号 / 测试数据

本应用是**纯本地工具，没有登录与账号体系**，因此没有测试账号；数据全部在浏览器 IndexedDB。
题目要求的标准测试夹具已内置为一键示例：

- 打开应用 → 欢迎页点击 **「🧪 载入规范示例 A/B」**（顶栏也有同名按钮）。
- 应用会用 Canvas + MediaRecorder **代码生成一段恰好 5000ms、烧录时间戳/秒区间刻度/时间尺的 WebM**
  （首次约录制 5 秒，之后 Blob 存入 IndexedDB 复用），并载入规范字幕：

  | 句 | id | 区间 [startMs, endMs) | 原文 |
  | --- | --- | --- | --- |
  | A | `cue-A` | `[0, 1000)` | `A 句：从零毫秒开始` |
  | B | `cue-B` | `[2000, 3000)` | `B 句：两秒位置的标记` |

- 也可点击 **「🎞️ 生成测试画面」** 只生成 5000ms 标记视频；或 **「📁 导入本地视频」** 选择任意浏览器可播放的 mp4/webm/mov（视频 Blob 同样存入 IndexedDB）。
- **「🎤 逐词示例」**（欢迎页/顶栏）载入逐词计时夹具：整句 `[0,2000)`、原文 `A B`，
  词 A `[0,500)`、**显式空白段 `[500,800)`（静默空档，带独立身份、永不高亮）**、词 B `[800,1600)`，
  句尾 `[1600,2000)` 也是静默。可直接验证 t=500/700 无高亮、t=800 亮 B，并在右侧「逐词计时」面板拖动空档边界。
- 自动化验证钩子：页面控制台/Playwright 内可使用 `window.__WB__`（`getState / getVisibleCueId / seek / drag / split / mergeNext / exportPackage / wtInit / wtGet / wtSetRange / wtApplyBoundaries / wtMoveBoundary / wtSplit / wtMerge / wtHighlightAt / wtValidate / wtCapturePreview / wtIsPreviewStale / undo ...`），仅供本机验证。

## 4. 本题规则的实现位置与行为约定

### 4.1 时间与可见性（`src/core/time.ts`、`src/hooks/usePlayer.ts`）

- 媒体时间唯一来源：`Math.floor(video.currentTime * 1000)`，由 `requestAnimationFrame` 每帧读取真实 `currentTime`。
- 可见字幕严格满足 `startMs <= tMs && tMs < endMs`：**恰到出点即消失**（t=1000 时 A 不再显示）。
- 入/出点为**整数毫秒**；`start >= 0`、`end > start`、`end <= 媒体时长`；单轨、**不得重叠**，相邻端点允许（`A.end === B.start`）。
- seek 发起后置「定位中…」徽标，由媒体元素 `seeking/seeked` 事件（配合真实 `currentTime` 校验快速连续 seek）清除；
  **不使用墙钟延迟推算新媒体位置**。暂停状态下拖动时间轴同样直接赋值 `currentTime`，高亮/Canvas/句表全部由当前时间纯函数派生，跳回后不残留上一句。

### 4.2 断行与显示参数（`src/core/layout.ts`、`src/components/SubtitleCanvas.tsx`、`src/hooks/useLayouts.ts`）

- 画幅（16:9 / 9:16 / 1:1 / 4:3 / 21:9，逻辑坐标系长边基准见 `FRAME_SIZES`）、字幕框（对齐/边距/内边距/背景/圆角）、
  字体（内置思源黑体 Noto Sans SC + 系统黑体/宋体/等宽）、字号、最大行数均由用户在右侧面板给定，随工程与导出包保存。
- 字体加载后用 **Canvas 2D `measureText` 实际测量**（`document.fonts.load` + `fonts.ready` + `loadingdone`，并有 2.5s 兜底）；
  字体晚就绪时先以回退字体测量并标记 `fontReady=false`，就绪后自动重测、重绘。
- 断行固定**从左到右贪心尽量装满**；用 `Intl.Segmenter` grapheme 粒度切分，**绝不拆开显示字素**
  （`e + U+0301` 组合簇、emoji ZWJ 序列整体保留）。
- ASCII 词（连续 ASCII 非空白字素）默认整体在词边界换行；**仅当该词自身宽度超过整行可用宽度时，才按字素逐字符拆**。
- 显式 `\n`（合并产生）为硬换行；原文永不删字、缩字。
- 行数 `> maxLines` 时布局标记 `overflow`：Canvas 红框提示、句表面板与导出校验报告超限，
  **导出按钮被阻止并列出超限句**，不自动删改文字。
- Canvas  backing store 为画幅逻辑分辨率，CSS 盒按 `object-fit: contain` 计算出的视频实际矩形对齐，保证字幕与画面同位。

### 4.3 拆分 / 合并 / 来源关系（`src/core/cues.ts`、`src/components/SplitDialog.tsx`）

- 拆分必须同时满足：拆分时刻为**严格内部整数毫秒** `start < splitMs < end`；文本边界为**严格内部字素边界** `0 < g < graphemeCount`
  （对话框以字素芯片 + 间隙按钮 + 滑块选择，实时预览左右文）。
- 两个子句写入 `source: { kind:'split', parentId, rootId, splitTimeMs, graphemeIndex }`，保留来源关系；可 Ctrl+Z 撤销。
- 合并只接受**轨道连续且时间端点严格相等**的两句，合并文本为 `` `${a.text}\n${b.text}` ``（连接**原文**而非显示行），
  记录 `source: { kind:'merge', childIds }`。句表每行有「合并下句」，编辑器中有相邻合并按钮（不满足时禁用并说明）。

### 4.4 整句拖动与冲突策略（`src/core/drag.ts`、`src/components/Timeline.tsx`、`src/components/DragPreviewDialog.tsx`）

- 时间轴上拖动字幕块 = 整句移动：**保持原持续时间、只向后（时间增大）移动**；向前改时用两侧入/出点手柄或数字输入（不重叠才保存）。
- 实现者选定的**默认提交策略为「夹紧（clamp）」**：把选句起点夹到原始顺序紧邻后句允许的最近位置
  （`newEnd <= next.start`，相邻允许）并受媒体末端约束，**其他句时标完全不变**，未必到达指针目标。
- 同时完整实现并测试了题目描述的**「联动推送（cascade）」**：优先到达指针目标，把所有受碰撞后句依次推到前句结束处，
  未碰撞后句保持不动。
- 两种策略在松开拖动后都**先产出完整预演**（每一条受影响句的旧/新区间与 Δms），在确认对话框中可切换策略对比；
  用户点击「确认原子提交」后才一次性写入（单个撤销步）。**联动不是静默副作用**。
- 指针原始目标终点超出媒体末端时，所选方案**整次拒绝**（对话框/Toast 说明），不截短、不删句；提交前还有 `validateTrack` 防御校验。
- 规范样例（媒体 5000，A=[0,1000)、B=[2000,3000)，A 拖到 2500）：
  - 夹紧：**A → [1000,2000)，B 保持 [2000,3000)**；
  - 联动：**A → [2500,3500)，B → [3500,4500)**。
  两组数值均由单元测试固定（`test/drag.test.ts`），浏览器 E2E 也通过真实鼠标拖动与 `window.__WB__.drag` 核验。

### 4.5 撤销 / 恢复 / 导出一致性（`src/state/useProjectStore.ts`、`src/storage/idb.ts`、`src/core/exportPackage.ts`）

- 每次原子提交产生递增 `revision`；打字与滑块连续编辑通过 coalesceKey 合并为一步撤销；Ctrl/Cmd+Z、Ctrl+Shift+Z / Ctrl+Y、按钮均可撤销重做；Ctrl+S 立即保存。
- 文档（含全部字幕、显示参数、修订号）与媒体 Blob 存 IndexedDB（库 `subtitle-workbench`，store `kv` / `blobs`），
  编辑后 500ms 防抖自动保存；重开页面出现「恢复工程」卡片，恢复后连同媒体 Blob 一起还原。
- 导出的 `subtitle-package/v1` JSON 绑定**点击导出瞬间捕获的文档修订快照**：导出过程中继续编辑产生的新修订不会进入该包
  （`test/export.test.ts` 覆盖快照解耦）。包内保存原文（含 `\n`）、全部显示参数、测量字体说明与每句断行结果；
  重读工程/换字体会**重新测量**，包内 `measurement.note` 明确不承诺跨字体像素完全一致。
- 导出前做轨道校验 + 行数超限校验，`validation.publishable=false` 时阻止下载。

### 4.6 逐词计时 / 卡拉OK（`src/core/wordTiming.ts`、`src/components/WordTimingPanel.tsx`、`SubtitleCanvas.tsx`）

- **分词与身份**：选中一句后点「按字素边界分词」，原文按 `Intl.Segmenter` 字素边界切成有序词片：
  `word`（可高亮）与 `space`（显式空白段，空格/制表/换行，永不高亮）。词片字素区间首尾相接，
  拼接后与原文逐字素相等——**原文恰好被覆盖一次**（`assertTextCoverage` 防御性校验）。每个词片有稳定 id。
- **两种等价表示，开发者可任选**：
  - **逐片显式区间**：每个词片单独编辑 `[startMs,endMs)`，**可以直接留静默空档**；编辑时核相邻关系，
    与已计时邻居交叠即拒绝，绝不伸长相邻词去填沉默。
  - **递增边界数组**：长度为词片数 + 1、整数严格递增、整体位于父句内，一次派生全部区间（共享边界）。
    共享边界拖动同时更新左片出点/右片入点；词始终保持严格正时长，空白段可被压到零长度。
    当词片间出现无词片承担的空档时，边界数组表示自动不可用（`getBoundaryArray` 返回 null）——
    **沉默必须建成带身份的独立无高亮段，不能伪造全程连续**。
- **高亮规则**：`highlightedSegmentAt` 是唯一权威——词满足 `startMs <= t < endMs` 才高亮；
  半开出点即灭；静默间隙、空白段、未计时词一律返回 null；合并保留的词内部停顿（`pauses`）命中时也不高亮。
  Canvas 按排版引擎输出的逐字素落位（`detailedLines`）对命中词片覆盖的字素换高亮色，其余字素保持原色。
- **拆词**：必须由用户同时给出**严格内部字素边界**与**严格内部整数毫秒时刻**，左片保留原 id、右片新 id，
  两片在拆分时刻连续。**合词**：仅允许相邻词（中间至多一个空白段，空白被吸收进合并词）；
  若两词间有静默，静默保留为词内部 `pauses` 停顿标记，命中停顿时不高亮，不伪造成连续高亮。
- **文字变更的身份复用**：改字后只复用「身份与文本均未变」且前后缀位置一致的词片时标；
  变化范围重新分词为未计时词片并把整句置 `pending`（`pendingRange` 标出待处理字素区间）。
  **重复同词不会因文字相同就继承另一处的时标**。
- **联动一致性**：父句入出点缩短 → 词片夹紧到新范围，被裁剪/越界者进入待计时且阻止发布；
  整句拖动（clamp/cascade）→ 词片与停顿标记整体等距偏移；句拆分 → 词时标沿同一字素边界/时刻切开；
  句合并 → 两段词片保留身份与绝对时标，接缝 `\n` 建为显式空白段。
- **未解决映射不发布**：`pending`、未计时词、越界、交叠都会进入导出包
  `validation.wordTimingIssueCueIds` 并使 `publishable=false`，导出按钮被拦截。
- **旧预览晚到**：`window.__WB__.wtCapturePreview` 捕获带修订号的预览令牌，文档再提交后
  `wtIsPreviewStale` 判定旧令牌过期；过期预览不得发布，发布只认当前修订快照。
- 面板内词片条按父句时间比例渲染词（蓝）/空白（斜纹）/命中（金黄），边界手柄可真实鼠标拖动；
  时间轴字幕块内有同源的词片迷你条，媒体播放时命中 pip 与 Canvas 高亮同步。

### 4.7 JSON 字幕包结构（`format: "cc-subtitle-workbench/package"`, `schemaVersion: 1`）

```jsonc
{
  "format": "cc-subtitle-workbench/package",
  "schemaVersion": 1,
  "revisionId": "rev-3",
  "revision": 3,
  "exportedAt": "2026-12-02T00:00:00.000Z",
  "media": { "name": "...webm", "durationMs": 5000, "kind": "sample", "mime": "video/webm", "width": 1280, "height": 720 },
  "display": {
    "aspect": "16:9",
    "frame": { "width": 1920, "height": 1080 },
    "fontFamilyId": "noto-sans-sc",
    "fontString": "700 46px \"Noto Sans SC\", ...",
    "fontSize": 46, "maxLines": 2, "lineHeightRatio": 1.4,
    "box": { "marginXRatio": 0.06, "align": "bottom", "paddingX": 28, "bgOpacity": 0.55, /* ... */ }
  },
  "measurement": { "engine": "canvas2d-measureText", "fontReady": true, "note": "..." },
  "timingRule": {
    "unit": "integer-ms",
    "visibleCondition": "startMs <= floor(currentTime*1000) < endMs",
    "trackCount": 1, "overlapAllowed": false, "adjacentEndpointsAllowed": true
  },
  "wordTimingRule": {
    "enabled": true,
    "unit": "integer-ms",
    "highlightCondition": "word.startMs <= floor(currentTime*1000) < word.endMs 且不在内部停顿内",
    "gapsNeverHighlight": true,
    "speechRecognition": "none",
    "coverage": "segments 按字素边界恰好覆盖原文一次"
  },
  "cues": [
    {
      "id": "cue-K", "startMs": 0, "endMs": 2000, "durationMs": 2000,
      "text": "A B",
      "source": { "kind": "original" },
      "wordTiming": {
        "status": "resolved",
        "segments": [
          { "id": "wseg-k-a", "kind": "word", "text": "A", "graphemeStart": 0, "graphemeEnd": 1,
            "startMs": 0, "endMs": 500, "durationMs": 500, "timed": true },
          { "id": "wseg-k-gap", "kind": "space", "text": " ", "graphemeStart": 1, "graphemeEnd": 2,
            "startMs": 500, "endMs": 800, "durationMs": 300, "timed": true },
          { "id": "wseg-k-b", "kind": "word", "text": "B", "graphemeStart": 2, "graphemeEnd": 3,
            "startMs": 800, "endMs": 1600, "durationMs": 800, "timed": true }
        ]
      },
      "layout": { "lineCount": 1, "maxLines": 2, "overflow": false,
                  "lines": [ { "text": "A B", "widthPx": 512.3 } ] }
    }
  ],
  "validation": { "trackIssues": [], "overflowCueIds": [], "wordTimingIssueCueIds": [], "publishable": true }
}
```

## 5. 目录结构

```
src/
  core/            纯领域逻辑（与 React/DOM 解耦，可单测）
    types.ts       类型、默认显示参数、字体选项、画幅尺寸、font 字符串
    time.ts        currentTime→ms、可见性、轨道校验、坐标换算、时间码
    grapheme.ts    Intl.Segmenter 字素切分与边界拆分
    layout.ts      贪心断行 + ASCII 词超长逐字素拆 + 超限标记
    drag.ts        clamp / cascade 两路拖动规划与预演（词时标随整句等距偏移）
    wordTiming.ts  逐词计时：分词/覆盖校验/显式区间/边界数组/拆词/合词/停顿/身份复用/高亮/导出
    cues.ts        入出点编辑、拆分、合并、删除、新增、修订号（联动词时标）
    exportPackage.ts  JSON 字幕包构建与下载（未解决词时标阻止发布）
    sample.ts      5000ms A/B 规范示例与空白工程
    testPattern.ts Canvas 时间标记画面绘制 + MediaRecorder 生成 + Canvas 测量器
    uid.ts
  state/useProjectStore.ts  文档状态、撤销/重做（合并）、Toast、IDB 自动保存
  hooks/usePlayer.ts        video ref、rAF 时间同步、seek 定位状态机、播放控制
  hooks/useLayouts.ts       字体就绪与布局 memo
  lib/layouts.ts            共享测量器 + 按文档计算布局（预览/导出同路径）
  storage/idb.ts            IndexedDB kv / blobs 存储
  components/       Header / WelcomeOverlay / PlayerStage / SubtitleCanvas /
                    Transport / Timeline / CueList / CueEditor / WordTimingPanel / SettingsPanel /
                    DragPreviewDialog / SplitDialog / ToastStack
  App.tsx          接线、快捷键、导出快照、window.__WB__ 验证钩子
  main.tsx         入口（引入内置 Noto Sans SC 400/700）
  styles.css
test/              Vitest：time / grapheme / layout / drag / cues / export / wordTiming（92 用例）
e2e/browser-check.mjs  真实浏览器 Playwright 验证脚本（可选，见下）
Dockerfile / docker-compose.yml / nginx.conf / .dockerignore
```

## 6. 验证方式与实际执行结论

> 以下结论均为本工作区中**实际执行**的结果（环境：Debian 12 容器，Node 22.14.0）。

### 6.1 自动化单元测试

```bash
npm test
```

实际结果：**7 个测试文件、94 个用例全部通过**，覆盖：

- `floorCurrentTimeMs` 取整与非法值；`start<=t<end` 在 999/1000/2000/3000 的可见性；
  相邻端点允许、重叠/负时间/end<=start/超媒体/非整数校验。
- 组合字符 `e+U+0301`、emoji ZWJ 字素完整性与严格边界拆分、无损拼回。
- 贪心断行装满、硬换行、ASCII 词整词换行、ASCII 词宽过整行逐字素拆、
  超长词与 CJK 混排填充、组合簇不拆、超 maxLines 标记 overflow 且不删字。
- **规范样例两路拖动数值**：夹紧 A→[1000,2000)/B 不变；联动 A→[2500,3500)/B→[3500,4500)；
  媒体末端溢出整次拒绝；只向后；联动链遇未碰撞句停止；越界链拒绝；来源字段保留；
  带逐词计时的句被拖动时词片与停顿标记整体等距偏移、相对关系不变。
- 拆分双约束与来源关系；合并相邻/连续性/换行连接原文；时间编辑校验；新增句夹紧。
- 导出包 schema、修订快照与后续编辑解耦、超限/重叠 `publishable=false`、JSON 稳定与字体测量说明。
- **逐词计时（wordTiming，35 用例）**：字素边界分词与原文恰好覆盖；规范夹具 t=500/700 无高亮、t=800 亮 B；
  拖空档右边界到 900 后空档 `[500,900)`、B `[900,1600)`；显式区间留空档/交叠拒绝/零时长拒绝；
  边界数组长度/严格递增/越界校验与空档时不可表示；共享边界拖动与词严格正时长；
  拆词双约束与稳定身份；合词静默保留为停顿标记且停顿不高亮；改字身份复用、重复同词不继承、
  后缀字素平移；父句缩短夹紧/pending/阻止发布；拆分合并往返覆盖；整句平移等距；导出词时标与未解决拦截。

### 6.2 类型检查与构建

```bash
npm run typecheck   # tsc -b，strict + noUnusedLocals，实际通过（exit 0）
npm run build       # tsc -b && vite build，实际成功：dist/ 产出 index.html、
                    # assets/index-*.js（约 244 kB / gzip 79 kB）、CSS 与 Noto Sans SC 子集字体
```

### 6.3 真实浏览器验证（Playwright + Chromium headless-shell）

在独立目录安装 `playwright@1.49.1` 与 chromium-headless-shell（本容器缺少的系统运行库以
`apt-get download` + `dpkg-deb -x` 解压到 `/tmp/chrome-libs` 并通过 `LD_LIBRARY_PATH` 注入；
headless-shell 二进制从 Playwright 官方 CDN 下载），对 `npm run preview`（http://127.0.0.1:4173）
运行仓库内 `e2e/browser-check.mjs`（该脚本不进入项目 dependencies）。

**实际运行记录（2026-12-02，Debian 12 容器 / Node 22.14 / Chromium 131 headless-shell）：
仓库脚本 `e2e/browser-check.mjs` 跑通 `90/90 PASS、退出码 0`**，截图保存在
`/tmp/wb-e2e/shots-final4/`（含卡拉OK高亮 `10-karaoke-b-highlight.png`、逐词面板 `11-karaoke-panel.png`）。覆盖结论：

- 欢迎页/一键示例：MediaRecorder 真实生成 5000ms 时间标记 WebM 并载入 A/B；字体就绪态翻转；
  t=0 Canvas 字幕非透明像素 42748，t=1000 恰好出点时 Canvas 像素归零、句表无 active 行。
- 边界与同步：990→A、1000→null（`timeMs=1000`）、2005→B、3005→null；快速 500→2500 连跳后稳定 B、
  定位徽标消失；暂停中真实鼠标拖动时间轴到 2500 高亮为 B；播放 1.6s 后 `currentTime` 前进到 1551ms。
- 拖动策略：真实鼠标拖 A 松开→预演框默认夹紧显示 `0–1000 → 1000–2000（+1000ms）`、仅 1 条受影响行，
  确认后状态精确为 A[1000,2000)/B[2000,3000)、修订 +1，顶栏撤销按钮复原；
  `window.__WB__.drag(...,2500,'clamp'|'cascade')` 精确得到题面两组数值
  （夹紧 A[1000,2000) B 不变；联动 A[2500,3500) B[3500,4500)）；
  UI 切换联动后预览两行（本环境鼠标坐标映射下目标为 2426，结果 A[2426,3426)/B[3426,4426)），
  校验时长保持/相邻/不超末端且提交结果与预览逐值一致。
- 字素拆分：写入 `café世界` 后拆分对话框显示 6 个芯片（组合簇 `é` 为一个芯片），
  边界 4 + 时刻 500 时左预览 `café`（组合记号完整）、右预览 `世界`，确认后三句为
  `[0,500)`/`[500,1000)`/B`[2000,3000)`；点「合并下句」得到 `café\n世界`。
- 导出：真实下载 JSON，`format/schemaVersion/revision` 与当前修订一致（rev=4），
  句子时间/原文逐字一致，`publishable=true`，包含 `display` 显示参数与 `measurement`，
  合并句断行布局为 `["café","世界"]`。
- 工程恢复：刷新后出现恢复卡片，恢复后字幕文本（含 `\n` 合并句）与媒体 Blob（IndexedDB）均还原、时长正确；
  恢复后新增字幕→修订 +1，撤销按钮回退条数与修订；全程浏览器控制台无未预期错误。
- **逐词计时（本轮新增 44 项，共 90 项全通过）**：
  - 「🎤 逐词示例」载入即 `A[0,500)/空白[500,800)/B[800,1600)`；t=499 亮 A、**t=500/700 无高亮**、
    **t=800 精确亮 B**、t=1600 句尾静默无高亮；Canvas `data-active-segment`、`getState().activeSegmentId`
    与时间轴迷你条命中 pip 三处同源。
  - API 与**真实鼠标**拖动共享边界：空档右边界拖到 900/1000 后空档与 B 区间精确联动、B 结束保持 1600，
    修改后 t=899 仍静默、t=900 才亮 B（过程中发现 Toast 浮层截走指针事件的真实缺陷，已把提示层改为
    `pointer-events:none`、边界拖动监听挂到 window 修复）。
  - 显式区间留空档不伸长邻居、交叠被拒绝；含空档时边界数组输入禁用，恢复连续后可一次派生；非严格递增被拒绝。
  - 改字 `A B→hello world` 后整句 pending；边界数组重新计时→拆词 `he/llo` 在 300ms 连续且左片身份稳定；
    非内部字素边界被拒绝；A/B 合并后词内保留 `pauses:[500,800)`，t=500/700 不高亮、t=800 仍亮合并词。
  - 身份复用：`A B→A C` 保留 A 的身份时标、C 为新身份未计时；`A B→B X` 句首 B **不继承**另一处 B 的时标；
    `café 世界 alpha` 等组合字符/跨词粘贴后词片拼接恰好覆盖原文一次；删词 `A B→A` 后剩余词身份时标不变。
  - 父句缩短到 1000ms → 词时标 pending、`wtValidate` 报告问题、导出 `publishable=false` 且列入
    `wordTimingIssueCueIds`；重新解决后导出包含 3 段词时标与 `wordTimingRule`（`speechRecognition:'none'`）。
  - 旧预览晚到：修订变化后旧预览令牌 `wtIsPreviewStale=true`；刷新恢复后词片 id/区间/status 完整还原。

> 说明：E2E 首次运行曾暴露一个真实初始化缺陷——启动 loading 早返回导致 `<video>` 晚于播放器事件
> 监听挂载，`loadedmetadata/seeked` 未绑定（定位态不清除、时长不更新）。已修复为「主树常驻 + 启动屏覆盖层」，
> 并加固无 source 时的 seek 守卫；本轮逐词计时又修复了 Toast 浮层遮挡导致边界拖动手势被截走的问题。
> 这也是坚持做真实浏览器验证的价值。

运行方式（在项目外或安装可选依赖后）：

```bash
# 终端 A
npm run preview
# 终端 B（可选 E2E 依赖；脚本不进入项目 dependencies）
mkdir -p /tmp/wb-e2e && cd /tmp/wb-e2e && npm i playwright@1.49.1
npx playwright install chromium          # 若官方 CDN 慢，可设 PLAYWRIGHT_DOWNLOAD_HOST 镜像
node /workspace/134-feature-3/e2e/browser-check.mjs
# 若 Chromium 缺系统库且无 root，可参考上文解压 deb + LD_LIBRARY_PATH 的方式，
# 或直接在有完整桌面库的环境 / Docker 中运行。
```

### 6.4 人工验收清单（题目点名的易错点）

1. **恰到出点**：把播放头停在某句 `endMs`（如 A=1000）：Canvas 字幕与句表高亮同时消失；停在 999 仍显示 A。
2. **快速跳句**：连续点击不同句行/时间轴位置，最终高亮只落在最后目标句，「定位中」徽标在 `seeked` 后消失。
3. **暂停中拖时间**：暂停状态拖动时间轴，画面字幕随实际 currentTime 切换，不残留上一句。
4. **组合字符拆分**：把文字改成含 `café`（e+组合记号）或 emoji 的句子，拆分对话框中组合簇是一个芯片，拆分后两侧拼回原文。
5. **字体晚就绪**：切换到内置/系统字体时面板显示「字体加载中」，就绪后状态变绿且 Canvas 按新字体重新断行。
6. **导出期间继续编辑**：点击导出后（导出为同步快照构建 + 短字体等待）立即改字，下载的 JSON 仍属于点击时的修订。
7. **拖动冲突**：载入示例拖 A 到 2500，先看预演表；默认夹紧提交得 A[1000,2000)；重载示例再拖并切「联动推送」得 A[2500,3500)/B[3500,4500)。
8. **超限阻止发布**：把最大行数调到 1 或加长文字，Canvas 红框、导出被拦截并提示具体句；恢复后可导出。
9. **工程恢复**：编辑后刷新页面，出现恢复卡片，恢复后字幕、样式与视频都在。
10. **逐词卡拉OK**：载入「🎤 逐词示例」，t=500/700 画面与时间轴均无词高亮、t=800 B 变金黄；
    在右侧面板把空档右边界拖到 900，验证空档变 `[500,900)`、B 变 `[900,1600)` 且结束仍是 1600。
11. **静默不被填平**：显式把某词入点拖后制造空档，导出的词区间保持该空档；尝试交叠编辑会被拒绝。
12. **改字身份**：把 `A B` 改成 `A C`，A 的时标保留、C 进入待计时且导出被拦截；重新计时后恢复可发布。
13. **合词停顿**：合并 A/B 后词内出现 `[500,800)` 停顿标记，播放到停顿时该词不高亮（不是全程常亮）。

---

## 7. 已知边界（如实说明）

- 不适配所有字幕标准（SRT/ASS/VTT 导入导出不在范围）；只产出本题规定的 `cc-subtitle-workbench/package` JSON。
- 单条字幕轨；不做多轨、不做语音识别、不做时间轴波形。
- 代码生成测试画面依赖浏览器 `Canvas.captureStream` + `MediaRecorder`（Chrome/Edge/Firefox 现代版本支持；
  本仓库验证使用 Chromium headless-shell）。
- 跨字体/跨机器的断行像素不保证一致；包内保存导出时实测宽度与字体信息，重读后按当前字体重新测量。
- Docker 镜像在无 Docker 守护进程的交付环境中未实际构建；Dockerfile/compose 按标准多阶段写法提供，可在任意带 Docker 的环境一键构建。
