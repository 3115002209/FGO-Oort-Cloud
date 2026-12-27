<p align="center">
  <img src="Brand/new-era.png" width="112" alt="Astra 黑白线稿标志">
</p>
<h1 align="center">FGO: Oort Cloud</h1>
<p align="center">Fate/Grand Order 国服桌面助手 · Windows x64 · 1.0 正式版</p>
<p align="center">
  <a href="../../releases/download/v1.0.0/FGO-Oort-Cloud-1.0.0-win-x64.zip"><strong>下载 Windows x64 版</strong></a> · <a href="guide/USAGE.md">使用指南</a> · <a href="#功能一览">功能一览</a> · <a href="#技术栈">技术栈</a> · <a href="tools/Prepare-Local.md">开发环境</a> · <a href="CHANGELOG.md">版本说明</a> · <a href="#友链">友链</a>
</p>

**FGO: Oort Cloud** 根据你的从者和概念礼装，比较借打手与借辅助的通关方案。可以先在电脑上模拟充能、技能顺序和伤害，再连接模拟器验证一场。周回时，程序会按找到的助战匹配队伍，并在结算后检查羁绊和仓库状态。

已有本地资料时，组队模拟和流程试跑无需连接游戏，也无需模型密钥，不消耗 AP。

## Windows 下载与安装

| 下载 | 用途 |
| --- | --- |
| **[Windows x64 便携版 ZIP](../../releases/download/v1.0.0/FGO-Oort-Cloud-1.0.0-win-x64.zip)** | 内含 `FGO Oort Cloud.exe` 和运行依赖，解压后即可启动。 |
| [SHA-256 校验文件](../../releases/download/v1.0.0/FGO-Oort-Cloud-1.0.0-win-x64.zip.sha256) | 检查下载是否完整。 |
| [1.0 正式版发布页](../../releases/tag/v1.0.0) | 查看版本说明和全部附件。 |

1. **准备环境**　在 Windows x64 上确认已安装 Microsoft Edge WebView2 运行时。连接游戏时需要支持 ADB 的设备，推荐使用 MuMu 模拟器。
2. **下载并解压**　选择上表的便携版 ZIP，完整解压到可写的空目录，例如 `D:\Oort`。保留 `runtime` 和 `_internal` 等目录。GitHub 自动生成的 `Source code` 压缩包仅供开发，里面没有 EXE。
3. **启动程序**　在解压后的目录中双击 `FGO Oort Cloud.exe`。如果已经有本机资料，可以直接离线模拟组队。

<details>
<summary>如何校验下载的 ZIP</summary>

将 ZIP 和校验文件下载到同一个目录，在该目录打开 PowerShell 并运行以下命令。结果为 `True` 表示一致。若为 `False`，请重新下载后再解压。

```powershell
$zip = 'FGO-Oort-Cloud-1.0.0-win-x64.zip'
$expected = ((Get-Content -LiteralPath "$zip.sha256" -Raw).Trim() -split '\s+')[0]
(Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -eq $expected
```

</details>

## 第一次周回

1. **连接设备**　在「设备管理」选择目标模拟器，确认游戏停在可识别的界面。一次只让一个程序操作该设备。
2. **导入资料**　在「从者资料」获取用户数据或手动导入。自动获取需要相应的 Root 和 ADB 权限，会重新启动模拟器内的 FGO。导入后核对区服、持有数量和更新时间。
3. **比较队伍**　在「智能组队」选择关卡，检查助战条件、伤害、充能和礼装分配。如果一回合方案不稳定，可以查看多回合候选，或到「战斗流程」调整指令。
4. **验证一场**　先试跑流程，再确认是否执行「试编队」。试编队会操作游戏内的编成。首次出击建议只打 1 场、不补给，核对实际回合数、消耗和结算记录。
5. **配置周回**　在「出击配置」设置场次、苹果和助战轮换策略。需要自动处理满仓或羁绊时，先在「流程编排」检查战后处理规则。

> **资源消耗**　自动使用种火、梦火和圣杯默认关闭。开启后会实际消耗游戏物品。变还不可撤销，请在游戏内锁定需要保留的从者。程序禁止圣晶石补充 AP，禁止圣晶石或令咒续关。

## 功能一览

| 功能 | 可以做什么 |
| --- | --- |
| 智能组队 | 同时考虑自有从者和未持有的助战，比较借打手与借辅助。对能靠宝具一回合清场的方案，复算更低等级、宝具等级和不指定助战礼装的组合。 |
| 终章柱战地图 | 在国服终章展开左侧列表后，点「读取柱战地图」。核对八行状态，按全服余量排序，提示待完成的决断战。可手动选用余量最少的追忆战 α。 |
| 关卡与伤害模拟 | 按账号的个人决断战进度选档，区分全服进度和单场血量。在适用关卡中检查首个从者技能与宝具封印的关系。模拟结果受实际练度、敌方行动和游戏版本影响。 |
| 助战轮换 | 同服同关的队伍可以共享总场数。先看各队当前可见的助战，未命中再向下补查。优先匹配已验证的一回合队伍，同一打手也可保留多组独立通过的练度要求。 |
| 助战双树 | 国服可按实际助战列表试算，分别设置职阶树与冠位树下限。只计算分值能确定的节点，出击前再次核对同一行的必要条件。 |
| 流程编排与试打 | 分别编辑战斗流程和战后处理。伤害不足、决断档位不符或方案待复核时，先显示原因，再由你决定是否用单队试打。 |
| 冠位礼装 | 分别安排通常、报酬和专属羁绊礼装。柱子战支持多名冠位从者，逐人核对专属礼装并合计库存与 COST。 |
| 羁绊保护与梦火 | 自选梦火名单并为每名从者设定 11～15 绊目标。支持多选满 15 绊仍可上场的位置。五星以下到 9 绊时，可在授权后更换符合条件的后排。 |
| 强化与圣杯 | 按同名、同原生星级、同职阶识别重复从者。优先培养等级较高的一张，同级时选高宝。五星五宝默认最高 120 级，其他五星默认最高 100 级，支持调整顺序和上限。 |
| 商店变还 | 可按星级筛选，默认勾选一至三星。排除已锁定和状态不明的卡片。手动操作保留最终确认，满仓自动变还另设开关。 |
| 记录与恢复 | 查看结算、进度和暂停原因。恢复前核对游戏画面与剩余场次。国服终章追忆战检测到关卡关闭后停止并恢复主窗口，决断战、剧情和切换关卡由玩家操作。 |
| 数据复盘 | 用 [RunFacts](tools/RunFacts.py) 从本机录像事件导出每场的助战、羁绊和回合分类。支持 [18 列向量](guide/USAGE.md#出击记录与诊断)，有冲突或漏读时保留空值。 |
| 本机 AI 接入 | 可选 MCP 服务，默认关闭。在「AI 接入」中添加 Codex 等本机客户端或撤销权限。 |

详细条件与例外见[操作说明](guide/USAGE.md)。游戏更新后请先更新游戏资料，再用单场模式复核识别结果。切换账号、抽卡或强化后，请重新导入对应资料。

## 技术栈

| 模块 | 实现 |
| --- | --- |
| Windows 启动器 | [C# 与 .NET Framework](Launcher/)，负责启动、单实例控制和标准输入输出转发 |
| 桌面应用 | [Python 3.12](Start.py)、[WitchGO 0.5.3 引擎适配](engine.py)、pywebview 和 WebView2 |
| 用户界面 | [Preact、Signals、HTM、JavaScript ES Modules 与 CSS](_internal/ui/)，支持明暗主题 |
| 设备与识别 | ADB、OpenCV、NumPy，用于读取画面和核验操作结果 |
| 业务逻辑 | [作战与编队](Campaign/)、[自动养成](Care/)和[本地组队模拟](_internal/ui/core/smart/) |
| 测试与构建 | Python unittest、Node.js、Playwright、PowerShell，提供源码检查、便携包构建与文件校验 |

### 开发与测试

需要修改源码时，克隆 `main` 分支，按[开发环境说明](tools/Prepare-Local.md)准备匹配的 WitchGO 编译引擎、游戏资源和 Windows x64 Python 运行时。在源码根目录打开 PowerShell，构建启动器并执行离线自检。

```powershell
.\Launcher\Build.ps1
& '.\FGO Oort Cloud.exe' --self-test
```

自检不连接设备。继续参阅[回归测试](guide/TESTS.md)、[验收清单](guide/1.0-acceptance.md)、[便携包构建](tools/Portable.md)和[版本发布](guide/RELEASE.md)。

## 数据与致谢

账号快照、设备设置、队伍、截图和出击记录保存在本机。请勿把运行目录、登录文件、HAR、密钥或令牌提交到仓库。分享问题时可先查看诊断摘要。

本项目使用 WitchGO 的本地编译引擎与部分界面组件。源码分支不包含上游完整后端、编译引擎、游戏资源或运行时。Windows 便携版随附启动和运行所需的依赖。部分专用队伍需要本机识别模板，详见[使用指南](guide/USAGE.md)。第三方组件遵循各自的[许可条款](_internal/ui/vendor/licenses/)。本工具与游戏官方无隶属关系，Fate/Grand Order 的角色、商标及游戏素材归各自权利人所有。

## 友链

| 项目 | 用途 |
| --- | --- |
| [WitchGO](https://github.com/witchAlice930/WitchGO-releases) | 上游项目与发行说明 |
| [BBchannel](https://github.com/witchAlice930/bbchannelWitch-releases) | 同作者的 FGO 辅助工具 |
| [Mooncell](https://fgo.wiki/) | 国服关卡、从者与活动资料 |
| [Atlas Academy](https://atlasacademy.io/) | 游戏数据与开发工具 |
| [Chaldea](https://chaldea.center/) | 资料查询与队伍规划 |
