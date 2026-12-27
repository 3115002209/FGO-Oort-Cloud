#requires -Version 5.1
<#
.SYNOPSIS
Check a private FGO: Oort Cloud repository. Add -Publish to publish the source release.
Only the main branch with source and documentation is sent. No version tags, local binaries,
dependency trees or portable archives are attached.
.EXAMPLE
.\tools\Publish-Private.ps1 -Owner YOUR_LOGIN -GhPath 'C:\Program Files\GitHub CLI\gh.exe'
.EXAMPLE
.\tools\Publish-Private.ps1 -Owner YOUR_LOGIN -Publish
#>
[CmdletBinding()]
param(
    [ValidateNotNullOrEmpty()][string]$GhPath = 'gh.exe',
    [string]$Owner,
    [switch]$Publish
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$Project = Split-Path -Parent $PSScriptRoot
if ($Owner -cnotmatch '^(?=.{1,39}$)[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$' -or $Owner -match '[^A-Za-z0-9-]') {
    throw 'Supply -Owner with the intended GitHub login.'
}
$Repo = "$Owner/FGO-Oort-Cloud"
$Url = "https://github.com/$Repo.git"
$Version = '1.0.0'
$Notes = Join-Path $Project 'CHANGELOG.md'

function Resolve-ReleaseProgram([string]$Program) {
    if (($Program -match '[/\\]') -and (Test-Path -LiteralPath $Program -PathType Leaf)) {
        return (Get-Item -LiteralPath $Program).FullName
    }
    $command = Get-Command -Name $Program -CommandType Application -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if (-not $command) { throw "Executable not found: $Program" }
    return $command.Source
}

# Keep gh authentication, Git configuration and CLI prompts scoped to each
# process. No shell expansion, no token on the command line or in the output.
function Invoke-ReleaseProgram([string]$Program, [string[]]$Arguments) {
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $Program
    $info.WorkingDirectory = $Project
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = [Text.Encoding]::UTF8
    $info.StandardErrorEncoding = [Text.Encoding]::UTF8
    $info.Arguments = ($Arguments | ForEach-Object {
        if ($_ -match '[\r\n"]' -or $_.EndsWith('\')) { throw 'Unsupported CLI argument.' }
        '"' + $_ + '"'
    }) -join ' '
    $envs = $info.EnvironmentVariables
    $envs['GH_HOST'] = 'github.com'
    $envs['GH_PROMPT_DISABLED'] = '1'
    $envs['GH_NO_UPDATE_NOTIFIER'] = '1'
    $envs['GIT_TERMINAL_PROMPT'] = '0'
    $envs['GIT_OPTIONAL_LOCKS'] = '0'
    $envs['GIT_NO_REPLACE_OBJECTS'] = '1'
    $envs['GIT_NO_LAZY_FETCH'] = '1'
    foreach ($key in 'GH_REPO','GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY') {
        $envs.Remove($key)
    }
    $p = New-Object System.Diagnostics.Process
    $p.StartInfo = $info
    try {
        [void]$p.Start()
        $p.StandardInput.Close()
        $outText = $p.StandardOutput.ReadToEndAsync()
        $errText = $p.StandardError.ReadToEndAsync()
        $p.WaitForExit()
        return [pscustomobject]@{
            Code = $p.ExitCode
            Text = $outText.Result.Trim()
            NotFound = $errText.Result -match '\(HTTP 404\)\s*$'
        }
    } finally {
        $p.Dispose()
    }
}

function Invoke-ReleaseGit([string[]]$GitArgs) {
    $result = Invoke-ReleaseProgram $Git ($GitOptions + $GitArgs)
    if ($result.Code -ne 0) {
        throw "Git $($GitArgs[0]) failed. Check the checkout, remote history and access."
    }
    return $result.Text
}

function Get-ReleaseApi([string]$Endpoint, [switch]$AllowMissing) {
    $result = Invoke-ReleaseProgram $Gh @('api','--hostname','github.com',$Endpoint)
    if ($result.Code -ne 0) {
        if ($AllowMissing -and $result.NotFound) { return $null }
        throw "GitHub API request failed for $Endpoint. Check gh authentication and access."
    }
    return ($result.Text | ConvertFrom-Json)
}

function Get-PrivateRepository([long]$ExpectedId = 0) {
    $record = Get-ReleaseApi "repos/$Repo" -AllowMissing
    if ($null -eq $record) {
        if ($ExpectedId) { throw 'The verified repository is no longer accessible.' }
        return $null
    }
    if ($record.full_name -cne $Repo -or $record.clone_url -cne $Url -or
        $record.owner.login -cne $Owner -or $record.owner.id -ne $User.id -or
        $record.id -le 0 -or ($ExpectedId -and $record.id -ne $ExpectedId) -or
        $record.private -ne $true -or $record.visibility -cne 'private' -or
        $record.fork -or $record.archived -or $record.disabled -or -not $record.permissions.push) {
        throw 'Refusing a different, non-private, forked, archived or unwritable repository.'
    }
    return $record
}

function Get-ReleaseRefs {
    $lines = Invoke-ReleaseGit @('ls-remote','--refs',$Url,'refs/heads/*','refs/tags/*')
    $mainMatches = $false
    foreach ($line in ($lines -split '\r?\n')) {
        if (-not $line) { continue }
        if ($line -cnotmatch '^([0-9a-f]{40})\s+refs/heads/main$') {
            throw 'Expected only main on the remote. Check other branches or tags.'
        }
        $oid = $Matches[1]
        $null = Invoke-ReleaseGit @('merge-base','--is-ancestor',$oid,$MainId)
        $mainMatches = $oid -ceq $MainId
    }
    return $mainMatches
}

function Confirm-ReleaseNotes {
    $file = Get-Item -LiteralPath $Notes
    if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        -not $file.Length -or (Invoke-ReleaseGit @('hash-object','--','CHANGELOG.md')) -cne
        (Invoke-ReleaseGit @('rev-parse','--verify',"$($MainId):CHANGELOG.md"))) {
        throw 'CHANGELOG.md must match the committed release notes.'
    }
}

$Gh = Resolve-ReleaseProgram $GhPath
$Git = Resolve-ReleaseProgram 'git.exe'
# Git calls helpers via its POSIX shell. Quote the chosen executable as one
# literal path even when it contains spaces, apostrophes or shell punctuation.
$helper = "!'" + $Gh.Replace('\','/').Replace("'", "'\''") + "' auth git-credential"
$GitOptions = @(
    '-c','core.hooksPath=NUL','-c','core.fsmonitor=false','-c','core.quotePath=false',
    '-c','credential.helper=','-c',"credential.helper=$helper",
    '-c','credential.interactive=never','-c','http.followRedirects=false','-c','http.extraHeader=',
    '-c','push.followTags=false','-c','push.recurseSubmodules=no'
)
$top = Invoke-ReleaseGit @('rev-parse','--show-toplevel')
if ([IO.Path]::GetFullPath($top) -ne [IO.Path]::GetFullPath($Project)) {
    throw 'Run this script from the root project checkout.'
}
$rewrite = Invoke-ReleaseProgram $Git ($GitOptions + @(
    'config','--name-only','--get-regexp','^url\..*\.(insteadof|pushinsteadof)$'
))
if ($rewrite.Code -ne 1) { throw 'Cannot verify a direct GitHub URL. Check Git URL rewrite rules.' }
$MainId = Invoke-ReleaseGit @('rev-parse','--verify','refs/heads/main^{commit}')
if ($MainId -cnotmatch '^[0-9a-f]{40}$' -or
    (Invoke-ReleaseGit @('rev-parse','--verify','HEAD')) -cne $MainId) {
    throw 'HEAD and main must identify the same local commit.'
}
Confirm-ReleaseNotes
$entry = Invoke-ReleaseGit @('show',"$($MainId):Start.py")
if ($entry -cnotmatch '(?m)^VERSION\s*=\s*[''"]([0-9.]+)[''"]\s*$' -or $Matches[1] -cne $Version) {
    throw "Start.py must declare the release version $Version."
}
$history = Invoke-ReleaseGit @('log','--format=','--name-only','--no-renames',$MainId)
if ($history -match '(?im)^(?:config/|assets/|runtime/|teams/|runs/|captures/|_internal/(?!ui/)|Care/care-settings\.json|Campaign/medusa\.npz|.*\.(?:parsed\.json|pem|pfx|pyz|exe|zip)$)') {
    throw 'Local-only data or binaries found in committed history. Publishing blocked.'
}

# Audit the entire local history, including a single parentless release
# commit. Keep Git diagnostics, local paths and any findings off the wire.
$Python = Join-Path $Project 'runtime\python.exe'
if (-not (Test-Path -LiteralPath $Python -PathType Leaf)) { $Python = Resolve-ReleaseProgram 'python.exe' }
$audit = Invoke-ReleaseProgram $Python @('-I','-S','-B','-X','utf8','tools\SourceArchive.py',$MainId,'--audit-history')
if ($audit.Code -ne 0) {
    throw 'Source audit failed. Run tools/SourceArchive.py HEAD --audit-history locally to inspect the findings.'
}

$User = Get-ReleaseApi 'user'
if ($User.login -cne $Owner -or $User.id -le 0) { throw "Sign in to github.com as $Owner with gh." }
$repository = Get-PrivateRepository
Write-Output "Checked $Owner on github.com. Local main points to $MainId."
if ($null -eq $repository) {
    if (-not $Publish) {
        Write-Output "Read-only check. GitHub returned 404 for $Repo. -Publish would request a private repository."
        return
    }
    $creation = Invoke-ReleaseProgram $Gh @('repo','create',$Repo,'--private')
    if ($creation.Code -ne 0) { throw 'Private repository creation failed. No push was attempted.' }
    $repository = Get-PrivateRepository
    if ($null -eq $repository) { throw 'The newly created repository could not be verified.' }
}
$current = Get-ReleaseRefs
Write-Output "Verified private $Repo. Main current=$current."
if (-not $Publish) { Write-Output 'Read-only check passed. Add -Publish to proceed.'; return }
$null = Get-PrivateRepository $repository.id
if (-not $current) {
    $null = Invoke-ReleaseGit @('push','--atomic','--no-force','--no-follow-tags',
        '--recurse-submodules=no',$Url,"$($MainId):refs/heads/main")
}
$null = Get-PrivateRepository $repository.id
if (-not (Get-ReleaseRefs)) { throw 'Remote main did not match after push.' }
Write-Output "Verified main at $MainId."
