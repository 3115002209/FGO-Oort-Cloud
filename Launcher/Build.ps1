[CmdletBinding()]
param([switch]$NoIcon)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$binary = Join-Path $root 'FGO Oort Cloud.exe'
$icon = Join-Path $root 'Brand\new-era.ico'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) {
    $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
}
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) {
    throw 'C# compiler from .NET Framework 4.x is required.'
}
$options = @('/nologo', '/target:winexe', '/platform:anycpu', '/optimize+', '/debug-',
    '/codepage:65001', '/warnaserror+', '/reference:System.Windows.Forms.dll', "/out:$binary")
if (-not $NoIcon) {
    if (-not (Test-Path -LiteralPath $icon -PathType Leaf)) {
        throw "Missing icon $icon. Use -NoIcon only for a development build."
    }
    $options += "/win32icon:$icon"
}
$options += (Join-Path $PSScriptRoot 'Program.cs')
& $compiler @options
if ($LASTEXITCODE -ne 0) { throw "C# compilation failed ($LASTEXITCODE)." }
$exe = Get-Item -LiteralPath $binary
if ($exe.VersionInfo.ProductName -ne 'FGO: Oort Cloud') {
    throw 'Unexpected ProductName in the executable.'
}
Write-Output ("Built {0} ({1} bytes)" -f $exe.FullName, $exe.Length)
