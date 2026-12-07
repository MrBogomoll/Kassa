[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$AppExe,
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$WebViewBootstrapper,
    [switch]$QaInstaller
)
$ErrorActionPreference = 'Stop'
$app = Get-Item -LiteralPath $AppExe
$versionInfo = $app.VersionInfo
$displayVersion = $versionInfo.ProductVersion
if ($displayVersion -notmatch '^(?<base>\d+\.\d+\.\d+)(?:_b\.(?<beta>[1-9]\d*))?$') {
    throw 'Некорректная версия Kassa.exe.'
}
$base = $Matches.base
$beta = $Matches.beta
$version = if ($beta) { "$base-beta.$beta" } else { $base }
$revision = if ($beta) { $beta } else { '0' }
$numeric = "$base.$revision"
if ($versionInfo.FileVersion -ne $numeric) { throw 'Версии Kassa.exe не совпадают.' }

$options = @(
    (Join-Path $PSScriptRoot 'KassaSetup.csproj'),
    '-c', 'Release',
    "-p:AppPayload=$($app.FullName)",
    "-p:Version=$version",
    "-p:AssemblyVersion=$numeric",
    "-p:FileVersion=$numeric",
    "-p:InformationalVersion=$displayVersion",
    '-o', $OutputDirectory
)
if ($QaInstaller) {
    $options += '-p:QaInstaller=true'
} else {
    $bootstrapper = (Resolve-Path -LiteralPath $WebViewBootstrapper).Path
    $signature = Get-AuthenticodeSignature -LiteralPath $bootstrapper
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(^|,\s*)CN=Microsoft Corporation(,|$)') {
        throw 'Не удалось проверить подпись установщика WebView2.'
    }
    $options += "-p:WebViewBootstrapper=$bootstrapper"
}

& dotnet publish @options
if ($LASTEXITCODE -ne 0) { throw 'Не удалось собрать установщик.' }
$compiled = Join-Path $OutputDirectory 'KassaSetup.exe'
$prefix = if ($QaInstaller) { 'QA-' } else { '' }
$setupName = "$($prefix)Kassa-$displayVersion-Windows-x64-Setup.exe"
$output = Join-Path $OutputDirectory $setupName
Move-Item -LiteralPath $compiled -Destination $output -Force

$info = (Get-Item -LiteralPath $output).VersionInfo
if ($info.ProductName -cne 'Список ниггадяев' -or $info.FileDescription -cne 'Установщик списка ниггадяев' -or
    $info.ProductVersion -ne $displayVersion -or $info.FileVersion -ne $numeric) {
    throw 'Метаданные установщика не совпадают с версией приложения.'
}
Get-Item -LiteralPath $output
