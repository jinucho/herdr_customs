$ErrorActionPreference = 'Stop'
$sourceDir = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
$sourceDir = (Resolve-Path -LiteralPath $sourceDir).Path
$destination = Join-Path $sourceDir 'herdr-delegated'
if ((Get-Item -LiteralPath $sourceDir).Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw 'Check the Codex home path before creating links.'
}
[void][IO.Directory]::CreateDirectory($destination)
if ((Get-Item -LiteralPath $destination).Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw 'Check the delegated home path before creating links.'
}
foreach ($name in 'auth.json','auth.json.lock','auth.lock','config.toml','AGENTS.md','AGENTS.override.md','hooks.json','RTK.md','managed_config.toml') {
    $sourceFile = Join-Path $sourceDir $name
    $link = Join-Path $destination $name
    if (Get-Item -LiteralPath $link -Force -ErrorAction SilentlyContinue) { continue }
    if ((Test-Path -LiteralPath $sourceFile -PathType Leaf) -or $name -in 'auth.json','auth.json.lock','auth.lock','config.toml') {
        New-Item -ItemType SymbolicLink -Path $link -Target $sourceFile | Out-Null
    }
}
