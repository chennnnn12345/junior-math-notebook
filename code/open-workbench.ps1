param([switch]$NoBrowser, [switch]$ClassroomDemo)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'runtime-paths.ps1')
$useCloud = (-not $ClassroomDemo) -and (Test-Path -LiteralPath $bridgeKeyPath)
$port = if ($ClassroomDemo) { 8766 } else { 8765 }
$origin = "http://127.0.0.1:$port"
$loginPage = if ($useCloud -or $ClassroomDemo) { "$origin/#/login" } else { "$origin/#/relay" }
$expectedMode = if ($ClassroomDemo) { 'classroom-demo' } elseif ($useCloud) { 'cloud' } else { 'demo' }

function Get-WorkbenchAccount {
    try {
        $body = & curl.exe --noproxy '*' -f -s --max-time 2 "$origin/api/account"
        if ($LASTEXITCODE -eq 0) { $body | ConvertFrom-Json }
    } catch {
        return $null
    }
}

try {
    $account = Get-WorkbenchAccount
    if (-not $account) {
        $launcher = Join-Path $PSScriptRoot 'start.ps1'
        & $launcher -CloudAccounts:$useCloud -ClassroomDemo:$ClassroomDemo -OpenBrowser:(-not $NoBrowser)
        exit $LASTEXITCODE
    }
    $mode = if ($account.enabled -eq $false) { 'demo' } else { $account.mode }
    if ($mode -ne $expectedMode) {
        throw "Port $port is serving a different login mode. Close that service and open the workbench again."
    }
    if (-not $NoBrowser) {
        Start-Process $loginPage
        if ($ClassroomDemo) { Start-Process "http://localhost:$port/#/login" }
    }
    Write-Host "Workbench is ready at $loginPage"
} catch {
    Write-Host $_.Exception.Message
    exit 1
}
