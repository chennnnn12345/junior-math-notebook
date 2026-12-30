param(
    [int]$Port = 8765,
    [switch]$DeepSeek,
    [switch]$SaveDeepSeekKey,
    [switch]$LocalAccounts,
    [string]$LanAddress,
    [string]$CloudLoginUrl,
    [switch]$CloudAccounts,
    [switch]$OpenBrowser,
    [switch]$ClassroomDemo
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'runtime-paths.ps1')
function Get-WorkbenchPython {
    # A copied Windows venv may point at a Python installation on the original PC.
    # Use the recipient's matching interpreter with the included binary packages.
    $runtime = Get-Command python.exe -ErrorAction SilentlyContinue
    $launcher = Get-Command py.exe -ErrorAction SilentlyContinue
    $probe = 'import sys; print(sys.executable) if sys.version_info[:2] == (3, 13) and sys.maxsize > 2**32 else sys.exit(1)'
    $candidates = @($ocrPython, $runtime.Source, $launcher.Source)
    foreach ($candidate in $candidates) {
        if (-not $candidate -or -not (Test-Path -LiteralPath $candidate)) { continue }
        $options = @()
        if ($candidate -eq $launcher.Source) { $options += '-3.13' }
        try { $found = & $candidate @options -I -B -c $probe 2>$null } catch { continue }
        if ($LASTEXITCODE -ne 0 -or -not $found) { continue }
        return @{ Path = $found; SupportsOcr = $true }
    }
    if ($runtime) { return @{ Path = $runtime.Source; SupportsOcr = $false } }
    throw 'Install 64-bit Python 3.13 for Windows and add python.exe to PATH.'
}

$interpreter = Get-WorkbenchPython
$python = $interpreter.Path
$pythonFlags = @('-B')
if ($interpreter.SupportsOcr -and $python -ne $ocrPython) {
    # Load only the supplied packages. Global GPU libraries can conflict with Paddle.
    $env:PYTHONPATH = Join-Path $PSScriptRoot '.venv-ocr/Lib/site-packages'
    $pythonFlags += '-S'
}
$ocrFlags = @()
if ($interpreter.SupportsOcr -and (Test-Path -LiteralPath (Join-Path $PSScriptRoot '.venv-ocr/Lib/site-packages/paddle')) -and
    (Test-Path -LiteralPath (Join-Path $ocrModels 'PaddleOCR-VL-1.6/model.safetensors')) -and
    (Test-Path -LiteralPath (Join-Path $ocrModels 'PP-DocLayoutV3/inference.pdiparams'))) {
    $ocrFlags = @('--ocr-models', $ocrModels)
} else {
    Write-Warning 'OCR requires 64-bit Python 3.13, the included models and a CUDA GPU. Photo recognition is disabled.'
}

if ($ClassroomDemo) {
    if ($LocalAccounts -or $LanAddress -or $CloudAccounts -or $CloudLoginUrl -or $DeepSeek -or $SaveDeepSeekKey) {
        throw 'Start the classroom demo separately from other account and DeepSeek modes.'
    }
    if (-not $PSBoundParameters.ContainsKey('Port')) { $Port = 8766 }
    $demoFlags = @('--classroom-demo')
    if ($OpenBrowser) { $demoFlags += '--open-browser' }
    & $python @pythonFlags (Join-Path $PSScriptRoot 'Server/server.py') --data-dir $dataRoot --port $Port @demoFlags @ocrFlags
    exit $LASTEXITCODE
}

if ($SaveDeepSeekKey -or ($DeepSeek -and -not $env:DEEPSEEK_API_KEY -and -not (Test-Path -LiteralPath $deepSeekKeyPath))) {
    $secret = Read-Host 'DeepSeek official API key' -AsSecureString
    try {
        $key = [System.Net.NetworkCredential]::new('', $secret).Password.Trim()
        if (-not $key) { throw 'No DeepSeek API key entered.' }
        if ($SaveDeepSeekKey) {
            try {
                $headers = @{ Authorization = 'Bearer ' + $key }
                $null = Invoke-RestMethod -Uri 'https://api.deepseek.com/models' -Method Get -TimeoutSec 12 -Headers $headers
            } catch {
                if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 401) {
                    throw 'DeepSeek rejected this API key. Check the key in the DeepSeek API platform and try again.'
                }
                throw 'Could not validate the key with DeepSeek. Check your connection and try again.'
            }
            $protectedKey = ConvertTo-SecureString -String $key -AsPlainText -Force
            try {
                $null = New-Item -Type Directory -Path (Split-Path -Parent $deepSeekKeyPath) -Force
                ConvertFrom-SecureString -SecureString $protectedKey | Set-Content -LiteralPath $deepSeekKeyPath
                Write-Host 'DeepSeek key saved for this Windows user.'
            } finally {
                $protectedKey.Dispose()
            }
        }
        $env:DEEPSEEK_API_KEY = $key
    } finally {
        $key = $null
        $secret.Dispose()
    }
    if ($SaveDeepSeekKey) { return }
}
if (-not $env:DEEPSEEK_API_KEY -and (Test-Path -LiteralPath $deepSeekKeyPath)) {
    try {
        $secret = ConvertTo-SecureString -String (Get-Content -LiteralPath $deepSeekKeyPath -Raw).Trim()
        try {
            $env:DEEPSEEK_API_KEY = [System.Net.NetworkCredential]::new('', $secret).Password
        } finally {
            $secret.Dispose()
        }
    } catch {
        if ($DeepSeek) { throw 'The saved DeepSeek key cannot be read. Run again with -SaveDeepSeekKey to replace it.' }
        Write-Warning 'The saved DeepSeek key cannot be read. DeepSeek analysis is disabled for this run.'
    }
}
if ($CloudAccounts -or $CloudLoginUrl) {
    if ($LocalAccounts -or $LanAddress) { throw 'Choose either cloud login or local account debugging.' }
    $bridgeSettings = if (Test-Path -LiteralPath $bridgeKeyPath) {
        Get-Content -LiteralPath $bridgeKeyPath -Raw | ConvertFrom-Json
    }
    if (-not $CloudLoginUrl) {
        $CloudLoginUrl = $bridgeSettings.url
        if (-not $CloudLoginUrl) { throw 'No saved cloud login gateway. Start with -CloudLoginUrl to configure it.' }
    }
    $gatewayHost = ([uri]$CloudLoginUrl).DnsSafeHost
    $env:NO_PROXY = (@(($env:NO_PROXY -split ',') + '127.0.0.1' + 'localhost' + $gatewayHost) |
        Where-Object { $_ } | Select-Object -Unique) -join ','
}
if ($CloudLoginUrl -and -not $env:MATH_WEB_BRIDGE_KEY) {
    $bridgeSecret = if ($bridgeSettings -and ($bridgeSettings.url -ceq $CloudLoginUrl)) {
        ConvertTo-SecureString -String $bridgeSettings.encryptedKey
    } else {
        Read-Host 'CloudBase login bridge key' -AsSecureString
    }
    try {
        $env:MATH_WEB_BRIDGE_KEY = [System.Net.NetworkCredential]::new('', $bridgeSecret).Password
    } finally {
        $bridgeSecret.Dispose()
    }
}
$serverFlags = @()
if ($LocalAccounts -or $LanAddress) { $serverFlags += '--local-accounts' }
if ($LanAddress) { $serverFlags += @('--lan-address', $LanAddress) }
if ($CloudLoginUrl) { $serverFlags += @('--cloud-login-url', $CloudLoginUrl) }
if ($OpenBrowser) { $serverFlags += '--open-browser' }
& $python @pythonFlags (Join-Path $PSScriptRoot 'Server/server.py') --data-dir $dataRoot --port $Port @serverFlags @ocrFlags
exit $LASTEXITCODE
