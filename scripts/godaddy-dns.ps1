# Creates/updates A records on GoDaddy DNS.
# Needs user env vars GODADDY_KEY and GODADDY_SECRET (developer.godaddy.com, Production key).
# Usage: powershell -File scripts/godaddy-dns.ps1 -Domain zad-shipping.com -Ip 185.2.103.69 -Names feasibility,dashboard.feasibility
param(
  [string]$Domain = 'zad-shipping.com',
  [string]$Ip = '185.2.103.69',
  [string[]]$Names = @('feasibility', 'dashboard.feasibility')
)

$key = [Environment]::GetEnvironmentVariable('GODADDY_KEY', 'User')
$secret = [Environment]::GetEnvironmentVariable('GODADDY_SECRET', 'User')
if (-not $key -or -not $secret) { Write-Error 'GODADDY_KEY / GODADDY_SECRET not set'; exit 1 }

$headers = @{ Authorization = "sso-key ${key}:${secret}"; 'Content-Type' = 'application/json' }
foreach ($name in $Names) {
  $uri = "https://api.godaddy.com/v1/domains/$Domain/records/A/$name"
  $body = ConvertTo-Json -InputObject @(@{ data = $Ip; ttl = 600 })
  try {
    Invoke-RestMethod -Method Put -Uri $uri -Headers $headers -Body $body | Out-Null
    Write-Host "OK  $name.$Domain -> $Ip"
  } catch {
    Write-Host "ERR $name.$Domain : $($_.ErrorDetails.Message)"
  }
}
