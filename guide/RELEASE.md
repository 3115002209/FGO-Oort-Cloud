# FGO: Oort Cloud 1.0 发布与维护

正式版本号为 `1.0.0`，仅维护 `main` 源码分支。源码分支包含项目文档、测试和静态资源。Windows x64 便携包与校验文件单独作为 `v1.0.0` 的 Release 附件提供。

## 发布前核对

1. 在独立源码树中按[本机初始化说明](../tools/Prepare-Local.md)准备依赖。核对 `Start.py`、`Launcher/Program.cs`、`Launcher/mcp_integration.py`、界面及文档的版本。检查[发布说明](../CHANGELOG.md)是否与功能和默认设置一致。
2. 用 `git status --short` 和 `git diff --cached --name-only` 检查改动范围。核对源码、静态资源和第三方许可。排除运行时、个人模板、队伍目录、账号配置、凭据、截图、诊断包和实战记录。检查提交者信息及提交说明，勿写入个人资料。
3. 按[测试步骤](TESTS.md)和[验收清单](1.0-acceptance.md)分别记录离线、空白安装与实机结果。确认自动消费与满仓自动变还默认关闭，缺少专用模板时禁止启动对应专队。
4. 检查 `main` 上的发布提交。记录 `git rev-parse HEAD` 返回的完整提交号。发布后用 `git ls-remote --refs origin` 核对 `refs/heads/main` 与 `refs/tags/v1.0.0` 指向同一提交。历史检查只覆盖可达提交，不能代替人工复核。

## 离线构建

在项目根目录的 PowerShell 中运行。`$out` 使用源码及安装目录以外的现有本机目录。

~~~powershell
$python = (Resolve-Path -LiteralPath '.\runtime\python.exe').Path
$out = (Resolve-Path -LiteralPath (Read-Host '输入空白输出目录')).Path
& $python -I -S -B -X utf8 tools/SourceArchive.py HEAD --audit-history --check-only
if ($LASTEXITCODE) { throw '提交历史检查失败' }
& $python -I -S -B -X utf8 tools/SourceArchive.py HEAD --check-only
if ($LASTEXITCODE) { throw '源码检查失败' }
& $python -I -S -B -X utf8 tools/Portable.py build --ref HEAD --out $out
if ($LASTEXITCODE) { throw '便携包构建失败' }
~~~

构建器从指定提交读取应用源码并编译启动器，校验本机依赖，生成 `FGO-Oort-Cloud-1.0.0-<提交短号>-win-x64.zip` 和 `.zip.sha256`。按[便携版指南](../tools/Portable.md)执行 `verify`、`install`、`verify --installed` 和启动器自检。核对文件名、清单、摘要和版本。第三方组件沿用各自的许可，详见[项目说明](../README.md)和[前端依赖许可](../_internal/ui/vendor/licenses/)。

## 发布 Windows 便携版

1. 保留包内清单的完整提交号，将发布附件命名为 `FGO-Oort-Cloud-1.0.0-win-x64.zip`。重新计算 SHA-256，将小写摘要、两个空格和发布文件名写入同名的 `.zip.sha256` 文件。
2. 为已核对的提交创建 `v1.0.0` 发布草稿。只上传上述两个附件，检查附件大小和摘要。禁止直接压缩正在使用的安装目录。
3. 发布后，从 README 的 Windows 下载链接验证 ZIP 和校验文件可访问，并按[安装说明](../README.md#windows-下载与安装)检查解压目录。

## 游戏更新后的维护

- 检查国服客户端布局、关卡编号、个人决断档位、助战、编成、结算和养成页面。引擎变化时一并核对 `engine.py` 和 `tools/Prepare-Local.py` 的依赖。先复核变化来源、授权及内容，再更新构建工具的资源摘要。
- 羁绊阈值依据 [Atlas Academy 国服数据版本](https://api.atlasacademy.io/export/CN/info.json) 和[国服静态导出](https://api.atlasacademy.io/export/CN/nice_servant.json)核对。按公开图鉴编号匹配，确认 `bondGrowth` 有 15 个严格递增的正整数。将索引 7、8、9 的累计值按三元组归类，核对 `Care/care/bondprogress.py` 的 `_GROUPS` 和相应测试。个人持有栏和运行缓存不参与发布。
- 复核[羁绊上限开放所需点数](https://fgo.wiki/w/牵绊等级上限开放)。`_AFTER_TEN` 记录相对 10 绊的累计增量。缺少本机缓存时仅对内置表中已核对的从者推算进度，遇到冲突记录则不采用该值。使用 `tests/Test-BondProgress.py` 检查各档边界。
- 先跑离线验证，再用独立安装进行实机检查。真实出击、消费和变还必须单独确认，待验项目记录为待验。
