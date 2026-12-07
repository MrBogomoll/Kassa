# Сборка из исходников

Команды выполняются в PowerShell на Windows из корня репозитория. Обе платформы используют общий интерфейс из папки `web`. Для его сборки нужен Python 3.10 или новее с командой `python` в PATH.

## Windows x64

Установи .NET SDK версии, указанной в [global.json](global.json). Для сборки установщика скачай у Microsoft **WebView2 Evergreen Bootstrapper** и сохрани файл `MicrosoftEdgeWebview2Setup.exe`. Мастер установки использует его для установки WebView2 Runtime, если среды ещё нет на компьютере.

Сначала собери интерфейс, затем исполняемый файл приложения.

```powershell
python tools/build_web.py generated/index.html
dotnet publish windows/Kassa.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -o generated/windows
```

Для сборки установщика укажи путь к скачанному файлу Microsoft. Скрипт проверит его цифровую подпись и возьмёт версию из собранного `Kassa.exe`.

```powershell
$bootstrapper = Read-Host 'Полный путь к MicrosoftEdgeWebview2Setup.exe'
.\installer-dotnet\Build-Setup.ps1 -AppExe .\generated\windows\Kassa.exe -OutputDirectory .\generated\installer -WebViewBootstrapper $bootstrapper
```

Готовый файл появится в `generated/installer/Kassa-<версия>-Windows-x64-Setup.exe`.

Для совместимости с выпущенной версией 0.1.0 установщик сохраняет прежние значения полей `ProductName` и `FileDescription` в свойствах EXE. По этим полям установленная версия проверяет файл обновления.

## Android

Понадобятся JDK (например, JDK 25), Android SDK Build Tools 36.0.0, платформа Android SDK 36 и хранилище с ключом для подписи APK. Укажи каталог SDK в переменной окружения `ANDROID_HOME`, а каталог JDK в `JAVA_HOME`. Скрипт читает пароль хранилища из отдельного файла. Храни файл пароля и ключ за пределами репозитория.

```powershell
$keyStorePath = Read-Host 'Полный путь к хранилищу подписи'
$passwordPath = Read-Host 'Полный путь к файлу с паролем хранилища'
$keyAlias = Read-Host 'Имя ключа в хранилище'
$manifest = [xml](Get-Content -Raw -Encoding UTF8 android/AndroidManifest.xml)
$releaseVersion = $manifest.DocumentElement.GetAttribute('versionName', 'http://schemas.android.com/apk/res/android')
$outputDir = New-Item -ItemType Directory -Force generated/apk
$params = @{
    BuildTools   = Join-Path $env:ANDROID_HOME 'build-tools/36.0.0'
    AndroidJar   = Join-Path $env:ANDROID_HOME 'platforms/android-36/android.jar'
    JavaHome     = $env:JAVA_HOME
    KeyStore     = $keyStorePath
    PasswordFile = $passwordPath
    Alias        = $keyAlias
    Output       = Join-Path $outputDir.FullName "Kassa-$releaseVersion-Android.apk"
}
.\tools\Build-Android.ps1 @params
```

Скрипт сам собирает интерфейс, компилирует Java-код, подписывает APK и проверяет подпись. Готовый файл появится в `generated/apk`. Чтобы Android принял APK как обновление установленной сборки, используй тот же ключ подписи и увеличь `versionCode` в [манифесте](android/AndroidManifest.xml).

## Обновления из GitHub

Имя публичного репозитория в формате `owner/repo` хранится в [updates/repository.txt](updates/repository.txt) и включается в обе сборки. Если собираешь свой вариант приложения, укажи в этом файле свой репозиторий до сборки. Пустой файл оставляет проверку обновлений из GitHub отключённой.

Для стабильного выпуска используй тег вида `v0.1.0`. Прикрепи к выпуску файлы `Kassa-<версия>-Windows-x64-Setup.exe` и `Kassa-<версия>-Android.apk` с той же версией. Приложение ищет готовые файлы по этим именам в последнем стабильном выпуске.
