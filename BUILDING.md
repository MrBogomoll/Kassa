# Сборка «Кассы» из исходников

Команды выполняются в PowerShell на Windows из корня репозитория. Обе платформы используют общий интерфейс из папки `web`. Для его сборки нужен Python 3.10 или новее с командой `python` в PATH.

## Проверка размеров окна

После сборки интерфейса командой `python tools/build_web.py generated/index.html` выполни `node tests/browser/resizing.mjs`. Для проверки нужен пакет Node.js `playwright-core` и установленный для него Chromium. Путь к другому исполняемому файлу Chromium можно задать переменной `KASSA_CHROMIUM`. Проверка открывает пять разделов с тестовыми данными, сужает и расширяет окно в режимах Windows и Android.

Команда `node tests/browser/pull-refresh.mjs` проверяет жест обновления на Android в Chromium, включая короткое вытягивание, отмену и ожидание синхронизации.

Команда `node tests/browser/history-scroll.mjs` проверяет прокрутку истории участника при повороте телефона. Сценарий начинает жест на заголовке, суммах, месяце и кнопке «+», затем проверяет внесение платежа обычным нажатием.

## Проверка взносов и экспорта

После сборки интерфейса запусти `node tests/browser/quick-payments.mjs` и `node tests/browser/export-xlsx.mjs` с тем же Chromium. Первый сценарий проверяет быстрый ввод, отмену и переключение месяцев. Второй проверяет передачу книги Excel в режиме Android и Windows, отмену сохранения, выбор примечаний и сохранность копии JSON. Для чтения книги тест использует стандартные модули Python.

Команда `node --test tests/export-xlsx.test.mjs` проверяет пустые списки, зачёт переплат, списание долгов, освобождения и длинную историю без запуска браузера.

Для проверки диаграмм задолженности и печатного отчёта запусти `node --test tests/debt-charts.test.mjs tests/debt-xlsx.test.mjs`. После сборки интерфейса команда `node tests/browser/debt-charts.mjs` проверяет выбор участника и периода, отмену сохранения и содержимое файла, переданного приложению на обеих платформах.

Команда `node tests/browser/debt-layout.mjs` сравнивает ширину столбцов в обеих диаграммах долгов и проверяет подписи и горизонтальную прокрутку для списков из 11 и 29 участников.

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

Установщик открывается под названием «Касса». Его поля `ProductName` и `FileDescription` в свойствах EXE сохраняют прежнее название для совместимости. При обновлении ранее установленные версии проверяют эти поля вместе с номером версии.

## Android

При первой сборке скрипт скачивает Gradle и Android-библиотеки Google для входа в аккаунт. Для повторных сборок они сохраняются в `generated/android-toolchain`.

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

## Вход в Google для собственных сборок

Обе платформы используют один проект Google Cloud с включённым Google Drive API. В Google Auth Platform настрой аудиторию приложения и разрешение `https://www.googleapis.com/auth/drive.file`. Для тестовой аудитории добавь нужные аккаунты в Test users.

- **Windows.** Создай клиент типа Desktop app. Скачанный JSON держи вне репозитория. Передай полный путь в команду `dotnet publish` параметром `-p:KassaGoogleDesktopConfig=...`. При локальной разработке можно положить этот файл в `%LOCALAPPDATA%\KassaLedger\google-desktop.json` для сборки без встроенной регистрации.
- **Android.** Создай клиент типа Android для пакета `com.mrbogomoll.kassaledger`. Укажи SHA-1 сертификата, которым подписана твоя сборка. Идентификатор клиента определяется сервисами Google Play по пакету и подписи.

## Вход в Яндекс для собственных сборок

Зарегистрируй одно приложение в Яндекс OAuth для обеих платформ. Выбери разрешение `cloud_api:disk.app_folder`, чтобы «Касса» могла читать и записывать списки в своей папке на Яндекс Диске. Для Windows укажи Redirect URI `http://127.0.0.1:42813/`. Для Android укажи пакет `com.mrbogomoll.kassaledger` и SHA-256 сертификата подписи APK.

Обе сборки используют один публичный `ClientID`. Секрет клиента для сборки не требуется.

- **Windows.** Сохрани JSON с единственным полем `{"client_id":"<ClientID>"}` и добавь к команде `dotnet publish windows/Kassa.csproj` параметр `"-p:KassaYandexDesktopConfig=C:\путь\yandex-desktop.json"`. При локальной разработке приложение также может прочитать этот файл из `%LOCALAPPDATA%\KassaLedger\yandex-desktop.json`.
- **Android.** Добавь `-YandexClientId '<ClientID>'` к команде `.\tools\Build-Android.ps1 @params` либо задай перед сборкой переменную окружения `KASSA_YANDEX_CLIENT_ID`.

## Обновления из GitHub

«Касса» получает стабильные обновления из репозитория `MrBogomoll/Kassa`. Адрес в формате `owner/repo` хранится в [updates/repository.txt](updates/repository.txt) и включается в обе сборки. Если собираешь свой вариант приложения, укажи в этом файле свой репозиторий до сборки. Пустой файл оставляет проверку обновлений из GitHub отключённой.

Для стабильного выпуска используй тег вида `v0.1.0`. Прикрепи к выпуску файлы `Kassa-<версия>-Windows-x64-Setup.exe` и `Kassa-<версия>-Android.apk` с той же версией. Приложение ищет готовые файлы по этим именам в последнем стабильном выпуске.
