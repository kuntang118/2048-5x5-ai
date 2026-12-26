# 2048 5×5 AI · 无上限 2048 自动对局与慢放复盘（Go + Expectimax + n-tuple TD 自博弈）

[![Release](https://img.shields.io/github/v/release/kuntang118/2048-5x5-ai)](https://github.com/kuntang118/2048-5x5-ai/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Go 1.25+](https://img.shields.io/badge/Go-1.25%2B-00ADD8?logo=go&logoColor=white)](backend/go.mod)
[![Single-file HTML](https://img.shields.io/badge/single--file-HTML-orange)](2048-5x5.html)

一个 **5×5、无胜利上限、无瓦片数值硬上限** 的 2048 AI 自动对局程序：Go 多核 Expectimax 后端 + 自博弈 n-tuple TD 学习模型 + 浏览器慢放复盘与 AI 思考可视化。

> **5×5 2048 AI / 2048 自动对局 / 2048 求解器 / 无限模式 2048**：不只是算出方向，还能把整局极速下完、慢放回看，并展示每一步的真实候选评分、评估分项、新块预判和搜索树。

![2048 5×5 AI 界面预览](docs/preview.png)

**开源仓库：** <https://github.com/kuntang118/2048-5x5-ai> · **下载即用：** [Releases v1.0.0](https://github.com/kuntang118/2048-5x5-ai/releases/tag/v1.0.0)

**关键词 / Keywords：** 2048 AI、5×5 2048、5x5 2048 solver、2048 自动对局、2048 求解器、无限 2048、无上限 2048、Expectimax、n-tuple TD、自博弈、强化学习、Go 后端、AI 思考可视化、慢放复盘、single-file HTML、game AI、reinforcement learning、Monte Carlo-style game search。

## 亮点速览

- **5×5 棋盘 + 无上限规则**：取消 2048 胜利停止，瓦片用指数存储、分数用 `BigInt`，没有 4-bit/16-bit 截断。
- **自博弈学习模型**：从零自我对弈训练 n-tuple TD 价值模型（26 个图案、约 2060 万权重、79 MB），纯 CPU。
- **实测成绩**：学习档 4 个固定种子全部至少 **65,536（2^16）**，种子 1 达到 **131,072（2^17）**，单局分数 160 万–288 万。
- **完整工程**：Go 后端（12 worker、根概率并行、每 worker 独立置换表）、SSE 实时推送、二进制 trace 回放、慢放/时间轴/搜索树/热力图。
- **可解释 AI**：学习档能把评估拆成行模式 / 列模式 / 块模式贡献；所有可视化数据来自真实搜索 trace。
- **离线可用**：本机 `127.0.0.1` 服务，无云端依赖；另有单文件 `2048-5x5.html` 浏览器回退模式。

## 快速开始

```bash
git clone https://github.com/kuntang118/2048-5x5-ai.git
cd 2048-5x5-ai
```

- 想直接运行后端：从 [Releases](https://github.com/kuntang118/2048-5x5-ai/releases/latest) 下载 `server.exe` 和 `model.bin`（约 79 MB）放到 `backend/`，再双击 `start_backend.bat`。
- 想自行构建：安装 Go 1.25+ 与 Python 3 后运行 `build_backend.bat`。
- 只想看单文件前端：直接打开 `2048-5x5.html`（无后端回退模式）。

## 两种启动方式

### 1. Go 后端模式（推荐）

确保 `backend/server.exe` 与 `backend/model.bin` 已就位（下载 Release 或自行构建），双击项目根目录的 **`start_backend.bat`**。后端会在 `127.0.0.1:8765` 启动（端口被占用会自动顺延），并自动打开浏览器；控制台窗口保持运行，`Ctrl+C` 或关闭窗口即停止后端。

- 前端由 Go 服务直接提供，同一页面自动检测 `/api/health` 并显示“**Go 后端**”。
- 后端通过 SSE 推送快照；对局结束后通过二进制 trace 文件回放，不在浏览器里重跑搜索。
- 仅本机可访问（绑定 `127.0.0.1`），不需要联网。

### 2. 单文件浏览器模式（无后端回退）

直接双击 **`2048-5x5.html`**。没有后端时自动使用浏览器 Web Worker（`file://` 下走内联主线程回退）；功能完整，但速度约为后端的 1/8–1/10。

## 功能

- **5×5 无限模式**：取消 2048 胜利停止；无路可走才终局；瓦片用指数存储、分数用 `BigInt`，没有 4-bit / 16-bit 截断；大瓦片显示为 `2^k` 或科学计数。
- **Go 后端搜索**：最多 12 个 worker（学习档用满 12 个）、根节点与根概率结果并行、每 worker 独立置换表、16^5 行启发式查表、nneonneo 风格评估（空格 270 / 合并 700 / 单调 47 / 总幂 11）。
- **自博弈学习（n-tuple TD）**：本机从零自我对弈学习 5×5 局面价值，权重保存在 `backend/model.bin`，作为“学习”档的评估器。

| 档位 | 策略 | 实测速度（本机，含 trace） | 说明 |
|---|---|---|---|
| 闪电（默认） | 固定 2 层 | 约 6,500–8,500 步/秒 | 完整对局约 3–6 秒；通常到 32768，部分种子到 65536 |
| 均衡 | 空格 ≤ 8 时自动从 2 层加到 3 层 | 约 1,300–2,000 步/秒 | 冲 65536；测试 4 个种子中 3 个到 65536 |
| 深度 | 固定 3 层 + 深层概率采样（K=2） | 约 1,500–2,000 步/秒 | 深搜变体 |
| 学习 | n-tuple 学习评估 + 固定 2 层 | 约 800–1,100 步/秒 | 目前最高：种子 1 到 **131,072**，种子 42 到 **65,536** |

## 实测最高方块

| 模式 | 种子 | 步数 | 最大方块 | 分数 | 总耗时（含 trace/复盘加载） |
|---|---:|---:|---:|---:|---:|
| 闪电（固定 2 层） | 999 | 41,755 | **65,536** | 1,275,756 | 约 5.2 秒 |
| 均衡（自适应 2/3 层） | 42 | 32,781 | **65,536** | — | 约 25.6 秒 |
| 学习（n-tuple，2 层） | 42 | 52,378 | **65,536** | 1,604,188 | 约 61.7 秒 |
| 学习（n-tuple，2 层） | 1 | 88,087 | **131,072** | 2,877,504 | 约 83 秒 |
| 学习（n-tuple，2 层） | 7 | 60,279 | **65,536** | 1,822,688 | 约 55 秒 |
| 学习（n-tuple，2 层） | 999 | 57,962 | **65,536** | 1,772,340 | 约 55 秒 |

学习档在 `1/7/42/999` 四个种子上全部至少达到 **65,536**，其中种子 1 达到 **131,072**；同种子分数从纯启发式的约 0.5M–1.3M 提高到 1.6M–2.9M。不同种子仍有波动，尚未稳定到 131072。

> 学习档保持**精确 2 层**，不启用根层概率采样：实测 `SampleDepth=1, SampleK=8` 虽然把种子 1 从约 83 秒压到约 59 秒，但种子 7/999 会从 65,536 退到 32,768；`SampleDepth=2` 则几乎没有提速。稳定优先，保留精确搜索。

## 自博弈学习（n-tuple）

- **模型结构**：5×5 棋盘，26 个 n-tuple 图案：
  - 5 行 + 5 列，每个 5 格（5-tuple）；
  - 16 个 2×2 窗口（4-tuple）；
  - 每格用指数编码，基数为 18（支持 `2^0`–`2^17` = 131072；更高的指数在查表时钳制为 17）。
  - 约 2060 万 float32 权重，模型文件约 79 MB。
- **学习目标**：afterstate 价值（走子后、生成新块前）预测未来得分；奖励为合并得分 ÷ 1000；TD(0) 自博弈，ε=0.01 探索，学习率线性衰减。
- **训练量**：两段 5 分钟共约 33.6 万局、23.9 亿步（10/12 线程）；平均贪心最大指数从约 12.6 提到 13.2，接上 2 层搜索后出现 131072。
- **继续学习**：

```powershell
cd backend
# 从零训练 10 分钟（10 线程）
.\server.exe -train -train-minutes 10 -train-threads 10 -train-out model.bin
# 在已有模型上继续训练 10 分钟
.\server.exe -train -train-init model.bin -train-minutes 10 -train-threads 12 `
  -train-alpha 0.01 -train-alpha-final 0.003 -train-eps 0.005 -train-out model.bin
# 把 base18 模型扩到 base20（指数 0..19，理论支持 524288），继续训练
.\server.exe -train -train-init model.bin -train-base 20 -train-minutes 10 `
  -train-threads 12 -train-out model_b20.bin
```

`backend/model.bin` 不存在时，“学习”按钮会自动禁用并回退到均衡档。训练是纯本机自博弈，不联网、不依赖 GPU。`-train-base 20` 会保留 base18 已有权重并新增高指数表项（模型约 132MB）；但只有训练对局真的到达指数 18+ 时，新表项才会被有效学习，否则只是原地微调。

- **慢放复盘**：极速结束后自动进入“精彩片段”慢放（新最大方块、危险局面、终局），可切“完整对局”、拖时间轴、单步、0.1×–4× 变速；学习档的复盘与终局面板都显示学习网络的行/列/块分项。
- **程序思考可视化**（全部来自真实 trace）：
  - 候选方向评分（2×2 紧凑卡片）；
  - 静态评估分项：启发式档显示空间/平滑/单调/蛇形/角落/合并/总幂罚，学习档显示行模式/列模式/块模式/学习网络评估；
  - 新块预判热力图（2/4 概率、落点后评分、AI 预计下一步）；
  - 搜索树摘录（MAX → CHANCE → MAX）；
  - 自动生成的决策摘要；点击候选方向/新块落点可预览对应盘面。
- **手动试玩**：方向键 / WASD 接管。
- **回放二进制格式 v2**：magic `G2048T02`，列式 TypedArray 存储盘面、方向、候选值、候选评估、落点列表和字符串表；40k 步对局约 13–18 MB，浏览器按需解码（仍兼容旧的 `G2048T01`）。

## 操作

| 位置 | 操作 |
|---|---|
| 顶部“开始极速 / 暂停 / 继续极速 / 再跑一局” | 控制极速对局 |
| “新对局” | 按种子输入框重新开局（留空随机） |
| 闪电 / 均衡 / 深度 / 学习 | 切换 AI 档位；学习档需要后端加载 `model.bin` |
| 底部播放 / 上一步 / 下一步 | 慢放复盘；空格键也可播放/暂停 |
| 精彩片段 / 完整对局 | 精彩片段只回放关键节点；完整对局看每一步 |
| 时间轴 | 拖动会切到“完整对局”并定位 |
| 0.1×–4× | 慢放速度（1× = 每步约 0.7 秒） |
| 新块预判 / 搜索树 | 切换两种思考可视化 |
| 手动试玩 | 进入/退出键盘手动模式 |

## 项目结构

```text
2048-5x5/
  docs/preview.png          界面预览图
  src/core.js               浏览器规则引擎、RNG、BigInt 分数
  src/ai.js                 浏览器 Expectimax 与思考 trace（回退模式）；nneon 分项镜像
  src/worker-entry.js       浏览器 Worker 模拟循环
  src/ui.js                 界面、慢放、可视化、后端/Worker 双传输、学习档面板
  src/styles.css
  src/index.template.html
  src/tests.js
  tests.html                浏览器自测页（39 项）
  bench.html                浏览器基准页
  build.py                  内联前端并同步到 backend/web/index.html
  build_backend.bat         构建前端 + Go 后端 server.exe
  start_backend.bat         启动后端并打开浏览器
  2048-5x5.html             单文件浏览器回退版
  backend/
    main.go                 CLI 入口（默认启动服务；-bench / -train）
    engine.go               5×5 规则、Go 棋盘、RNG、BigInt 分数
    ai.go                   Expectimax、启发式、置换表、多 worker 根概率并行、trace
    learn.go                5×5 n-tuple 网络、自博弈 TD(0) 训练、模型存取
    trace.go                二进制 trace 打包（v2，含 evalMode 与候选评估）
    server.go               HTTP/SSE 服务、会话循环、嵌入前端、模型加载
    core_test.go            Go 单元测试（规则/打包/RNG/超大瓦片/搜索 trace）
    perf_test.go            Go 微基准
    web/index.html          构建时嵌入的前端
    model.bin               训练好的 n-tuple 权重（约 79 MB，从 Releases 下载或自行训练，不进 Git）
    server.exe              构建产物（从 Releases 下载或运行 build_backend.bat 生成，不进 Git）
  README.md
  THIRD_PARTY_NOTICES.md
```

## 重新构建

需要 **Go 1.25+** 和 Python 3。`build_backend.bat` 会把 Go 构建缓存放在项目内的 `.gocache/`，不污染系统目录：

```bat
build_backend.bat
```

仅重建前端单文件：

```bash
python build.py
```

## 测试与基准

浏览器自测：

```bash
python -m http.server 8765
# 打开 http://127.0.0.1:8765/tests.html
```

Go 单元测试（8 项：规则引擎、打包移动一致性、超大瓦片、RNG 可复现、搜索与 trace、trace v2 二进制布局）：

```bash
cd backend
GOCACHE=../.gocache go test -count=1 ./...
```

Go 基准（与 server.exe 同一二进制，`-bench` 不启动服务）：

```powershell
cd backend
# 闪电档：固定 2 层
.\server.exe -bench -seed 999 -eval 1 -fixed 2 -threads 8
# 均衡档：自适应 2/3 层
.\server.exe -bench -seed 42 -eval 1 -maxdepth 3 -budget 0 -adaptive -adaptiveempties 8 -threads 8
# 学习档：n-tuple 2 层
.\server.exe -bench -seed 1 -eval 2 -model model.bin -fixed 2 -threads 8
```

常用参数：`-seed`、`-fixed`、`-maxdepth`、`-adaptive -adaptivebase -adaptiveempties -adaptivedeep`、`-sampledepth`、`-samplek`、`-trace`、`-threads`、`-ttbits`、`-games`。

## 常见问题（FAQ）

**Q：这是什么？**
一个 5×5 无限模式 2048 AI：Go 后端用多核 Expectimax + 自博弈 n-tuple TD 价值模型自动把整局下完，浏览器端提供慢放复盘和真实思考过程可视化。

**Q：最高能到多大方块？**
学习档实测种子 1 达到 131,072（2^17），种子 7/42/999 达到 65,536（2^16）；规则层没有数值硬上限，但当前模型的查表范围是 2^0–2^17。

**Q：需要 GPU 或联网吗？**
不需要。搜索与训练都在本机 CPU 上完成，后端只监听 `127.0.0.1`；浏览器单文件模式可离线运行。

**Q：和普通 2048 AI 有什么区别？**
除了 Expectimax，还附带自博弈学到的 5×5 价值模型、二进制 trace 回放、候选/评估/落点热力图/搜索树展示，而且支持 5×5 无胜利上限规则。

**Q：能不能改成 4×4 或其他尺寸？**
规则与搜索框架与具体模型绑定较小，但当前模型只按 5×5 训练；其他尺寸需要改棋盘常量并重新训练。

## English Overview

**2048 5×5 AI — an unlimited 5×5 2048 solver with a Go Expectimax backend, a self-play n-tuple TD value model, and explainable replay/thinking visualization.**

- Unlimited 5×5 rules with BigInt scores and no 4-bit/16-bit tile cap.
- Multi-core Expectimax search (up to 12 workers, root chance splitting, per-worker transposition tables).
- Self-play n-tuple TD value network (26 patterns, ~20.6M float32 weights, 79 MB) — CPU only.
- Results: all four fixed seeds reach at least 65,536; seed 1 reaches 131,072 with a score of 2,877,504.
- Real search traces power slow-motion replay, candidate scores, static evaluation breakdowns, spawn heatmaps, and search-tree excerpts.
- Offline browser fallback (`2048-5x5.html`) and Windows Go backend (`server.exe` + `model.bin` in Releases).

## 已知限制

- 后端目前只提供 Windows `server.exe`；源码在 `backend/`，其他系统可用 Go 自行 `go build`。
- 后端只监听 `127.0.0.1`，无登录鉴权；不要改成公网监听。
- 当前交付的 `model.bin` 基于基 18 查表，指数 >17 会钳制为 17；若要稳定冲 262144 以上，需要 `-train-base 20` 并让训练对局进入指数 18+，或增加 6-tuple 图案重新训练。
- 学习档每步 2 层搜索约 800–1100 步/秒，完整 131072 对局约 1–2 分钟；追求极速演示仍用闪电档。
- 时间预算/每步节点数随局面变化，长局不保证跨机器逐步一致；固定深度模式可复现。
- 浏览器单文件模式保留作为无后端回退；高强度冲分请用 Go 后端。

## 许可证

除非另有说明，本项目代码与自训练模型权重以 MIT License 发布，详见 [LICENSE](LICENSE)。第三方项目仅作为思路/规则参考，见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
