package com.mrbogomoll.kassaledger;

import java.util.Collections;
import java.util.Map;

public final class YandexDiskRequestsTest {
    private static void check(boolean expected, String address, String method, boolean withAuth) {
        Map<String, String> headers = withAuth ? Collections.singletonMap("aUtHoRiZaTiOn", "test") : Collections.emptyMap();
        if (expected != YandexDiskRequests.allows(address, method, headers)) throw new AssertionError(method + " " + address);
    }

    public static void main(String[] args) {
        String api = "https://cloud-api.yandex.net/v1/disk/resources";
        check(true, api + "?path=app%3A%2F", "GET", true);
        check(true, api, "DELETE", true);
        check(true, api + "/download", "OPTIONS", false);
        check(false, api + "/publish", "PUT", true);
        check(true, "https://downloader.disk.yandex.ru/disk/ticket", "GET", true);
        check(true, "https://uploader17v.dst.yandex.net/upload-target/ticket", "PUT", false);
        check(false, "https://uploader17v.dst.yandex.net/upload-target/ticket", "PUT", true);
        check(true, "https://s54vla.storage.yandex.net/transfer", "GET", false);
        check(false, "https://s54vla.storage.yandex.net/transfer", "GET", true);
        check(false, "http://downloader.disk.yandex.ru/disk/ticket", "GET", true);
        check(false, "https://downloader.disk.yandex.ru:444/disk/ticket", "GET", true);
        check(false, "https://cloud-api.yandex.net@example.org/v1/disk/resources", "GET", true);
        check(false, "https://downloader.disk.yandex.ru.example.org/disk/ticket", "GET", true);
        System.out.println("Yandex Disk resource and transfer URL checks passed");
    }
}
