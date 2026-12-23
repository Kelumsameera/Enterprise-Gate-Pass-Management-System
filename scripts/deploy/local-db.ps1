# Sets up a MongoDB on this server instead of MongoDB Atlas. Run once; safe to run again. Steps: docs/local-database.md
# Every password is made here at random and written only to .env. Nothing is shown.
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
Set-Location $root
$keys = "$root\infrastructure\mongo"; $envFile = "$root\.env"
function Run { $exe, $rest = $args; & $exe @rest; if ($LASTEXITCODE -ne 0) { throw "$exe $($rest[0..2] -join ' ') failed ($LASTEXITCODE)" } }
function New-Secret($bytes) { $b = New-Object byte[] $bytes; $r = [Security.Cryptography.RandomNumberGenerator]::Create(); $r.GetBytes($b); $r.Dispose(); $b }
function New-Hex { ([BitConverter]::ToString((New-Secret 24)) -replace '-').ToLower() }

if (-not (Test-Path "$keys\server.pem")) {
  $openssl = Join-Path (Split-Path (Split-Path (Get-Command git).Source)) 'usr\bin\openssl.exe'
  # "Continue": openssl reports progress on the error output.
  $ErrorActionPreference = 'Continue'
  & $openssl req -x509 -newkey rsa:3072 -nodes -days 3650 -subj '/CN=mongo' -addext 'subjectAltName=DNS:mongo,DNS:localhost' -keyout "$keys\private.key" -out "$keys\ca.pem" 2>$null
  $ErrorActionPreference = 'Stop'
  if ($LASTEXITCODE -ne 0) { throw 'The certificate could not be made' }
  [IO.File]::WriteAllText("$keys\replica.key", [Convert]::ToBase64String((New-Secret 96)))
  [IO.File]::WriteAllText("$keys\server.pem", [IO.File]::ReadAllText("$keys\private.key") + [IO.File]::ReadAllText("$keys\ca.pem"))
  Remove-Item "$keys\private.key"
}
if (-not (Select-String -Path $envFile -Pattern '^MONGODB_OWNER_URI=.' -Quiet)) {
  Copy-Item $envFile "$envFile.before-local-db"
  Run icacls "$envFile.before-local-db" /inheritance:r /grant:r "${env:USERNAME}:F" | Out-Null
  $tail = '@mongo:27017/?replicaSet=gpms&authSource=admin&tls=true&tlsCAFile=/etc/gpms-db/ca.pem'
  $new = [ordered]@{ COMPOSE_FILE = 'docker-compose.yml;docker-compose.local-db.yml'; COMPOSE_PROFILES = 'backup'; MONGODB_URI = "mongodb://gpms_app:$(New-Hex)$tail"
    MONGODB_BACKUP_URI = "mongodb://gpms_backup:$(New-Hex)$tail"; MONGODB_OWNER_URI = "mongodb://gpms_owner:$(New-Hex)$tail" }
  if (-not (Select-String -Path $envFile -Pattern '^BACKUP_KEY=.' -Quiet)) { $new.BACKUP_KEY = [Convert]::ToBase64String((New-Secret 32)) }
  $lines = @([IO.File]::ReadAllLines($envFile) | Where-Object { -not ($_ -cmatch '^([A-Z_]+)=' -and $new.Contains($matches[1])) })
  $lines += '# Database on this server. Made by scripts/deploy/local-db.ps1.'
  foreach ($k in $new.Keys) { $lines += "$k=$($new[$k])" }
  [IO.File]::WriteAllText($envFile, ($lines -join "`n") + "`n")
}
$owner = ([IO.File]::ReadAllLines($envFile) | Where-Object { $_ -match '^MONGODB_OWNER_URI=' }) -replace '^MONGODB_OWNER_URI=mongodb://gpms_owner:([0-9a-f]+)@.*$', '$1'
if ($owner -notmatch '^[0-9a-f]{48}$') { throw 'MONGODB_OWNER_URI in .env was not made by this script' }

Run docker compose config -q
Run docker compose build api
Run docker compose up -d mongo
# MongoDB allows this without a password only from inside its own container, and only until the first account exists.
$script = @"
try { rs.initiate({ _id: 'gpms', members: [{ _id: 0, host: 'mongo:27017' }] }) } catch (e) { if (![13, 23].includes(e.code)) throw e }
for (let i = 0; !db.hello().isWritablePrimary; i++) { if (i > 60) throw new Error('MongoDB is not ready'); sleep(1000) }
try { db.getSiblingDB('admin').createUser({ user: 'gpms_owner', pwd: '$owner', roles: ['root'] }) } catch (e) { if (e.code !== 13) throw e }
"@
foreach ($try in 1..20) {
  docker compose exec -T mongo mongosh --quiet --host localhost --tls --tlsCAFile /keys/ca.pem --eval 'db.hello().ok' | Out-Null
  if ($LASTEXITCODE -eq 0) { break }
  if ($try -eq 20) { throw 'MongoDB does not answer. See: docker compose logs mongo' }
  Start-Sleep -Seconds 3
}
$script | docker compose exec -T mongo bash -c 'umask 077; cat > /tmp/setup.js; mongosh --quiet --host localhost --tls --tlsCAFile /keys/ca.pem --file /tmp/setup.js; r=$?; rm /tmp/setup.js; exit $r'
if ($LASTEXITCODE -ne 0) { throw 'The database could not be prepared' }
Run docker compose run --rm tools backend/src/database/migrate.ts
Run docker compose run --rm tools backend/src/database/local-accounts.ts
Run docker compose run --rm api node backend/src/database/check.ts
Write-Output 'The database is ready. Start the application with: docker compose up -d --wait'
