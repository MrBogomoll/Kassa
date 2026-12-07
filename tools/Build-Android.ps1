param(
    [Parameter(Mandatory)][string]$BuildTools,
    [Parameter(Mandatory)][string]$AndroidJar,
    [Parameter(Mandatory)][string]$JavaHome,
    [Parameter(Mandatory)][string]$KeyStore,
    [Parameter(Mandatory)][string]$PasswordFile,
    [Parameter(Mandatory)][string]$Output,
    [string]$Alias = "kassa",
    [string]$YandexClientId = $env:KASSA_YANDEX_CLIENT_ID
)
$ErrorActionPreference = 'Stop'
$app = Split-Path -Parent $PSScriptRoot
$buildRoot = [System.IO.Path]::GetFullPath((Join-Path $app 'generated/android'))
$stageName = [guid]::NewGuid().ToString('N')
$build = Join-Path $buildRoot $stageName
New-Item -ItemType Directory -Path $buildRoot -Force | Out-Null
New-Item -ItemType Directory -Path $build -ErrorAction Stop | Out-Null
try {
    $assets = Join-Path $build 'assets'
    $sources = Join-Path $build 'java'
    $toolchain = Join-Path $app 'generated/android-toolchain'
    @($assets,$sources,$toolchain) | ForEach-Object { New-Item -ItemType Directory -Path $_ -Force | Out-Null }
    function Invoke-BuildTool([string]$program, [string[]]$arguments) {
        & $program @arguments
        if ($LASTEXITCODE -ne 0) { throw "$program failed ($LASTEXITCODE)." }
    }
    $java = Join-Path $JavaHome 'bin/java.exe'
    $aapt = Join-Path $BuildTools 'aapt2.exe'
    $signer = Join-Path $BuildTools 'lib/apksigner.jar'
    $iconDirectory = Join-Path $build 'artwork/drawable-nodpi'
    Invoke-BuildTool python @((Join-Path $PSScriptRoot 'build_web.py'),(Join-Path $assets 'index.html'))
    Copy-Item -LiteralPath (Join-Path $app 'updates/repository.txt') -Destination (Join-Path $assets 'release-repository.txt') -Force
    Get-ChildItem -LiteralPath (Join-Path $app 'android') -Filter '*.java' -File | Copy-Item -Destination $sources
    New-Item -ItemType Directory -Force -Path $iconDirectory | Out-Null
    $icon = Join-Path $iconDirectory 'kassa_fox.png'
    Copy-Item -LiteralPath (Join-Path $app 'assets/fox.png') -Destination $icon -Force
    $gradle = Join-Path $toolchain 'gradle-9.1.0/bin/gradle.bat'
    if (!(Test-Path -LiteralPath $gradle)) {
        $archive = Join-Path $toolchain 'gradle-9.1.0-bin.zip'
        Invoke-BuildTool 'curl.exe' @('-fsSL','--retry','2','https://downloads.gradle.org/distributions/gradle-9.1.0-bin.zip','-o',$archive)
        if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne 'a17ddd85a26b6a7f5ddb71ff8b05fc5104c0202c6e64782429790c933686c806') {
            throw 'Gradle distribution checksum mismatch.'
        }
        Invoke-BuildTool 'tar.exe' @('-xf',$archive,'-C',$toolchain)
    }
    $platform = Split-Path -Parent (Resolve-Path -LiteralPath $AndroidJar).Path
    $sdk = Split-Path -Parent (Split-Path -Parent $platform)
    if (!(Test-Path -LiteralPath (Join-Path $sdk 'platforms/android-36/android.jar')) -or !(Test-Path -LiteralPath (Join-Path $sdk 'build-tools/36.0.0/aapt2.exe'))) {
        # Earlier builds accepted separately unpacked platform and build-tools archives.
        $sdk = Join-Path $build 'sdk'
        New-Item -ItemType Directory -Force -Path "$sdk/platforms","$sdk/build-tools" | Out-Null
        Copy-Item -LiteralPath $platform -Destination "$sdk/platforms/android-36" -Recurse
        Copy-Item -LiteralPath $BuildTools -Destination "$sdk/build-tools/36.0.0" -Recurse
    }
    $savedJava = $env:JAVA_HOME
    $savedSdk = $env:ANDROID_HOME
    $savedSdkRoot = $env:ANDROID_SDK_ROOT
    try {
        $env:JAVA_HOME = $JavaHome
        $env:ANDROID_HOME = $sdk
        $env:ANDROID_SDK_ROOT = $sdk
        Invoke-BuildTool $gradle @('--console=plain','--max-workers=4','--gradle-user-home',"$toolchain/gradle-home",'--project-cache-dir',"$build/gradle-cache",'-p',"$app/android","-Pstage=$build","-PyandexClientId=$YandexClientId",'-Pandroid.useAndroidX=true','assembleRelease')
    } finally {
        $env:JAVA_HOME = $savedJava
        $env:ANDROID_HOME = $savedSdk
        $env:ANDROID_SDK_ROOT = $savedSdkRoot
    }
    $apks = @(Get-ChildItem -Path "$build/build/outputs/apk/release" -File -Filter '*-unsigned.apk')
    if ($apks.Count -ne 1) { throw 'Gradle must produce exactly one unsigned release APK.' }
    Invoke-BuildTool $java @('--enable-native-access=ALL-UNNAMED','-jar',$signer,'sign','--ks',$KeyStore,'--ks-pass',"file:$PasswordFile",'--ks-key-alias',$Alias,'--v4-signing-enabled','false','--out',$Output,$apks[0].FullName)
    Invoke-BuildTool $java @('-jar',$signer,'verify','--verbose','--print-certs',$Output)
    Invoke-BuildTool $aapt @('dump','badging',$Output)
} finally {
    $stage = (Resolve-Path -LiteralPath $build).ProviderPath
    if ([System.IO.Path]::GetDirectoryName($stage) -eq $buildRoot -and [System.IO.Path]::GetFileName($stage) -eq $stageName) {
        Remove-Item -LiteralPath $stage -Recurse -Force
    }
}
