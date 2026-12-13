package com.notesync.mobile;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

@CapacitorPlugin(name = "VideoResolver")
public class VideoResolverPlugin extends Plugin {

    private static final String USER_AGENT =
        "Mozilla/5.0 (Linux; Android 15; SM-S948B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
    private static final String CRAWLER_USER_AGENT =
        "Mozilla/5.0 (compatible; WhatsApp/2.0)";
    private final ExecutorService executor = Executors.newCachedThreadPool();

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
    }

    @PluginMethod
    public void resolve(PluginCall call) {
        String rawUrl = call.getString("url", "");
        if (rawUrl == null || (!rawUrl.startsWith("https://") && !rawUrl.startsWith("http://"))) {
            call.reject("Invalid video URL");
            return;
        }
        final String targetUrl = rawUrl.trim();
        executor.execute(() -> {
            try {
                JSObject result = resolveInternal(targetUrl);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Failed to resolve video link: " + e.getMessage(), e);
            }
        });
    }

    private JSObject resolveInternal(String rawUrl) throws Exception {
        String lower = rawUrl.toLowerCase(Locale.US);
        if (lower.startsWith("https://lh3.googleusercontent.com/")) {
            String base = rawUrl.split("=")[0];
            JSArray streams = new JSArray();
            streams.put(base + "=m37");
            streams.put(base + "=m22");
            streams.put(base + "=m18");
            streams.put(base + "=dv");

            JSObject out = new JSObject();
            out.put("kind", "google_photos");
            out.put("finalUrl", rawUrl);
            out.put("title", "Google Photos Video");
            out.put("thumbnailUrl", base + "=w960-h540");
            out.put("streamUrls", streams);
            return out;
        }

        String currentUrl = rawUrl;
        HttpURLConnection conn = null;
        for (int hop = 0; hop < 6; hop++) {
            URL u = new URL(currentUrl);
            conn = (HttpURLConnection) u.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(12000);
            conn.setReadTimeout(12000);
            String curLower = currentUrl.toLowerCase(Locale.US);
            boolean useCrawlerUa = curLower.contains("photos.app.goo.gl") || curLower.contains("photos.google.com");
            conn.setRequestProperty("User-Agent", useCrawlerUa ? CRAWLER_USER_AGENT : USER_AGENT);
            conn.setRequestProperty("Accept-Language", "en-US,en;q=0.9,vi;q=0.8");
            int code = conn.getResponseCode();
            if (code >= 300 && code < 400) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc == null || loc.isEmpty()) break;
                URL nextUrl = new URL(u, loc);
                currentUrl = nextUrl.toString();
                continue;
            }
            break;
        }

        String html = "";
        if (conn != null) {
            try (InputStream is = conn.getResponseCode() < 400 ? conn.getInputStream() : conn.getErrorStream()) {
                if (is != null) {
                    ByteArrayOutputStream bos = new ByteArrayOutputStream();
                    byte[] buf = new byte[8192];
                    int total = 0;
                    int read;
                    while (total < 1_500_000 && (read = is.read(buf)) != -1) {
                        bos.write(buf, 0, read);
                        total += read;
                    }
                    html = bos.toString(StandardCharsets.UTF_8.name());
                }
            } finally {
                conn.disconnect();
            }
        }

        String title = extractMetaContent(html, "og:title");
        String ogImage = extractMetaContent(html, "og:image");
        String ogVideo = extractMetaContent(html, "og:video");
        if (ogVideo == null) {
            ogVideo = extractMetaContent(html, "og:video:secure_url");
        }

        Set<String> streamSet = new LinkedHashSet<>();
        collectMatchingUrls(html, "https://video-downloads.googleusercontent.com/", streamSet);

        String thumbnailUrl = ogImage;
        String mediaBaseUrl = null;
        if (ogImage != null && ogImage.contains("googleusercontent.com/")) {
            mediaBaseUrl = ogImage;
        } else {
            Set<String> lh3 = new LinkedHashSet<>();
            collectMatchingUrls(html, "https://lh3.googleusercontent.com/", lh3);
            for (String cand : lh3) {
                if (cand.contains("/pw/")) {
                    mediaBaseUrl = cand;
                    break;
                }
            }
            if (thumbnailUrl == null && mediaBaseUrl != null) {
                thumbnailUrl = mediaBaseUrl;
            }
        }

        if (mediaBaseUrl != null) {
            String base = mediaBaseUrl.split("=")[0];
            streamSet.add(base + "=m22");
            streamSet.add(base + "=m37");
            streamSet.add(base + "=m18");
            streamSet.add(base + "=dv");
        }
        if (ogVideo != null && !ogVideo.isEmpty()) {
            streamSet.add(ogVideo);
        }

        String finalLower = currentUrl.toLowerCase(Locale.US);
        String kind = (lower.contains("photos.app.goo.gl")
            || lower.contains("photos.google.com")
            || finalLower.contains("photos.google.com"))
            ? "google_photos"
            : "generic";

        JSArray streams = new JSArray();
        for (String s : streamSet) {
            streams.put(s);
        }

        JSObject out = new JSObject();
        out.put("kind", kind);
        out.put("finalUrl", currentUrl);
        if (title != null) out.put("title", title);
        if (thumbnailUrl != null) out.put("thumbnailUrl", thumbnailUrl);
        out.put("streamUrls", streams);
        return out;
    }

    private static String unescapeUrl(String raw) {
        return raw
            .replace("\\u003d", "=")
            .replace("\\u0026", "&")
            .replace("\\u002F", "/")
            .replace("\\u002f", "/")
            .replace("\\/", "/")
            .replace("&amp;", "&")
            .replace("&quot;", "\"")
            .replace("&#39;", "'");
    }

    private static String extractMetaContent(String html, String prop) {
        if (html == null || html.isEmpty()) return null;
        Pattern p = Pattern.compile(
            "<meta[^>]+(?:property|name)=[\"']" + Pattern.quote(prop) + "[\"'][^>]*content=[\"']([^\"']+)[\"']",
            Pattern.CASE_INSENSITIVE
        );
        Matcher m = p.matcher(html);
        if (m.find()) {
            return unescapeUrl(m.group(1).trim());
        }
        Pattern pRev = Pattern.compile(
            "<meta[^>]+content=[\"']([^\"']+)[\"'][^>]*(?:property|name)=[\"']" + Pattern.quote(prop) + "[\"']",
            Pattern.CASE_INSENSITIVE
        );
        Matcher mRev = pRev.matcher(html);
        if (mRev.find()) {
            return unescapeUrl(mRev.group(1).trim());
        }
        return null;
    }

    private static void collectMatchingUrls(String html, String prefix, Set<String> out) {
        if (html == null || html.isEmpty()) return;
        int idx = 0;
        List<String> found = new ArrayList<>();
        while ((idx = html.indexOf(prefix, idx)) != -1) {
            int end = idx + prefix.length();
            int max = Math.min(html.length(), idx + 600);
            while (end < max) {
                char c = html.charAt(end);
                if (c == '"' || c == '\'' || c == '<' || c == '>' || c == ')' || Character.isWhitespace(c)) {
                    break;
                }
                end++;
            }
            String candidate = unescapeUrl(html.substring(idx, end)).replaceAll("\\\\+$", "");
            if (candidate.length() > prefix.length()) {
                found.add(candidate);
            }
            idx += prefix.length();
        }
        out.addAll(found);
    }
}
