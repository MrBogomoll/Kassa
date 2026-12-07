param(
    [Parameter(Mandatory)][string]$BuildTools,
    [Parameter(Mandatory)][string]$AndroidJar,
    [Parameter(Mandatory)][string]$JavaHome,
    [Parameter(Mandatory)][string]$KeyStore,
    [Parameter(Mandatory)][string]$PasswordFile,
    [Parameter(Mandatory)][string]$Output,
    [string]$Alias = "kassa"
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
    $classes = Join-Path $build 'classes'
    $dex = Join-Path $build 'dex'
    @($assets,$classes,$dex) | ForEach-Object { New-Item -ItemType Directory -Path $_ -Force | Out-Null }
    function Invoke-BuildTool([string]$program, [string[]]$arguments) {
        & $program @arguments
        if ($LASTEXITCODE -ne 0) { throw "$program failed ($LASTEXITCODE)." }
    }
    $java = Join-Path $JavaHome 'bin/java.exe'
    $javac = Join-Path $JavaHome 'bin/javac.exe'
    $jar = Join-Path $JavaHome 'bin/jar.exe'
    $aapt = Join-Path $BuildTools 'aapt2.exe'
    $aligner = Join-Path $BuildTools 'zipalign.exe'
    $signer = Join-Path $BuildTools 'lib/apksigner.jar'
    $d8 = Join-Path $BuildTools 'lib/d8.jar'
    $resources = Join-Path $build 'resources.zip'
    $iconDirectory = Join-Path $build 'artwork/drawable-nodpi'
    $iconResources = Join-Path $build 'artwork.zip'
    $bytecode = Join-Path $build 'classes.jar'
    $unsigned = Join-Path $build 'unsigned.apk'
    $aligned = Join-Path $build 'aligned.apk'
    Invoke-BuildTool python @((Join-Path $PSScriptRoot 'build_web.py'),(Join-Path $assets 'index.html'))
    Copy-Item -LiteralPath (Join-Path $app 'updates/repository.txt') -Destination (Join-Path $assets 'release-repository.txt') -Force
    $javaSources = @(Get-ChildItem -LiteralPath (Join-Path $app 'android') -Filter '*.java' -File | ForEach-Object { $_.FullName })
    Invoke-BuildTool $javac (@('--release','8','-encoding','UTF-8','-classpath',$AndroidJar,'-d',$classes) + $javaSources)
    Invoke-BuildTool $jar @('cf',$bytecode,'-C',$classes,'.')
    Invoke-BuildTool $java @('-cp',$d8,'com.android.tools.r8.D8','--release','--min-api','24','--lib',$AndroidJar,'--output',$dex,$bytecode)
    Invoke-BuildTool $aapt @('compile','--dir',(Join-Path $app 'android/res'),'-o',$resources)
    New-Item -ItemType Directory -Force -Path $iconDirectory | Out-Null
    $icon = Join-Path $iconDirectory 'kassa_fox.png'
    Copy-Item -LiteralPath (Join-Path $app 'assets/fox.png') -Destination $icon -Force
    Invoke-BuildTool $aapt @('compile','-o',$iconResources,$icon)
    Invoke-BuildTool $aapt @('link','-I',$AndroidJar,'--manifest',(Join-Path $app 'android/AndroidManifest.xml'),'-A',$assets,'-o',$unsigned,$resources,$iconResources)
    Invoke-BuildTool python @('-c','import sys, zipfile; archive=zipfile.ZipFile(sys.argv[1],"a",zipfile.ZIP_DEFLATED); archive.write(sys.argv[2],"classes.dex"); archive.close()',$unsigned,(Join-Path $dex 'classes.dex'))
    Invoke-BuildTool $aligner @('-p','-f','4',$unsigned,$aligned)
    Invoke-BuildTool $java @('--enable-native-access=ALL-UNNAMED','-jar',$signer,'sign','--ks',$KeyStore,'--ks-pass',"file:$PasswordFile",'--ks-key-alias',$Alias,'--v4-signing-enabled','false','--out',$Output,$aligned)
    Invoke-BuildTool $java @('-jar',$signer,'verify','--verbose','--print-certs',$Output)
    Invoke-BuildTool $aapt @('dump','badging',$Output)
} finally {
    $stage = (Resolve-Path -LiteralPath $build).ProviderPath
    if ([System.IO.Path]::GetDirectoryName($stage) -eq $buildRoot -and [System.IO.Path]::GetFileName($stage) -eq $stageName) {
        Remove-Item -LiteralPath $stage -Recurse -Force
    }
}
