<#
  Publishes the Relay Online server and points the app at it.

    .\scripts\publish-online.ps1            # publish the Worker
    .\scripts\publish-online.ps1 -Build     # publish it and build the app with the new address

  The Worker needs a workers.dev subdomain once; Cloudflare only creates that in the dashboard
  (Workers & Pages), not through the API. Everything else here runs on its own.

  The secrets come from %USERPROFILE%\.relay-keys\ (never from the repository): the ticket
  secret signs the rooms' one-minute tickets, the admin key opens the statistics page.
#>
param(
  [switch] $Build
)

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$keys = Join-Path $env:USERPROFILE ".relay-keys"
$server = Join-Path $root "server"

$origLocation = Get-Location
$origErrorAction = $ErrorActionPreference

function RestoreEnvironment {
  Set-Location $origLocation
  $global:ErrorActionPreference = $origErrorAction
}

function Fail($message) {
  Write-Host $message -ForegroundColor Yellow
  RestoreEnvironment
  exit 1
}

# The API token from the secrets folder, unless the person already has one in the environment.
if (-not $env:CLOUDFLARE_API_TOKEN) {
  $tokenFile = Join-Path $keys "cloudflare-token.txt"
  if (-not (Test-Path $tokenFile)) { Fail "No Cloudflare token in $keys\cloudflare-token.txt" }
  $env:CLOUDFLARE_API_TOKEN = (Get-Content $tokenFile -Raw).Trim()
}

Set-Location $server
# wrangler writes warnings to the error stream; they aren't failures, so the calls below look
# at the exit code instead of at the error stream.
$ErrorActionPreference = "Continue"

Write-Host "`n== Database" -ForegroundColor Cyan
npx.cmd wrangler d1 migrations apply relay --remote
if ($LASTEXITCODE -ne 0) { Fail "The migrations failed." }

$secretFiles = @{
  TICKET_SECRET = "online-ticket-secret.txt"
  ADMIN_KEY    = "online-admin-key.txt"
}
foreach ($name in @("TICKET_SECRET", "ADMIN_KEY")) {
  $file = Join-Path $keys $secretFiles[$name]
  if (-not (Test-Path $file)) { Fail "Missing $file" }
  Write-Host "`n== Secret $name" -ForegroundColor Cyan
  (Get-Content $file -Raw).Trim() | npx.cmd wrangler secret put $name
  if ($LASTEXITCODE -ne 0) { Fail "The secret $name failed." }
}

Write-Host "`n== Publish" -ForegroundColor Cyan
$out = npx.cmd wrangler deploy 2>&1 | Out-String
Write-Host $out
if ($LASTEXITCODE -ne 0) { Fail "The deploy failed. Does the account have a workers.dev subdomain?" }

$urlMatch = [regex]::Match($out, "https://[a-zA-Z0-9.-]+\.(?:workers\.dev|[a-zA-Z0-9.-]+)")
$url = $urlMatch.Value
if (-not $url) { Fail "Couldn't read the address out of the deploy output." }
$urlFile = Join-Path $server "url.txt"
[System.IO.File]::WriteAllText($urlFile, $url, [System.Text.UTF8Encoding]::new($false))
Write-Host "The app now talks to $url (the address is in server\url.txt, which is not in the repository)." -ForegroundColor Green

if ($Build) {
  Set-Location $root
  Write-Host "`n== Build" -ForegroundColor Cyan
  npm.cmd run app
  if ($LASTEXITCODE -ne 0) { Fail "The build failed." }
}

RestoreEnvironment
