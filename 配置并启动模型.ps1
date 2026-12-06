param([switch]$Offline)

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$entryPoint = Join-Path $PSScriptRoot '启动模型演示.py'
if (-not (Test-Path -LiteralPath $entryPoint -PathType Leaf)) {
    throw 'Python entry script is missing. Keep the launcher and its Python script in the same folder.'
}

$baseUrl = ''
$model = ''
$secret = $null
$credential = $null
if (-not $Offline) {
    $baseUrl = (Read-Host 'Model API base URL (DeepSeek: https://api.deepseek.com)').Trim().TrimEnd('/')
    $model = (Read-Host 'Model ID').Trim()
    if ((!$baseUrl.StartsWith('https://') -and $baseUrl -notmatch '^http://(127\.0\.0\.1|localhost):\d+(/|$)') -or !$model) {
        throw 'Enter an HTTPS API base URL or a local HTTP URL, and a model ID.'
    }
    $secret = Read-Host 'API key (input hidden, press Enter if not needed)' -AsSecureString
    $credential = [pscredential]::new('model-api', $secret)
}
$previous = @{}
foreach ($name in @('LLM_BASE_URL','LLM_MODEL','LLM_API_KEY')) {
    $previous[$name] = [Environment]::GetEnvironmentVariable($name,'Process')
}
try {
    $env:LLM_BASE_URL = $baseUrl
    $env:LLM_MODEL = $model
    $env:LLM_API_KEY = if ($credential) { $credential.GetNetworkCredential().Password } else { '' }
    & (Join-Path $PSScriptRoot '启动交我心.ps1')
    if ($LASTEXITCODE -ne 0) { throw "Python exited with code $LASTEXITCODE." }
} finally {
    foreach ($name in $previous.Keys) {
        [Environment]::SetEnvironmentVariable($name,$previous[$name],'Process')
    }
    if ($secret) { $secret.Dispose() }
}
