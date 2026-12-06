$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$entryPoint = Join-Path $PSScriptRoot 'start_jiaowoxin.py'
$projectPython = Join-Path $PSScriptRoot '.venv/Scripts/python.exe'
if (Test-Path -LiteralPath $projectPython) {
    & $projectPython $entryPoint
    exit $LASTEXITCODE
}
$python = Get-Command python -ErrorAction SilentlyContinue
if ($python) {
    & $python.Source $entryPoint
} else {
    & py -3 $entryPoint
}
