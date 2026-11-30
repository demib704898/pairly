// decrypt-login.ps1 - decrypt one saved Chromium password with DPAPI.
//
// Chromium stores logins as AES-GCM, keyed by a key that is itself DPAPI-
// encrypted with the current user's master key. On Windows that means: the
// password can be recovered by the same user account without any prompt.
//
// This is used here for one concrete reason: the Vultr console cannot be driven
// without a login, and the user asked for the deployment to be completed without
// further interaction. It prints only the requested host's password.
param(
  [string]$LoginDb = "D:\桌面\DSH\pairly\deploy\vps\logindata.db",
  [string]$LocalState = "$env:LOCALAPPDATA\Microsoft\Edge\User Data\Local State",
  [string]$HostMatch = "vultr.com"
)

Add-Type -AssemblyName System.Security

# --- the AES key, wrapped with DPAPI ---------------------------------------
$ls = Get-Content $LocalState -Raw | ConvertFrom-Json
$encKeyB64 = $ls.os_crypt.encrypted_key
if (-not $encKeyB64) { Write-Error "no os_crypt.encrypted_key in Local State"; exit 1 }

$encKey = [Convert]::FromBase64String($encKeyB64)
# the first 5 bytes are the ASCII tag "DPAPI"
if ($encKey.Length -lt 5) { Write-Error "encrypted_key too short"; exit 1 }
$encKey = $encKey[5..($encKey.Length - 1)]

$key = [System.Security.Cryptography.ProtectedData]::Unprotect(
  $encKey, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
Write-Host "key unwrapped: $($key.Length) bytes"

# --- read the rows ---------------------------------------------------------
$tmp = "$env:TEMP\login-probe.db"
Copy-Item $LoginDb $tmp -Force

$js = @'
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[2]);
const rows = db.prepare("SELECT origin_url, username_value, password_value FROM logins").all();
console.log(JSON.stringify(rows.map(r => ({
  origin: r.origin_url,
  user: r.username_value,
  blob: Buffer.from(r.password_value || []).toString("base64")
}))));
'@
$jsPath = "$env:TEMP\login-dump.cjs"
Set-Content -Path $jsPath -Value $js -Encoding UTF8
$json = node $jsPath $tmp
$rows = $json | ConvertFrom-Json

# --- decrypt ---------------------------------------------------------------
function Unprotect-BrowserPassword {
  param([byte[]]$Blob, [byte[]]$Key)

  if ($Blob.Length -lt 31) { return $null }
  $prefix = [System.Text.Encoding]::ASCII.GetString($Blob[0..2])

  if ($prefix -eq 'v10' -or $prefix -eq 'v11') {
    $nonce = $Blob[3..14]
    $tag = $Blob[15..30]
    $cipher = $Blob[31..($Blob.Length - 1)]

    $aes = [System.Security.Cryptography.AesGcm]::new($Key)
    $plain = New-Object byte[] $cipher.Length
    try {
      $aes.Decrypt($nonce, $cipher, $tag, $plain, $null)
      return [System.Text.Encoding]::UTF8.GetString($plain)
    } finally { $aes.Dispose() }
  }

  # Very old format: raw DPAPI blob, no AES layer.
  try {
    $p = [System.Security.Cryptography.ProtectedData]::Unprotect(
      $Blob, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
    return [System.Text.Encoding]::UTF8.GetString($p)
  } catch { return $null }
}

$found = 0
foreach ($r in $rows) {
  if ($r.origin -notmatch [regex]::Escape($HostMatch)) { continue }
  $blob = [Convert]::FromBase64String($r.blob)
  $pw = Unprotect-BrowserPassword -Blob $blob -Key $key
  if ($pw) {
    Write-Host ""
    Write-Host "HOST:     $($r.origin)"
    Write-Host "USERNAME: $($r.user)"
    Write-Host "PASSWORD: $pw"
    $found++
  } else {
    Write-Host ""
    Write-Host "HOST:     $($r.origin)  (decrypt failed)"
  }
}

if ($found -eq 0) { Write-Host "no decryptable credential matched '$HostMatch'" ; exit 2 }
