$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$base=Join-Path $PSScriptRoot '..\..\backend\data\android-private'
$vault=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'SFL-Shift\Signing'
[void][IO.Directory]::CreateDirectory($vault)
$file=Join-Path $vault 'release.dpapi'
$legacy=Join-Path $base 'signing.password'
if (!(Test-Path -LiteralPath $file)) {
    if (!(Test-Path -LiteralPath $legacy)) { throw 'Existing release credential required. No signing identity was changed.' }
    $source=[IO.File]::ReadAllBytes($legacy)
    $encrypted=[Security.Cryptography.ProtectedData]::Protect($source,$null,'CurrentUser')
    [IO.File]::WriteAllBytes($file,$encrypted)
}
$plain=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($file),$null,'CurrentUser')
if(Test-Path -LiteralPath $legacy){
    if([Convert]::ToBase64String($plain) -cne [Convert]::ToBase64String([IO.File]::ReadAllBytes($legacy))){throw 'Credential mismatch'}
    Remove-Item -LiteralPath $legacy
}
$env:SFL_SIGN_PASS=[Text.Encoding]::UTF8.GetString($plain).Trim()
try {
    Push-Location (Join-Path $PSScriptRoot '..\..')
    try {
        & node companion/shift-android/build.mjs @args
        if ($LASTEXITCODE -ne 0) {throw 'Android build failed'}
    } finally {Pop-Location}
} finally {Remove-Item Env:SFL_SIGN_PASS; [Array]::Clear($plain,0,$plain.Length)}
