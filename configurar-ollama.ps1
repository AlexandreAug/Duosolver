param(
    [string]$AccurateModel = "qwen3:14b",
    [string]$FastModel = "qwen3:4b",
    [switch]$PullModels
)

$ErrorActionPreference = "Stop"
$ExtensionOrigin = "chrome-extension://kpnbnolpdmlllnajidifhcbdjcekcggn"

function Find-OllamaExecutable {
    $Command = Get-Command ollama -ErrorAction SilentlyContinue
    if ($Command) { return $Command.Source }

    $Candidates = @(
        (Join-Path $env:LOCALAPPDATA "Programs\Ollama\ollama.exe"),
        (Join-Path $env:LOCALAPPDATA "Ollama\ollama.exe"),
        (Join-Path $env:ProgramFiles "Ollama\ollama.exe")
    )

    return $Candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}

$OllamaExecutable = Find-OllamaExecutable
if (-not $OllamaExecutable) {
    Write-Host "Ollama não encontrado. Instale em https://ollama.com/download/windows" -ForegroundColor Yellow
    exit 1
}

$ExistingOrigins = [Environment]::GetEnvironmentVariable("OLLAMA_ORIGINS", "User")
$AuthorizedOrigins = @($ExistingOrigins -split ',' | ForEach-Object { $_.Trim() } | Where-Object { $_ }) + @($ExtensionOrigin)
[Environment]::SetEnvironmentVariable("OLLAMA_ORIGINS", (($AuthorizedOrigins | Select-Object -Unique) -join ','), "User")
Write-Host "Origem autorizada: $ExtensionOrigin" -ForegroundColor Green
Write-Host "Ollama encontrado em: $OllamaExecutable" -ForegroundColor Green

# Flash attention reduz o uso de VRAM do contexto e acelera prompts longos em
# GPUs NVIDIA recentes, sem alterar as respostas.
[Environment]::SetEnvironmentVariable("OLLAMA_FLASH_ATTENTION", "1", "User")
Write-Host "OLLAMA_FLASH_ATTENTION=1 configurado." -ForegroundColor Green
Write-Host "Encerre completamente o Ollama e abra-o novamente para aplicar a origem." -ForegroundColor Yellow

if ($PullModels) {
    Write-Host "Baixando modelo principal $AccurateModel..." -ForegroundColor Cyan
    & $OllamaExecutable pull $AccurateModel
    if ($LASTEXITCODE -ne 0) { throw "Falha ao baixar $AccurateModel (código $LASTEXITCODE)." }
    Write-Host "Baixando modelo rápido $FastModel..." -ForegroundColor Cyan
    & $OllamaExecutable pull $FastModel
    if ($LASTEXITCODE -ne 0) { throw "Falha ao baixar $FastModel (código $LASTEXITCODE)." }
} else {
    Write-Host "Depois da reinicialização, execute:" -ForegroundColor Cyan
    Write-Host "  ollama pull $AccurateModel"
    Write-Host "  ollama pull $FastModel"
    Write-Host "Ou execute novamente este script com -PullModels."
}
