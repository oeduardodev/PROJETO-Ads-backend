param(
    [ValidatePattern('^[A-Za-z0-9._-]{1,80}$')]
    [string]$Subject = 'owner',
    [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    $project = Get-Content -Raw -LiteralPath '.vercel/project.json' | ConvertFrom-Json
    if ($project.projectName -ne 'alem-do-sisu-api') {
        throw 'Vincule o backend ao projeto alem-do-sisu-api na Vercel.'
    }

    # An optional first code is encrypted for the current Windows account.
    # A new login always requires a new one-time code.
    $code = $null
    $firstLogin = Join-Path '.vercel' "initial-$Subject.clixml"
    if (Test-Path -LiteralPath $firstLogin -PathType Leaf) {
        $entry = Import-Clixml -LiteralPath $firstLogin
        Remove-Item -LiteralPath $firstLogin
        if ($entry.ExpiresAt -gt [DateTime]::UtcNow.AddSeconds(30)) {
            $code = [PSCredential]::new($Subject, $entry.Code).GetNetworkCredential().Password
        }
    }

    if (-not $code) {
        if (-not $env:VERCEL_TOKEN) {
            Write-Host 'Verificando o acesso da sua conta na Vercel...'
            $ErrorActionPreference = 'Continue'
            npx.cmd --yes vercel whoami *> $null
            $signedIn = $LASTEXITCODE -eq 0
            $ErrorActionPreference = 'Stop'
            if (-not $signedIn) {
                Write-Host 'Entre na Vercel com a conta do projeto para gerar seu codigo.'
                npx.cmd --yes vercel login
                if ($LASTEXITCODE -ne 0) { throw 'Login na Vercel incompleto.' }
            }
        }
        Write-Host 'Gerando o codigo de acesso...'
        $output = npx.cmd --yes vercel env run -e production -- node apps/api/admin-code.mjs $Subject
        if ($LASTEXITCODE -ne 0) { throw 'Falha ao emitir o codigo. Confira sua conta na Vercel.' }
        $code = $output | Where-Object { $_ -match '^[A-Za-z0-9_-]{43}$' } | Select-Object -Last 1
    }

    if ($code -notmatch '^[A-Za-z0-9_-]{43}$') { throw 'Codigo indisponivel.' }
    $url = 'https://alem-do-sisu.vercel.app/admin/login?returnUrl=%2Fadmin%2Fsources'
    Write-Host "Conta $Subject - copie o codigo de uso unico para o painel."
    Write-Host 'Valido por 5 minutos a partir da emissao.'
    Write-Host $code -ForegroundColor Green
    Write-Host $url
    if (-not $NoBrowser) {
        Start-Process -FilePath $url
        Read-Host 'Depois de entrar, pressione Enter para fechar' | Out-Null
    }
} finally {
    Pop-Location
}
