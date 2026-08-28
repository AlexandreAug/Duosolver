$ErrorActionPreference = "Stop"

if (-not (Get-Command ollama -ErrorAction SilentlyContinue)) {
    Write-Host "Ollama não encontrado. Instale em https://ollama.com/download/windows" -ForegroundColor Yellow
    exit 1
}

[Environment]::SetEnvironmentVariable("OLLAMA_ORIGINS", "chrome-extension://kpnbnolpdmlllnajidifhcbdjcekcggn", "User")
Write-Host "Somente a origem do DuoSolver foi autorizada para o usuário atual." -ForegroundColor Green
Write-Host "Feche e reabra o Ollama antes de continuar." -ForegroundColor Yellow
Write-Host "Depois execute: ollama pull qwen3:14b"
