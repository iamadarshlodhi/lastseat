# Starts the server containers in a known state for load tests.
# Usage, from the lastseat folder:
#   powershell -ExecutionPolicy Bypass -File load\load-mode.ps1 -RateLimits off -Servers 3 [-Build]
#   powershell -ExecutionPolicy Bypass -File load\load-mode.ps1 -RateLimits on  -Servers 3   (back to normal)
param(
  [ValidateSet('on', 'off')]
  [string]$RateLimits = 'on',
  [ValidateRange(1, 6)]
  [int]$Servers = 3,
  [switch]$Build
)

# The same secret the load-test cookies are signed with (see seed-load.ts).
$env:JWT_SECRET = 'dev-only-secret-change-me'
$env:RATE_LIMIT_DISABLED = if ($RateLimits -eq 'off') { 'true' } else { 'false' }

$composeArgs = @('up', '-d', '--force-recreate', '--scale', "server=$Servers", '--wait')
if ($Build) {
  $composeArgs += '--build'
}
$composeArgs += 'server'

try {
  docker compose @composeArgs
} finally {
  Remove-Item Env:JWT_SECRET -ErrorAction SilentlyContinue
  Remove-Item Env:RATE_LIMIT_DISABLED -ErrorAction SilentlyContinue
}

"--- servers ---"
docker ps --filter "name=lastseat-server" --format "{{.Names}}" | Sort-Object | ForEach-Object {
  "$_  RATE_LIMIT_DISABLED=" + (docker exec $_ printenv RATE_LIMIT_DISABLED)
}