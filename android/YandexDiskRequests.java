package com.mrbogomoll.kassaledger;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Map;
import java.util.regex.Pattern;

final class YandexDiskRequests {
    private static final Pattern DOWNLOAD = Pattern.compile("downloader[a-z0-9-]*\\.(dst|disk)\\.yandex\\.(ru|net|com)");
    private static final Pattern UPLOAD = Pattern.compile("uploader[a-z0-9-]*\\.(dst|disk)\\.yandex\\.net");

    static boolean allows(String address, String method, Map<String, String> headers) {
        URI uri;
        try { uri = new URI(address); }
        catch (URISyntaxException error) { return false; }
        if (!"https".equals(uri.getScheme()) || uri.getRawUserInfo() != null || (uri.getPort() != -1 && uri.getPort() != 443)) return false;
        String host = uri.getHost(), path = uri.getRawPath();
        if (host == null || path == null) return false;
        boolean read = "GET".equals(method) || "OPTIONS".equals(method);
        if ("cloud-api.yandex.net".equals(host)) {
            if ("/v1/disk/resources".equals(path)) return read || "DELETE".equals(method);
            return read && ("/v1/disk/resources/upload".equals(path) || "/v1/disk/resources/download".equals(path));
        }
        if (DOWNLOAD.matcher(host).matches() && path.startsWith("/disk/")) return read;
        // Storage redirects and upload tickets carry their own authorization.
        for (String header : headers.keySet()) if ("Authorization".equalsIgnoreCase(header)) return false;
        if (UPLOAD.matcher(host).matches() && path.startsWith("/upload-target/"))
            return "PUT".equals(method) || "OPTIONS".equals(method);
        return read && host.endsWith(".storage.yandex.net");
    }
}
