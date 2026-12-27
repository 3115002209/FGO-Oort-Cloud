# FGO: Oort Cloud 1.0.0 Windows x64 本机便携版

下文用于首次安装。若希望在本机已有账号基础上升级，请先阅读[离线迁移与回退](Migrate.md)，在旧任务结束并退出客户端后使用迁移工具，另选一个空目录。迁移脚本与个人资料均留在便携包外。

## 建包

在已经按 [初始化指南](Prepare-Local.md) 准备好依赖的独立源码树执行。构建需要 Git、.NET Framework 4.x 的 64 位 C# 编译器和现有 Windows CPython 3.12 x64。预留约 4 GiB 空间供 ZIP 和一次并排安装使用。下面的示例把文件放在本机临时目录下的新目录中，正式保存时可换成持久目录。

```powershell
$python = (Resolve-Path .\runtime\python.exe).Path
$out = (New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid().ToString()))).FullName
& $python -I -S -B -X utf8 tools\Portable.py build --ref HEAD --out $out
if ($LASTEXITCODE) { throw '构建失败' }
```

默认使用本地 Git 的 `HEAD` 提交。首次发布可以只含一个无父提交的根提交，无需上一个标签或分支。可将 `--ref` 改为已核对的本地提交。未提交的修改不会进入便携版。发布前请确认功能、版本号和测试都属于选中的提交。程序版本取自 `Start.py` 的 `VERSION`，必须与 `Launcher/Program.cs` 标注的产品版本及 `Launcher/mcp_integration.py` 的 `APP_VERSION` 一致。启动器用该提交的源码和图标在临时目录重新编译。

- 只收录应用运行所需的 Git 文件、固定哈希的静态资源、引擎和运行时。运行包不含测试、发布脚本、工作区现有 EXE 或本地助战识别模板。便携版包含剑美杜莎专队的固定校验定义，构建和验包均核对文件内容。未单独准备模板时，依赖它的剑美杜莎专队不可用。
- `config`、`teams`、`runs`、`captures` 为空。梦火、种火和圣杯开关全关。不会迁移账号、队伍、MCP 令牌、日志、截图和旧设置。
- `assets/atlas/userdata` 只包含按版本固定的公开图鉴表和图标。三组树摘要覆盖相对文件名、长度和 SHA-256。依赖变化时构建会拒绝继续。必要时恢复同一份已核验的静态资源。引擎或游戏更新后，应在空白环境重新核对文件来源、功能和隐私，再审查更新对应基准。构建和验包均使用 `TREES` 中相同的三组固定摘要，禁止混用不同来源的依赖，也不带入按出战情况写入的羁绊成长缓存。
- 新包以 `FGO-Oort-Cloud-` 开头，输出名包含版本、提交短号和平台。已有 ZIP 或校验文件不会被覆盖。构建成功时会打印 SHA-256，并在旁边生成 `.zip.sha256`。请单独保存可信的摘要，勿将文件及同目录摘要当作独立的来源认证。
- 构建器仅供本机离线使用，不会下载、上传、推送到 GitHub 或启动游戏。请单独遵守所用引擎和游戏资源的分发许可。

## 校验和安装

直接使用发布页的便携版时，请按[Windows 下载与安装](../README.md#windows-下载与安装)操作。下面的命令用于开发者验证，接上面的示例。`$out` 应只含这次构建的一份 ZIP。其他来源的包必须先通过可信渠道确认摘要。

```powershell
$zip = (Get-ChildItem -LiteralPath $out -File -Filter '*.zip' | Select-Object -First 1).FullName
$sha = ((Get-Content -LiteralPath "$zip.sha256" -Raw) -split '\s+')[0]
& $python -I -S -B -X utf8 tools\Portable.py verify $zip --sha256 $sha
if ($LASTEXITCODE) { throw '未通过校验' }
& $python -I -S -B -X utf8 tools\Portable.py install $zip --sha256 $sha --into $out
if ($LASTEXITCODE) { throw '安装失败' }
# 安装目录由包内清单确定。发布附件名可能省略提交短号。
$folders = @(Get-ChildItem -LiteralPath $out -Directory -Filter 'FGO-Oort-Cloud-*-win-x64' |
    Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'NewEra-manifest.json') -PathType Leaf })
if ($folders.Count -ne 1) { throw '请在空白输出目录中只安装一个版本' }
$installed = $folders[0].FullName
& $python -I -S -B -X utf8 tools\Portable.py verify $zip --sha256 $sha --installed $installed
if ($LASTEXITCODE) { throw '安装文件与便携包不一致' }
& (Join-Path $installed 'FGO Oort Cloud.exe') --self-test
```

`verify` 会检查 ZIP 摘要、清单、依赖基准和包内全部文件内容。加 `--installed` 时，会用可信包中的清单核对已安装文件。只比较包内交付的文件，不读取后来产生的账号、队伍和记录，也不会恢复或删除改动。资源更新或手动修改交付文件后可能提示差异。

安装需要一个已有的本机目录，须位于现有安装和源码树之外。程序先解包到同盘临时目录，逐个文件检查，成功后整目录改名。不会覆盖同名目录，也不会自动启动客户端。另一个完全离线的 Windows 电脑如需用脚本校验和安装，需具备可信的 CPython 3.12 x64，并按原相对位置保留 `tools/Portable.py`、`tools/Prepare-Local.py` 和 `tools/SourceArchive.py`。

## 升级和回退

安装清单保留兼容文件名 `NewEra-manifest.json`。当前便携包必须包含星云背景与玻璃界面样式。工具可以校验兼容格式的历史安装包，但不会把历史资源混入新构建。

每个新提交都安装到独立目录。先运行 `--self-test`，等旧版任务正常结束并退出旧版后再打开新版。初次使用时重新导入和核实当前账号、刷本队伍和允许消耗的材料。需要回退时，先停止新版任务并退出，直接打开保留的旧版目录中的启动器。不同安装之间不共享养成消耗账本。任务恢复记录也要留在对应版本目录，旧版无法读取新版记录附带的容量字段。切换版本前应核对当天已消耗的材料，避免重复支出。切换应用版本无法撤销游戏中已经完成的操作。
