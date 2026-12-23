# Alternates server counts and runs the same hold storm each time.
# Run from the lastseat folder:
#   powershell -ExecutionPolicy Bypass -File load\compare-instances.ps1
param(
  [int[]]$Plan = @(1, 3, 1, 3),
  [string]$Duration = '30s'
)

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

# "1.3s", "828.59ms" or "509.8µs" to milliseconds.
function ToMs([string]$s) {
  if ($s -match '^([\d.]+)(\D+)$') {
    $v = [double]$Matches[1]
    if ($Matches[2] -eq 's') { return $v * 1000 }
    if ($Matches[2] -eq 'ms') { return $v }
    return $v / 1000
  }
  return [double]::NaN
}

$rows = @()
$run = 0
foreach ($servers in $Plan) {
  $run++
  Write-Host "Run $run of $($Plan.Count): $servers server(s)..."

  powershell -ExecutionPolicy Bypass -File load\load-mode.ps1 -RateLimits off -Servers $servers *> $null

  Push-Location server
  $env:JWT_SECRET = 'dev-only-secret-change-me'
  npm run seed:load *> $null
  Remove-Item Env:JWT_SECRET -ErrorAction SilentlyContinue
  Pop-Location

  Start-Sleep -Seconds 5
  $text = k6 run -e "DURATION=$Duration" load/k6/hold-storm.js 2>&1 | Out-String

  $reqs = [regex]::Match($text, 'http_reqs\.+:\s+(\d+)\s+([\d.]+)/s')
  $dur = [regex]::Match($text, 'http_req_duration\.+:\s+avg=\S+\s+min=\S+\s+med=(\S+)\s+max=(\S+)\s+p\(90\)=\S+\s+p\(95\)=(\S+)')
  $fail = [regex]::Match($text, 'http_req_failed\.+:\s+([\d.]+)%')

  if (-not ($reqs.Success -and $dur.Success -and $fail.Success)) {
    Write-Host "Could not read the k6 summary for run $run. Last lines:"
    ($text -split "`n" | Select-Object -Last 15) -join "`n"
    continue
  }

  $rows += [pscustomobject]@{
    Run       = $run
    Servers   = $servers
    ReqPerSec = [math]::Round([double]$reqs.Groups[2].Value, 0)
    P50ms     = [math]::Round((ToMs $dur.Groups[1].Value), 0)
    P95ms     = [math]::Round((ToMs $dur.Groups[3].Value), 0)
    Maxms     = [math]::Round((ToMs $dur.Groups[2].Value), 0)
    FailedPct = [double]$fail.Groups[1].Value
  }
}

# Back to the normal setup: 3 servers, rate limits on.
powershell -ExecutionPolicy Bypass -File load\load-mode.ps1 -RateLimits on -Servers 3 *> $null

$every = $rows | Format-Table -AutoSize | Out-String
$avg = $rows | Group-Object Servers | ForEach-Object {
  [pscustomobject]@{
    Servers   = $_.Name
    ReqPerSec = [math]::Round(($_.Group | Measure-Object ReqPerSec -Average).Average, 0)
    P50ms     = [math]::Round(($_.Group | Measure-Object P50ms -Average).Average, 0)
    P95ms     = [math]::Round(($_.Group | Measure-Object P95ms -Average).Average, 0)
    Maxms     = [math]::Round(($_.Group | Measure-Object Maxms -Average).Average, 0)
  }
} | Format-Table -AutoSize | Out-String

$report = "Hold storm, 200 users, $Duration per run. Runs alternate between server counts.`n`n--- every run ---$every--- average per server count ---$avg"
$report | Out-File -Encoding utf8 docs\session-09-instances.txt
$report
Write-Host 'Servers restored to normal mode (3 servers, rate limits on).'