package com.mrbogomoll.kassaledger;

import org.json.JSONArray;
import org.json.JSONObject;
import java.io.IOException;

public final class StableReleaseVersionTest {
    private interface Checked { void run() throws Exception; }

    private static void rejected(Checked action) throws Exception {
        try { action.run(); } catch (IOException expected) { return; }
        throw new AssertionError("Expected the release to be rejected");
    }

    private static JSONObject release(String repo, String tag, String version) throws Exception {
        String file = "Kassa-" + version + "-Android.apk";
        JSONObject asset = new JSONObject().put("name", file).put("size", 8).put("state", "uploaded")
                .put("digest", "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
                .put("browser_download_url", "https://github.com/" + repo + "/releases/download/" + tag + "/" + file);
        return new JSONObject().put("tag_name", tag).put("draft", false).put("prerelease", false)
                .put("assets", new JSONArray().put(asset));
    }

    public static void main(String[] args) throws Exception {
        String repo = "Example/Kassa";
        for (String installed : new String[]{"0.1.0", "0.1.0_b.1", "0.1.0_b.2", "0.1.0_b.20", "0.2.0_b.1"}) {
            rejected(() -> StableRelease.requireNewer("0.1.0", installed));
            rejected(() -> StableRelease.parse(repo, "v0.1.0", installed, release(repo, "v0.1.0", "0.1.0")));
        }
        for (String next : new String[]{"0.1.1", "0.2.0", "1.0.0"}) {
            String tag = "v" + next;
            if (!next.equals(StableRelease.requireNewer(tag, "0.1.0_b.50"))
                    || !next.equals(StableRelease.parse(repo, tag, "0.1.0_b.50", release(repo, tag, next)).version))
                throw new AssertionError("A newer stable version was not accepted");
        }
        rejected(() -> StableRelease.requireNewer("0.1.0_b.3", "0.1.0_b.2"));
        rejected(() -> StableRelease.requireNewer("0.1.1", "0.1.0_b.0"));
        System.out.println("Stable update ordering passed for post-release betas and published metadata");
    }
}
