# Builds the Windows setup and the Android app for one server. Steps: docs/apps.md
#   powershell -ExecutionPolicy Bypass -File apps\build.ps1 -Server https://gatepass.example.com
# Needs: NSIS, Python with Pillow, a JDK, and the Android SDK (build tools and one platform). Results: dist\apps
param([Parameter(Mandatory)][string]$Server, [string]$Version = '1.0.0', [string]$KeyFolder = "$env:USERPROFILE\gate-pass-android-key")
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot; $out = "$(Split-Path $here)\dist\apps"; $work = Join-Path $env:TEMP 'gpms-apps'
if ($Server -notmatch '^https://[A-Za-z0-9.-]+(:\d+)?$') { throw 'Server must look like https://gatepass.example.com' }
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw 'Version must look like 1.0.0' }
$n = $Version.Split('.'); $code = [int]$n[0] * 10000 + [int]$n[1] * 100 + [int]$n[2]
# "Continue": some of these programs report progress on the error output.
function Run { $exe, $rest = $args; $ErrorActionPreference = 'Continue'; & $exe @rest | Out-Host; if ($LASTEXITCODE -ne 0) { throw "$(Split-Path $exe -Leaf) failed ($LASTEXITCODE)" } }
if (Test-Path $work) { Remove-Item $work -Recurse -Force }
New-Item -ItemType Directory -Force "$work\win", "$work\java", "$work\classes", $out | Out-Null
$utf8 = New-Object Text.UTF8Encoding $false
Run python "$here\icons.py" "$work\icons"

# --- Windows. The WebView2 library is Microsoft's own; its signature is checked.
$wv = '1.0.4402.50'; $kit = "$env:LOCALAPPDATA\gpms-build\webview2-$wv"
if (-not (Test-Path "$kit\LICENSE.txt")) {
  New-Item -ItemType Directory -Force $kit | Out-Null
  [Net.ServicePointManager]::SecurityProtocol = 'Tls12'; $ProgressPreference = 'SilentlyContinue'
  Invoke-WebRequest "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$wv/microsoft.web.webview2.$wv.nupkg" -OutFile "$work\wv.zip" -UseBasicParsing
  Expand-Archive "$work\wv.zip" $kit -Force
}
$w = "$work\win"
Copy-Item "$kit\lib\net462\Microsoft.Web.WebView2.Core.dll", "$kit\lib\net462\Microsoft.Web.WebView2.WinForms.dll", "$work\icons\GatePass.ico" $w
Copy-Item "$kit\LICENSE.txt" "$w\WebView2-LICENSE.txt"
foreach ($a in 'win-x64', 'win-x86', 'win-arm64') { New-Item -ItemType Directory -Force "$w\runtimes\$a\native" | Out-Null; Copy-Item "$kit\runtimes\$a\native\WebView2Loader.dll" "$w\runtimes\$a\native" }
foreach ($f in Get-ChildItem $w -Recurse -Filter *.dll) { $s = Get-AuthenticodeSignature $f.FullName; if ($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation') { throw "$($f.Name) is not signed by Microsoft" } }
[IO.File]::WriteAllText("$work\Server.cs", "using System.Reflection;`n[assembly: AssemblyVersion(`"$Version.0`")][assembly: AssemblyTitle(`"Gate Pass`")][assembly: AssemblyProduct(`"Gate Pass`")][assembly: AssemblyCompany(`"SmartInnovate`")]`nstatic class ServerAddress { public const string Value = `"$Server/`"; }`n", $utf8)
Run "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /codepage:65001 /target:winexe /platform:anycpu /optimize+ "/out:$w\GatePass.exe" "/win32icon:$w\GatePass.ico" "/win32manifest:$here\windows\app.manifest" /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll "/r:$w\Microsoft.Web.WebView2.Core.dll" "/r:$w\Microsoft.Web.WebView2.WinForms.dll" "$here\windows\GatePass.cs" "$work\Server.cs"
Run "${env:ProgramFiles(x86)}\NSIS\makensis.exe" /V2 /INPUTCHARSET UTF8 "/DFILES=$w" "/DVERSION=$Version" "/DOUT=$out\GatePassSetup.exe" "$here\windows\setup.nsi"

# --- Android
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { "$env:LOCALAPPDATA\Android\Sdk" }
$tools = (Get-ChildItem "$sdk\build-tools" -Directory | Sort-Object { [version]($_.Name -replace '-.*') } | Select-Object -Last 1).FullName; $jar = "$sdk\platforms\android-36\android.jar"
Copy-Item "$here\android\res" "$work\res" -Recurse; Copy-Item "$work\icons\res\*" "$work\res" -Recurse -Force
Copy-Item "$here\android\java\*.java" "$work\java"
[IO.File]::WriteAllText("$work\java\Server.java", "package com.smartinnovate.gatepass;`nfinal class Server { static final String ADDRESS = `"$Server/`", VERSION = `"$Version`"; }`n", $utf8)
Run "$tools\aapt2.exe" compile --dir "$work\res" -o "$work\res.zip"
Run "$tools\aapt2.exe" link -o "$work\base.apk" -I $jar --manifest "$here\android\AndroidManifest.xml" --java "$work\java" --min-sdk-version 26 --target-sdk-version 35 --version-code $code --version-name $Version "$work\res.zip"
Run javac -nowarn '-Xlint:-options' -encoding UTF-8 --release 11 -cp $jar -d "$work\classes" (Get-ChildItem "$work\java" -Recurse -Filter *.java | ForEach-Object FullName)
Run java -cp "$tools\lib\d8.jar" com.android.tools.r8.D8 --release --min-api 26 --lib $jar --output $work (Get-ChildItem "$work\classes" -Recurse -Filter *.class | ForEach-Object FullName)
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::Open("$work\base.apk", 'Update'); try { [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "$work\classes.dex", 'classes.dex') } finally { $zip.Dispose() }
Run "$tools\zipalign.exe" -f -P 16 4 "$work\base.apk" "$work\aligned.apk"
# Phones accept a new version only when it is signed with the same key. Without this folder, everyone must uninstall first.
$store = "$KeyFolder\gate-pass.keystore"; $pass = "$KeyFolder\password.txt"
if (-not (Test-Path $store)) {
  New-Item -ItemType Directory -Force $KeyFolder | Out-Null
  Run icacls $KeyFolder /inheritance:r /grant:r "${env:USERNAME}:(OI)(CI)F"
  $b = New-Object byte[] 24; $r = [Security.Cryptography.RandomNumberGenerator]::Create(); $r.GetBytes($b); $r.Dispose()
  [IO.File]::WriteAllText($pass, ([BitConverter]::ToString($b) -replace '-').ToLower())
  Run keytool -genkeypair -keystore $store -storetype PKCS12 '-storepass:file' $pass -alias gatepass -keyalg RSA -keysize 3072 -validity 10950 -dname 'CN=Gate Pass, O=SmartInnovate'
}
Run java -jar "$tools\lib\apksigner.jar" sign --ks $store --ks-key-alias gatepass --ks-pass "file:$pass" --out "$out\GatePass.apk" "$work\aligned.apk"
Run java -jar "$tools\lib\apksigner.jar" verify --min-sdk-version 26 "$out\GatePass.apk"
Remove-Item "$out\*.idsig" -ErrorAction SilentlyContinue

# --- What the download page reads
$list = [ordered]@{ version = $Version; server = $Server }
foreach ($x in @('windows', 'GatePassSetup.exe'), @('android', 'GatePass.apk')) { $f = Get-Item "$out\$($x[1])"; $list[$x[0]] = [ordered]@{ file = $f.Name; size = $f.Length; sha256 = (Get-FileHash $f.FullName).Hash.ToLower() } }
[IO.File]::WriteAllText("$out\apps.json", ($list | ConvertTo-Json -Depth 3), $utf8)
Get-ChildItem $out | Format-Table Name, Length -AutoSize | Out-Host
