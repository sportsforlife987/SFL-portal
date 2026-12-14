$ErrorActionPreference = 'Stop'
$portal = 'http://127.0.0.1:3000/'
$server = $null
function Test-Portal {
    $headers = & curl.exe --noproxy '*' --max-time 1 --silent --dump-header - --output NUL $portal
    return [bool]($headers -match '^X-System-1: ready')
}
try {
    if (-not (Test-Portal)) {
        $env:HOST = '127.0.0.1'
        $env:PORT = '3000'
        $preview = Join-Path $PSScriptRoot 'backend/data/system1-preview.sqlite'
        if (Test-Path -LiteralPath $preview) {
            $env:ATTENDANCE_DB = $preview
        } elseif (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'backend/data/system1.sqlite'))) {
            $env:MANAGER_PASSWORD = Read-Host 'Choose an initial manager password (12 characters minimum)' -MaskInput
        }
        $node = (Get-Command node.exe).Source
        $logs = Join-Path $PSScriptRoot 'backend/data'
        [void][IO.Directory]::CreateDirectory($logs)
        $server = Start-Process -FilePath $node -ArgumentList '--env-file-if-exists=.env.local','backend/src/server.js' -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logs 'local-start.log') -RedirectStandardError (Join-Path $logs 'local-start-error.log')
        for ($attempt = 0; $attempt -lt 20; $attempt++) {
            if (Test-Portal) { break }
            if ($server.HasExited) {
                $serverError = Get-Content -LiteralPath (Join-Path $logs 'local-start-error.log') -Raw
                throw "SFL-portal exited during startup. $serverError"
            }
            Start-Sleep -Milliseconds 250
        }
        if (-not (Test-Portal)) { throw 'SFL-portal did not become reachable on port 3000.' }
    }
    Write-Host "SFL-portal is ready at $portal"
    Start-Process $portal
} catch {
    if ($server -and -not $server.HasExited) { Stop-Process -Id $server.Id }
    Write-Error $_
}
