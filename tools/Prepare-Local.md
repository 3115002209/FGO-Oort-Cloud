# 初始化 FGO: Oort Cloud 1.0.0 源码树

本页供开发与测试使用。直接运行 `win-x64` 便携版请参阅[安装与校验](Portable.md)。

在 Windows x64 上准备 `main` 分支的独立源码树。构建前请记录 `git rev-parse HEAD` 显示的提交号。还需一份可信、已获授权的本机部署，提供匹配的 WitchGO 编译引擎、资源和 CPython 3.12 x64。源码与部署目录应分开。缺少专用助战模板时，枪柱专队无法运行。

## 预检与初始化

在源码根目录打开 PowerShell。输入可信部署的完整目录。第一条脚本命令只预检，检查依赖来源、架构、空间和已有文件。

~~~powershell
$source = (Resolve-Path -LiteralPath (Read-Host '输入本机部署目录')).Path
$python = Join-Path $source 'runtime\python.exe'
& $python -I -S -B -X utf8 tools/Prepare-Local.py --source $source
if ($LASTEXITCODE) { throw '预检失败' }
~~~

通过预检后，用同一 PowerShell 会话补齐缺失文件。

~~~powershell
& $python -I -S -B -X utf8 tools/Prepare-Local.py --source $source --apply
if ($LASTEXITCODE) { throw '初始化失败' }
~~~

可在两次命令中同时指定 `--witchgo <目录>` 或 `--python-home <目录>`，分别选择匹配的 WitchGO 静态资源或包含 `Lib`、`DLLs` 的完整 Python 安装。引擎始终取自 `--source`。初始化不下载文件，不解析原版 EXE，也不会启动游戏。

脚本仅按允许列表补齐 `runtime`、`assets` 和 `_internal` 的依赖，遇到已有文件内容冲突会停止。中断后可重新预检。养成开关新建时均关闭。程序只创建缺失的 `config`、`teams`、`runs`、`captures` 目录，不迁移个人资料。请把本地依赖、开关和模板保留在 Git 之外。

## 下一步

初始化后参阅[测试指南](../guide/TESTS.md)。正式打包使用 `tools/Portable.py build --ref HEAD --out <dir>`，构建器会从所选提交编译启动器。完整命令与依赖要求见[便携版指南](Portable.md)。
