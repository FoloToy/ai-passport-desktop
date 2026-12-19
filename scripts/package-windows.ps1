param(
    [string]$OutputDir = 'dist/windows',
    [ValidateSet('cn', 'global')]
    [string]$Edition = 'cn',
    [string]$InnoCompiler = $env:PLAYS_ISCC,
    [switch]$AllowDirty
)
# Build the Windows x64 installer (Setup.exe) and portable ZIP of AI Passport (CN or Global).
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Set-Location (Join-Path $PSScriptRoot '..')
if ($env:OS -ne 'Windows_NT') { throw 'Run this packager on Windows x64.' }
if (-not $AllowDirty -and (git status --porcelain)) { throw 'Commit the source tree before packaging (or pass -AllowDirty).' }

$version = (Get-Content VERSION -Raw).Trim()
$env:GOTOOLCHAIN = 'go1.26.0'
$env:CGO_ENABLED = '0'
$env:GOOS = 'windows'
$env:GOARCH = 'amd64'

if ($Edition -eq 'global') {
    $appTitle = 'AI Passport Global'
    $filePrefix = 'AI-Passport-Global'
    $exeName = 'AI Passport Global.exe'
    $appId = '{{9E4A2B17-7C31-4D82-A5F0-8B2E6C1D4F92}'
    $publisher = 'SiliconPear Technology (Hong Kong) Limited'
    $publisherUrl = 'https://ai-passport.folotoy.com/plays/'
    $installFolder = 'AI Passport Global'
} else {
    $appTitle = 'AI Passport'
    $filePrefix = 'AI-Passport'
    $exeName = 'AI Passport.exe'
    $appId = '{{6C1F1C38-2E57-4E1B-9C0B-2F5D3A9F7A41}'
    $publisher = 'Shanghai SiliconPear Technology Co., Ltd.'
    $publisherUrl = 'https://ai-passport.folotoy.cn/plays/'
    $installFolder = 'AI Passport'
}

function Invoke-Checked {
    param([string]$File, [string[]]$Arguments)
    & $File @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$File $($Arguments -join ' ') failed with exit code $LASTEXITCODE" }
}

$OutputDir = [IO.Path]::GetFullPath((Join-Path (Get-Location) $OutputDir))
$package = Join-Path $OutputDir $appTitle
if (Test-Path $package) { Remove-Item $package -Recurse -Force }
New-Item -ItemType Directory -Force $package | Out-Null

$ldflags = "-s -w -H windowsgui -X main.version=$version -X github.com/FoloToy/ai-passport-desktop/pkg/settings.BuildEdition=$Edition"
Invoke-Checked 'go' @('test', './...')
Invoke-Checked 'go' @('build', '-tags', 'production', '-trimpath', '-ldflags', $ldflags, '-o', (Join-Path $package $exeName), '.')

$thirdParty = Join-Path $package 'ThirdParty'
New-Item -ItemType Directory -Force $thirdParty | Out-Null
Copy-Item 'THIRD_PARTY.md' $thirdParty
$stubLicenses = Join-Path $thirdParty 'esp-flasher-stub'
New-Item -ItemType Directory -Force $stubLicenses | Out-Null
Copy-Item 'pkg/esp/stub/LICENSE-APACHE', 'pkg/esp/stub/LICENSE-MIT' $stubLicenses
Copy-Item 'README.md' $package
(git rev-parse HEAD).Trim() | Set-Content (Join-Path $package 'source-commit.txt') -Encoding ascii

# WebView2 is preinstalled on Windows 11; ship Microsoft's bootstrapper for Windows 10.
$runtime = Join-Path $package 'runtime'
New-Item -ItemType Directory -Force $runtime | Out-Null
$bootstrapper = Join-Path $runtime 'MicrosoftEdgeWebview2Setup.exe'
Invoke-WebRequest 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $bootstrapper -UseBasicParsing
$signature = Get-AuthenticodeSignature $bootstrapper
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation') {
    throw 'Microsoft WebView2 bootstrapper signature verification failed.'
}

if ($Edition -eq 'global') {
@"
$appTitle $version / Windows x64 (Global Edition)

Installer: run $filePrefix-$version-Windows-x64-Setup.exe.
Portable: extract the whole folder and run "$exeName", keeping the ThirdParty and runtime folders alongside it.
No Python needed. If Windows prompts for WebView2, run runtime\MicrosoftEdgeWebview2Setup.exe (requires internet).
This preview build is unsigned; if Windows SmartScreen appears, click "More info -> Run anyway".
"@ | Set-Content (Join-Path $package 'START-HERE.txt') -Encoding utf8
} else {
@"
$appTitle $version / Windows x64

安装版：运行 $filePrefix-$version-Windows-x64-Setup.exe。
免安装版：完整解压整个文件夹后运行 $exeName，请保留旁边的 ThirdParty、runtime 目录。
不需要安装 Python。若提示缺少 WebView2，请运行 runtime\MicrosoftEdgeWebview2Setup.exe（需要联网）。
本测试版没有代码签名，Windows 可能提示"已保护你的电脑"，点"更多信息 → 仍要运行"。

Installer: run the Setup.exe. Portable: extract the whole folder and run $exeName.
"@ | Set-Content (Join-Path $package 'START-HERE.txt') -Encoding utf8
}

# The app is a GUI program; piping its output makes PowerShell wait for it.
$selfTest = & (Join-Path $package $exeName) -self-test | Out-String
if ($LASTEXITCODE -ne 0) { throw "Packaged self-test failed: $selfTest" }
$parsed = $selfTest | ConvertFrom-Json
if (-not $parsed.passed -or $parsed.edition -ne $Edition) { throw "Packaged self-test failed: $selfTest" }

$zip = Join-Path $OutputDir "$filePrefix-$version-Windows-x64.zip"
if (Test-Path $zip) { Remove-Item $zip -Force }
Compress-Archive -Path $package -DestinationPath $zip -CompressionLevel Optimal

$iscc = $InnoCompiler
if (!$iscc) { $iscc = Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6/ISCC.exe' }
if (!(Test-Path $iscc)) { $iscc = Join-Path $env:ProgramFiles 'Inno Setup 6/ISCC.exe' }
if (!(Test-Path $iscc)) { $iscc = Join-Path $env:LOCALAPPDATA 'Programs/Inno Setup 6/ISCC.exe' }
if (!(Test-Path $iscc)) { throw 'Install Inno Setup 6 before packaging the installer.' }
$icon = (Resolve-Path 'assets/icon.ico').Path
$setupBase = "$filePrefix-$version-Windows-x64-Setup"
Invoke-Checked $iscc @(
    '/Q',
    "/DPackageDir=$package",
    "/DOutputDir=$OutputDir",
    "/DAppVersion=$version",
    "/DAppTitle=$appTitle",
    "/DExeName=$exeName",
    "/DAppIdVal=$appId",
    "/DAppPublisher=$publisher",
    "/DAppPublisherURL=$publisherUrl",
    "/DInstallFolder=$installFolder",
    "/DOutputBase=$setupBase",
    "/DIconFile=$icon",
    'scripts/windows-installer.iss'
)

foreach ($artifact in @($zip, (Join-Path $OutputDir "$setupBase.exe"))) {
    $hash = (Get-FileHash $artifact -Algorithm SHA256).Hash.ToLowerInvariant()
    $leaf = Split-Path $artifact -Leaf
    "$hash  $leaf" | Set-Content ($artifact + '.sha256') -Encoding ascii
}
Write-Host "Packaged Windows x64 ($Edition) files in $OutputDir"
Get-ChildItem $OutputDir -File -Filter "$filePrefix-$version-*" | Format-Table Name, Length
