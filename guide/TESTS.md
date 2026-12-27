# FGO: Oort Cloud 1.0 测试指南

本页列出 `v1.0.0` 的复测方法。每次运行分别记录通过、失败、跳过与未执行项目。离线模拟、画面回放、真机出击和实际消费应分别说明。

## 离线回归

按[本机初始化说明](../tools/Prepare-Local.md)补齐依赖。在独立的源码根目录打开 PowerShell，确保测试目录没有真实账号资料。下列测试无需连接游戏。未提供本机回放素材时，涉及素材的用例可能跳过。

~~~powershell
$python = (Resolve-Path -LiteralPath '.\runtime\python.exe').Path
& $python -I -S -B -X utf8 Care/check.py
if ($LASTEXITCODE) { throw '养成测试失败' }
$checks = @(
  'Source', 'Portable', 'Migrate', 'Privacy',
  'Offline', 'OfflineReadOnly', 'Safety', 'Rotation', 'RotationParty', 'RotationMcp',
  'SupportScan', 'SupportSpeed', 'Coverage', 'PartyGear', 'BattleFormGuard',
  'Repeat', 'BondProgress', 'BondBanner', 'Reserves', 'CareOrder', 'AutoReturn', 'Shop'
)
foreach ($check in $checks) {
    & $python -I -S -B -X utf8 "tests/Test-$check.py"
    if ($LASTEXITCODE) { throw "测试失败 $check" }
}
~~~

需要单独检查桌面启动器和本机 MCP 接口时，先运行 `Launcher/Build.ps1` 编译启动器，再运行 `& $python -I -S -B -X utf8 tests/Test-Mcp.py`。该测试使用临时配置，不需要注册外部客户端。

安装 Node.js 后，可验证本地配队、礼装和柱子机制。

~~~powershell
node tests/Test-PillarProgress.cjs
node tests/Test-SimSupportBoards.cjs
node tests/Test-SmartKits.cjs
node tests/Test-SmartLoanRank.cjs
node tests/Test-SmartBondGear.cjs
~~~

界面测试还需要可解析的 Playwright 包和已安装的 Chrome。可通过 `CHROME_PATH` 指定浏览器。核对每条命令的退出状态，测试截图和报告请留在本机。

~~~powershell
node tests/Smart-UI.cjs
node tests/Test-Workflow.cjs
node tests/Preview.cjs --check-only
~~~

## 安装与迁移验证

- 按[便携版指南](../tools/Portable.md)校验 ZIP 并安装到独立测试目录，逐项核对安装文件。首次启动前检查账号、队伍、记录和截图目录为空。在该测试目录执行 `& '.\FGO Oort Cloud.exe' --self-test`，核对版本、持有数量和设备连接数。自检可能初始化默认账号目录，交付时从原始 ZIP 另行安装。首次运行再分别确认养成和 AI 接入开关。
- 按[迁移工具说明](../tools/Migrate.md)使用合成账号和完整 ZIP 测试迁移。确认不会覆盖已有目录、继承自动消费授权或重新执行任务。
- 发布前检查[验收清单](1.0-acceptance.md)并完成[源码与构建核对](RELEASE.md)。不要把原始日志、安装路径、截图或设备资料附到公开报告中。

## 可选本机回放与实机验证

将 `FGO_CARE_FIXTURES` 指向源码树外的本机回放目录，再运行 `Care/check.py`。队伍确认画面可用 `tests/Test-RotationParty.py --fixtures $env:FGO_CARE_FIXTURES` 回放。回放通过仅说明对应画面被正确处理。

仅在明确同意操作目标设备后按[操作指南](USAGE.md)验证试编队和单场不补给。分开记录是否真正开战、是否完成结算和实际资源变化。不要用任务启动、模拟伤害或回放结果代替实机通关证据。
