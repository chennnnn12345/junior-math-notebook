# Only private account data and Windows-protected keys live outside the project.
$projectRoot = Split-Path -Parent $PSScriptRoot
$dataRoot = Join-Path ($projectRoot + '.local') 'code/DateBase/data'
if (-not (Test-Path -LiteralPath $dataRoot -PathType Container)) {
    $dataRoot = Join-Path $PSScriptRoot 'DateBase/data'
}
$bridgeKeyPath = Join-Path $dataRoot 'cloud-login-key.json'
$deepSeekKeyPath = Join-Path $dataRoot 'deepseek-key.dpapi'
$ocrPython = Join-Path $PSScriptRoot '.venv-ocr/Scripts/python.exe'
$ocrModels = Join-Path $PSScriptRoot 'Server/.ocr-cache/manual'
