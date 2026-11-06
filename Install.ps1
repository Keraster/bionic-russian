param([switch]$Restore, [switch]$Check)
$ErrorActionPreference = 'Stop'
try {
    if (-not $Check -and (Get-Process -Name Bionic -ErrorAction SilentlyContinue)) {
        throw 'Полностью закрой Bionic через значок в трее (Quit / Exit) и запусти скрипт снова. Принудительно закрывать приложение скрипт не будет.'
    }
    $nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
    $nodePath = if ($nodeCommand) { $nodeCommand.Source } else {
        $bundledNode = Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe'
        if (Test-Path -LiteralPath $bundledNode) { $bundledNode }
    }
    if (-not $nodePath) { throw 'Не найден Node.js 18 или новее. Установи Node.js и повтори запуск.' }
    $patchArgs = @((Join-Path $PSScriptRoot 'install.cjs'))
    if ($Restore) { $patchArgs += '--restore' }
    if ($Check) { $patchArgs += '--check' }
    & $nodePath @patchArgs
    if ($LASTEXITCODE -ne 0) { throw "Установщик завершился с кодом $LASTEXITCODE." }
    Write-Host 'Готово.' -ForegroundColor Green
} catch {
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}
