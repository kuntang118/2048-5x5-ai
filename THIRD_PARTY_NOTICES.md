# Third-Party Notices & References

本项目为独立实现，未直接复制第三方源码。以下项目仅作为规则、算法思路、性能数据或界面功能设计参考。若后续修改中引入其源码或衍生代码，请按对应许可证保留版权声明与许可文本。

| 项目 | 许可证 | 用途 / 参考点 |
|---|---|---|
| [Gabriele Cirulli / 2048](https://github.com/gabrielecirulli/2048) | MIT | 2048 原始规则与玩法 |
| [Q1y1ng/2048-ai](https://github.com/Q1y1ng/2048-ai) | Apache-2.0 | 通用 N×N 引擎的 5×5 可行性验证、Expectimax + 概率截断思路、回放时间轴与里程碑交互参考 |
| [StarryCode-Lang/2048](https://github.com/StarryCode-Lang/2048) | MIT | 5×5/6×6 Web 端通用数组后备思路、回放日志与固定种子基准参考 |
| [nneonneo/2048-ai](https://github.com/nneonneo/2048-ai) | MIT | 经典 Expectimax、位棋盘与空位/角落启发式思路；Go 后端沿用了其 nneonneo 风格行启发式公式（空格 270 / 合并 700 / 单调 47 / 总幂 11） |
| [AppleBoiy/2048-solver](https://github.com/AppleBoiy/2048-solver) | 未声明许可证 | 5×5 行启发式推广与行表查表思路参考；未复制源码 |
| [ziap/2048-ai](https://github.com/ziap/2048-ai) | MIT | 浏览器 Worker 搜索与性能测量思路参考 |
| [Voyage-for-the-ideal/2048](https://github.com/Voyage-for-the-ideal/2048) | 未声明许可证 | 仅参考“AI 调试面板”的功能设计（方向评分、深度、节点、命中率等），未复制任何代码或资源 |

说明：

- 本项目中的代码、界面、文案与构建脚本均为独立编写。
- 本项目未使用任何第三方运行时库；`build.py` 仅使用 Python 标准库。
- 如发现归属遗漏或需要调整，请先在仓库中补全对应许可证与声明。
