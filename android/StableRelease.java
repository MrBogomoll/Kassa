package com.mrbogomoll.kassaledger;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class StableRelease {
    private static final String PART = "(0|[1-9][0-9]{0,4})";
    private static final Pattern VERSION = Pattern.compile(PART + "\\." + PART + "\\." + PART);
    private static final Pattern INSTALLED = Pattern.compile(VERSION.pattern() + "(?:_b\\.[1-9][0-9]*)?");
    private static final long MAX_APK = 512L * 1024 * 1024;
    final String version, url, sha256;
    final long size;

    private StableRelease(String version, String url, String sha256, long size) {
        this.version = version;
        this.url = url;
        this.sha256 = sha256;
        this.size = size;
    }

    static String repository(InputStream source) throws IOException {
        String slug = text(source, 4096).replaceFirst("^\uFEFF", "").trim();
        if (slug.isEmpty()) return "";
        if (!slug.matches("[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?/[A-Za-z0-9_.-]{1,100}")
                || slug.endsWith("/.") || slug.endsWith("/..")) throw new IOException("Некорректный адрес репозитория обновлений.");
        return slug;
    }

    static String metadataUrl(String slug) { return "https://api.github.com/repos/" + slug + "/releases/latest"; }

    static String requireNewer(String tag, String current) throws IOException {
        String version = tag.startsWith("v") ? tag.substring(1) : tag;
        Matcher next = VERSION.matcher(version);
        Matcher old = INSTALLED.matcher(current == null ? "" : current);
        if (!next.matches() || !old.matches()) throw new IOException("Не удалось определить стабильную версию.");
        int comparison = 0;
        for (int i = 1; i <= 3; i++) {
            int a = Integer.parseInt(next.group(i)), b = Integer.parseInt(old.group(i));
            if (a > 65535 || b > 65535) throw new IOException("Недопустимый номер версии.");
            if (comparison == 0) comparison = Integer.compare(a, b);
        }
        if (comparison <= 0) throw new IOException("Установлена такая же или более новая версия.");
        return version;
    }

    static StableRelease latest(String slug, String tag, String current) throws Exception {
        HttpURLConnection conn = open(new URL(metadataUrl(slug)), "application/vnd.github+json");
        try {
            if (conn.getResponseCode() != 200) throw new IOException("Не удалось получить стабильный релиз GitHub.");
            try (InputStream source = conn.getInputStream()) {
                return parse(slug, tag, current, new JSONObject(text(source, 1024 * 1024)));
            }
        } finally { conn.disconnect(); }
    }

    static StableRelease parse(String slug, String tag, String current, JSONObject release) throws Exception {
        String version = requireNewer(tag, current);
        if (!tag.equals(release.opt("tag_name")) || !Boolean.FALSE.equals(release.opt("draft"))
                || !Boolean.FALSE.equals(release.opt("prerelease"))) throw new IOException("Релиз изменился. Проверь обновления ещё раз.");
        String name = "Kassa-" + version + "-Android.apk";
        String url = "https://github.com/" + slug + "/releases/download/" + tag + "/" + name;
        JSONArray files = release.getJSONArray("assets");
        for (int i = 0; i < files.length(); i++) {
            JSONObject file = files.optJSONObject(i);
            if (file == null || !name.equals(file.opt("name"))) continue;
            Object value = file.opt("size");
            long size = value instanceof Integer || value instanceof Long ? ((Number) value).longValue() : 0;
            String digest = file.optString("digest", "").toLowerCase(Locale.ROOT);
            if (!"uploaded".equals(file.opt("state")) || !url.equals(file.opt("browser_download_url"))
                    || size < 1 || size > MAX_APK || !digest.matches("sha256:[a-f0-9]{64}")) break;
            return new StableRelease(version, url, digest.substring(7), size);
        }
        throw new IOException("В релизе отсутствует проверяемый APK для Android.");
    }

    interface Progress { void report(int percent); }

    void download(File file, Progress progress) throws Exception {
        URL location = new URL(url);
        long started = System.nanoTime();
        for (int hop = 0; hop <= 5; hop++) {
            HttpURLConnection conn = open(location, "application/octet-stream");
            try {
                int status = conn.getResponseCode();
                if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                    String target = conn.getHeaderField("Location");
                    if (target == null) throw new IOException("Неполный ответ сервера загрузки.");
                    location = new URL(location, target);
                    if (!permittedRedirect(location)) throw new IOException("Недопустимое перенаправление при скачивании APK.");
                    continue;
                }
                if (status != 200) throw new IOException("Не удалось скачать APK с GitHub.");
                long length = conn.getContentLengthLong();
                if (length >= 0 && length != size) throw new IOException("Размер APK не совпадает с релизом.");
                try (InputStream in = conn.getInputStream(); OutputStream out = new FileOutputStream(file)) {
                    copyVerified(in, out, started, progress);
                }
                return;
            } finally { conn.disconnect(); }
        }
        throw new IOException("Слишком много перенаправлений при скачивании APK.");
    }

    void copyVerified(InputStream in, OutputStream out, long started, Progress progress) throws Exception {
        MessageDigest hash = MessageDigest.getInstance("SHA-256");
        byte[] buffer = new byte[65536];
        long done = 0;
        int lastPercent = 0;
        int length;
        while ((length = in.read(buffer)) != -1) {
            if (Thread.currentThread().isInterrupted()) throw new IOException("Скачивание APK прервано.");
            done += length;
            if (done > size) throw new IOException("APK превышает размер, указанный в релизе.");
            if (System.nanoTime() - started > 600_000_000_000L) throw new IOException("Истекло время скачивания APK.");
            hash.update(buffer, 0, length);
            out.write(buffer, 0, length);
            int percent = (int) (done * 100 / size);
            if (percent != lastPercent) {
                lastPercent = percent;
                progress.report(percent);
            }
        }
        if (done != size || !sha256.equals(hex(hash.digest()))) throw new IOException("Проверка размера или контрольной суммы APK не прошла.");
    }

    static boolean permittedRedirect(URL location) {
        String host = location.getHost().toLowerCase(Locale.ROOT);
        return "https".equals(location.getProtocol()) && location.getUserInfo() == null && location.getRef() == null
            && (location.getPort() == -1 || location.getPort() == 443)
            && (host.equals("release-assets.githubusercontent.com") || host.equals("objects.githubusercontent.com")
                || host.equals("github-releases.githubusercontent.com"));
    }

    static String hex(byte[] digest) {
        StringBuilder text = new StringBuilder(digest.length * 2);
        for (byte value : digest) text.append(Character.forDigit((value & 255) >>> 4, 16)).append(Character.forDigit(value & 15, 16));
        return text.toString();
    }

    private static HttpURLConnection open(URL url, String accept) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setConnectTimeout(15000);
        conn.setReadTimeout(30000);
        conn.setInstanceFollowRedirects(false);
        conn.setUseCaches(false);
        conn.setRequestProperty("User-Agent", "KassaLedger-Android-Updater");
        conn.setRequestProperty("Accept", accept);
        conn.setRequestProperty("Accept-Encoding", "identity");
        return conn;
    }

    private static String text(InputStream in, int limit) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int length;
        while ((length = in.read(buf)) != -1) {
            if (out.size() + length > limit) throw new IOException("Превышен размер описания обновления.");
            out.write(buf, 0, length);
        }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }
}
