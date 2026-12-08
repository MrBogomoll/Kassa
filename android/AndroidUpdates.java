package com.mrbogomoll.kassaledger;

import android.content.ComponentName;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

final class AndroidUpdates {
    private static final int SETTINGS_SCREEN = 40, INSTALL_SCREEN = 41;
    private static final String SIGNER = "0609bc9c8c6c353fbe17815ba1d320c5f82e195e2f8b461a3095c91dcb38ec00";
    private final KassaActivity activity;
    private final SharedPreferences pending;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final String repo;
    private boolean downloading, installerVisible;
    private int downloadPercent = -1;
    private String permissionRequestId;

    AndroidUpdates(KassaActivity activity) {
        this.activity = activity;
        this.pending = activity.getSharedPreferences("stable-update", 0);
        String source = "";
        try (InputStream config = activity.getAssets().open("release-repository.txt")) {
            source = StableRelease.repository(config);
        } catch (IOException ignored) { /* A missing or invalid build configuration disables the feed. */ }
        repo = source;
    }

    boolean allowsCheck(String url) { return !repo.isEmpty() && StableRelease.metadataUrl(repo).equals(url); }

    void start(String id, String tag) throws Exception {
        if (repo.isEmpty()) throw new IOException("Репозиторий стабильных версий ещё не настроен.");
        if (downloading || installerVisible || pending.contains("tag")) throw new IOException("Установка обновления уже открыта.");
        StableRelease.requireNewer(tag, installed().versionName);
        if (!canInstall()) {
            if (!pending.edit().putString("tag", tag).putLong("time", System.currentTimeMillis()).commit())
                throw new IOException("Не удалось сохранить выбор обновления.");
            try {
                Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + activity.getPackageName()));
                activity.startActivityForResult(settings, SETTINGS_SCREEN);
                permissionRequestId = id;
            } catch (RuntimeException error) {
                pending.edit().clear().commit();
                throw new IOException("Открой настройки Android и разреши установку приложений из этого источника.");
            }
        } else {
            download(id, tag);
        }
    }

    private boolean canInstall() {
        return Build.VERSION.SDK_INT < 26 || activity.getPackageManager().canRequestPackageInstalls();
    }

    // Some devices recreate the Activity while the per-source permission screen is open.
    void resumePermission() {
        String tag = pending.getString("tag", null);
        if (tag == null) return;
        long age = System.currentTimeMillis() - pending.getLong("time", 0L);
        pending.edit().clear().commit();
        String id = permissionRequestId;
        permissionRequestId = null;
        if (repo.isEmpty() || age < 0 || age > 60L * 60L * 1000L) {
            respond(id, "cancelled", null);
            return;
        }
        if (canInstall()) download(id, tag);
        else respond(id, null, "Установка обновления отменена. Её можно повторить в приложении.");
    }

    void activityResult(int code) {
        if (code == SETTINGS_SCREEN) resumePermission();
        if (code == INSTALL_SCREEN) installerVisible = false;
    }

    private void download(String id, String tag) {
        downloading = true;
        setProgress(0);
        worker.execute(() -> {
            File temp = null;
            try {
                StableRelease release = StableRelease.latest(repo, tag, installed().versionName);
                File dir = UpdateFileProvider.directory(activity);
                if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("Не удалось открыть хранилище обновлений.");
                temp = File.createTempFile("update-", ".apk", dir);
                release.download(temp, percent -> activity.runOnUiThread(() -> setProgress(percent)));
                verifyPackage(temp, release.version);
                File apk = new File(dir, release.sha256 + ".apk");
                if (!temp.renameTo(apk)) throw new IOException("Не удалось подготовить проверенный APK.");
                activity.runOnUiThread(() -> {
                    downloading = false;
                    setProgress(-1);
                    if (activity.isDestroyed() || activity.isFinishing()) return;
                    try {
                        if (!canInstall()) throw new IOException("Android отозвал разрешение на установку.");
                        openInstaller(apk);
                        installerVisible = true;
                        respond(id, "installerOpened", null);
                    } catch (Exception error) { respond(id, null, errorText(error)); }
                });
            } catch (Exception error) {
                activity.runOnUiThread(() -> { downloading = false; setProgress(-1); respond(id, null, errorText(error)); });
            } finally { if (temp != null && temp.isFile()) temp.delete(); }
        });
    }

    private PackageInfo installed() throws PackageManager.NameNotFoundException {
        return activity.getPackageManager().getPackageInfo(activity.getPackageName(), signatureFlags());
    }

    private static int signatureFlags() {
        return Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
    }

    private static String signer(PackageInfo info) throws Exception {
        Signature[] signatures = Build.VERSION.SDK_INT >= 28
                ? (info.signingInfo == null ? null : info.signingInfo.getApkContentsSigners()) : info.signatures;
        if (signatures == null || signatures.length != 1) return "";
        return StableRelease.hex(MessageDigest.getInstance("SHA-256").digest(signatures[0].toByteArray()));
    }

    private static long code(PackageInfo info) { return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode; }

    private void verifyPackage(File apk, String version) throws Exception {
        PackageInfo target = activity.getPackageManager().getPackageArchiveInfo(apk.getAbsolutePath(), signatureFlags());
        PackageInfo current = installed();
        StableRelease.requireNewer(version, current.versionName);
        if (target == null || !activity.getPackageName().equals(target.packageName)
                || !version.equals(target.versionName) || code(target) <= code(current))
            throw new IOException("Имя приложения или версия внутри APK не соответствует обновлению.");
        if (!SIGNER.equals(signer(current)) || !SIGNER.equals(signer(target)))
            throw new IOException("Подпись APK не совпадает с подписью приложения.");
        if (target.applicationInfo == null || target.applicationInfo.minSdkVersion > Build.VERSION.SDK_INT)
            throw new IOException("Обновление требует более новую версию Android.");
    }

    private void openInstaller(File apk) throws IOException {
        Uri uri = UpdateFileProvider.uri(activity, apk);
        for (String action : new String[]{Intent.ACTION_INSTALL_PACKAGE, Intent.ACTION_VIEW}) {
            Intent show = new Intent(action).setDataAndType(uri, UpdateFileProvider.APK_TYPE)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION).putExtra(Intent.EXTRA_RETURN_RESULT, true);
            for (ResolveInfo match : activity.getPackageManager().queryIntentActivities(show,
                    PackageManager.MATCH_DEFAULT_ONLY | PackageManager.MATCH_SYSTEM_ONLY)) {
                if (match.activityInfo == null || !match.activityInfo.exported) continue;
                show.setComponent(new ComponentName(match.activityInfo.packageName, match.activityInfo.name));
                try { activity.startActivityForResult(show, INSTALL_SCREEN); return; }
                catch (SecurityException | android.content.ActivityNotFoundException ignored) { /* Try the next system installer. */ }
            }
        }
        throw new IOException("Системный установщик APK недоступен.");
    }

    void pruneCache() {
        File[] items = UpdateFileProvider.directory(activity).listFiles();
        if (items == null) return;
        long oldest = System.currentTimeMillis() - 24L * 60L * 60L * 1000L;
        for (File file : items) if (file.isFile() && file.lastModified() < oldest) file.delete();
    }

    private static String errorText(Exception error) {
        if (error instanceof java.net.SocketTimeoutException) return "GitHub не ответил вовремя. Повтори попытку.";
        if (error instanceof java.net.UnknownHostException) return "Не удалось подключиться к GitHub. Проверь интернет.";
        return error.getMessage() == null ? "Не удалось установить обновление." : error.getMessage();
    }

    void replayProgress() {
        if (downloading) setProgress(downloadPercent);
    }

    private void setProgress(int percent) {
        downloadPercent = percent;
        try {
            activity.postToWeb(new JSONObject().put("type", "updateProgress").put("percent", percent));
        } catch (org.json.JSONException ignored) { }
    }

    private void respond(String id, String status, String error) {
        if (activity.isDestroyed() || activity.isFinishing()) return;
        if (id == null) {
            if (error != null) Toast.makeText(activity, error, Toast.LENGTH_LONG).show();
        } else {
            JSONObject reply = new JSONObject();
            if (status != null) try { reply.put("status", status); } catch (org.json.JSONException ignored) { }
            activity.send(id, reply, error);
        }
    }

    void close() { worker.shutdownNow(); }
}
