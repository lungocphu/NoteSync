package com.notesync.mobile;

import android.util.Base64;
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

    @PluginMethod
    public void fetchImage(PluginCall call) {
        String rawUrl = call.getString("url", "");
        String bearerToken = call.getString("bearerToken", null);
        if (rawUrl == null || (!rawUrl.startsWith("https://") && !rawUrl.startsWith("http://"))) {
            call.reject("Đường dẫn ảnh phải bắt đầu bằng https:// hoặc http://");
            return;
        }
        final String targetUrl = rawUrl.trim();
        executor.execute(() -> {
            try {
                String dataUrl = fetchImageInternal(targetUrl, bearerToken);
                JSObject out = new JSObject();
                out.put("dataUrl", dataUrl);
                call.resolve(out);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "Không tải được ảnh.", e);
            }
        });
    }

    private static final class FetchedResponse {
        final int statusCode;
        final String contentType;
        final String finalUrl;
        final byte[] body;

        FetchedResponse(int statusCode, String contentType, String finalUrl, byte[] body) {
            this.statusCode = statusCode;
            this.contentType = contentType;
            this.finalUrl = finalUrl;
            this.body = body;
        }
    }

    private FetchedResponse fetchBytesWithRedirects(
        String rawUrl,
        String userAgent,
        String bearerToken,
        int maxBytes
    ) throws Exception {
        String currentUrl = rawUrl;
        HttpURLConnection conn = null;
        for (int hop = 0; hop < 6; hop++) {
            URL u = new URL(currentUrl);
            conn = (HttpURLConnection) u.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(20000);
            if (userAgent != null && !userAgent.isEmpty()) {
                conn.setRequestProperty("User-Agent", userAgent);
            }
            conn.setRequestProperty("Accept-Language", "en-US,en;q=0.9,vi;q=0.8");
            if (bearerToken != null && !bearerToken.trim().isEmpty()) {
                conn.setRequestProperty("Authorization", "Bearer " + bearerToken.trim());
            }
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

        if (conn == null) {
            throw new Exception("Không kết nối được tới đường dẫn ảnh.");
        }

        int code = conn.getResponseCode();
        String ctype = conn.getContentType();
        if (ctype == null) ctype = "";
        byte[] body = new byte[0];
        try (InputStream is = code < 400 ? conn.getInputStream() : conn.getErrorStream()) {
            if (is != null) {
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int total = 0;
                int read;
                while ((read = is.read(buf)) != -1) {
                    total += read;
                    if (total > maxBytes) {
                        throw new Exception("Ảnh quá lớn (> 25 MB).");
                    }
                    bos.write(buf, 0, read);
                }
                body = bos.toByteArray();
            }
        } finally {
            conn.disconnect();
        }
        return new FetchedResponse(code, ctype, currentUrl, body);
    }

    private static String detectImageMime(byte[] bytes) {
        if (bytes == null || bytes.length < 4) return null;
        if ((bytes[0] & 0xFF) == 0xFF && (bytes[1] & 0xFF) == 0xD8 && (bytes[2] & 0xFF) == 0xFF) {
            return "image/jpeg";
        }
        if ((bytes[0] & 0xFF) == 0x89 && bytes[1] == 'P' && bytes[2] == 'N' && bytes[3] == 'G') {
            return "image/png";
        }
        if (
            bytes.length >= 12
                && bytes[0] == 'R'
                && bytes[1] == 'I'
                && bytes[2] == 'F'
                && bytes[3] == 'F'
                && bytes[8] == 'W'
                && bytes[9] == 'E'
                && bytes[10] == 'B'
                && bytes[11] == 'P'
        ) {
            return "image/webp";
        }
        if (bytes.length >= 6 && bytes[0] == 'G' && bytes[1] == 'I' && bytes[2] == 'F') {
            return "image/gif";
        }
        return null;
    }

    private static String bytesToDataUrlIfImage(byte[] bytes) {
        String mime = detectImageMime(bytes);
        if (mime == null) return null;
        String b64 = Base64.encodeToString(bytes, Base64.NO_WRAP);
        return "data:" + mime + ";base64," + b64;
    }

    private static String stripLh3SizeSuffix(String url) {
        String noQuery = url.split("\\?")[0];
        int lastSlash = noQuery.lastIndexOf('/');
        if (lastSlash >= 0) {
            int eqIdx = noQuery.indexOf('=', lastSlash);
            if (eqIdx >= 0) {
                return noQuery.substring(0, eqIdx);
            }
        }
        return noQuery;
    }

    private static String extractDriveFileId(String rawUrl) {
        String[] patterns = new String[] {
            "/file/d/([a-zA-Z0-9_-]{12,})",
            "/d/([a-zA-Z0-9_-]{12,})",
            "[?&]id=([a-zA-Z0-9_-]{12,})"
        };
        for (String pat : patterns) {
            Matcher m = Pattern.compile(pat).matcher(rawUrl);
            if (m.find()) {
                return m.group(1);
            }
        }
        return null;
    }

    private String fetchImageInternal(String rawUrl, String bearerToken) throws Exception {
        final int maxImageBytes = 25 * 1024 * 1024;
        final int maxHtmlBytes = 1_500_000;
        String lower = rawUrl.toLowerCase(Locale.US);

        // 1. Google Drive
        if (lower.contains("drive.google.com") || lower.contains("docs.google.com")) {
            String fileId = extractDriveFileId(rawUrl);
            if (fileId != null) {
                if (bearerToken != null && !bearerToken.trim().isEmpty()) {
                    try {
                        FetchedResponse res = fetchBytesWithRedirects(
                            "https://www.googleapis.com/drive/v3/files/" + fileId + "?alt=media&supportsAllDrives=true",
                            USER_AGENT,
                            bearerToken,
                            maxImageBytes
                        );
                        if (res.statusCode >= 200 && res.statusCode < 300) {
                            String dataUrl = bytesToDataUrlIfImage(res.body);
                            if (dataUrl != null) return dataUrl;
                        }
                    } catch (Exception ignored) {}
                }
                String[] cands = new String[] {
                    "https://drive.google.com/uc?export=download&id=" + fileId,
                    "https://drive.google.com/thumbnail?id=" + fileId + "&sz=w2048"
                };
                for (String cand : cands) {
                    try {
                        FetchedResponse res = fetchBytesWithRedirects(cand, USER_AGENT, null, maxImageBytes);
                        if (res.statusCode >= 200 && res.statusCode < 300) {
                            String dataUrl = bytesToDataUrlIfImage(res.body);
                            if (dataUrl != null) return dataUrl;
                        }
                    } catch (Exception ignored) {}
                }
                throw new Exception("Không tải được ảnh từ link Google Drive này.");
            }
        }

        // 2. Direct lh3.googleusercontent.com
        if (lower.startsWith("https://lh3.googleusercontent.com/")
            || lower.startsWith("http://lh3.googleusercontent.com/")) {
            String base = stripLh3SizeSuffix(rawUrl);
            for (String cand : new String[] { base + "=w2048", rawUrl }) {
                try {
                    FetchedResponse res = fetchBytesWithRedirects(cand, USER_AGENT, null, maxImageBytes);
                    if (res.statusCode >= 200 && res.statusCode < 300) {
                        String dataUrl = bytesToDataUrlIfImage(res.body);
                        if (dataUrl != null) return dataUrl;
                    }
                } catch (Exception ignored) {}
            }
            throw new Exception("Không tải được ảnh từ Google Photos CDN.");
        }

        // 3. Google Photos share links
        if (lower.contains("photos.app.goo.gl") || lower.contains("photos.google.com")) {
            FetchedResponse pageRes = fetchBytesWithRedirects(rawUrl, CRAWLER_USER_AGENT, null, maxHtmlBytes);
            String html = new String(pageRes.body, StandardCharsets.UTF_8);
            String photoUrl = findBestGooglePhotosImage(html);
            if (photoUrl == null) {
                FetchedResponse retryRes = fetchBytesWithRedirects(rawUrl, USER_AGENT, null, maxHtmlBytes);
                html = new String(retryRes.body, StandardCharsets.UTF_8);
                photoUrl = findBestGooglePhotosImage(html);
            }
            if (photoUrl == null) {
                throw new Exception(
                    "Ảnh Google Photos này đang ở chế độ riêng tư hoặc không đọc được trực tiếp. Hãy chọn Share → Create link hoặc Copy Image rồi dán."
                );
            }
            String base = stripLh3SizeSuffix(photoUrl);
            for (String cand : new String[] { base + "=w2048", base + "=s0", photoUrl }) {
                try {
                    FetchedResponse imgRes = fetchBytesWithRedirects(cand, USER_AGENT, null, maxImageBytes);
                    if (imgRes.statusCode >= 200 && imgRes.statusCode < 300) {
                        String dataUrl = bytesToDataUrlIfImage(imgRes.body);
                        if (dataUrl != null) return dataUrl;
                    }
                } catch (Exception ignored) {}
            }
            throw new Exception("Không tải được ảnh từ link Google Photos này.");
        }

        // 4. Generic image or webpage with og:image
        FetchedResponse res = fetchBytesWithRedirects(rawUrl, USER_AGENT, null, maxImageBytes);
        if (res.statusCode >= 200 && res.statusCode < 300) {
            String direct = bytesToDataUrlIfImage(res.body);
            if (direct != null) return direct;

            String html = new String(res.body, StandardCharsets.UTF_8);
            String ogImg = extractMetaContent(html, "og:image");
            if (ogImg == null) ogImg = extractMetaContent(html, "twitter:image");
            if (ogImg != null && !ogImg.isEmpty()) {
                String resolved = new URL(new URL(res.finalUrl), ogImg).toString();
                FetchedResponse imgRes = fetchBytesWithRedirects(resolved, USER_AGENT, null, maxImageBytes);
                if (imgRes.statusCode >= 200 && imgRes.statusCode < 300) {
                    String dataUrl = bytesToDataUrlIfImage(imgRes.body);
                    if (dataUrl != null) return dataUrl;
                }
            }
        }

        throw new Exception("Không tải được ảnh từ đường dẫn này.");
    }

    private static String findBestGooglePhotosImage(String html) {
        if (html == null || html.isEmpty()) return null;
        String ogImage = extractMetaContent(html, "og:image");
        if (ogImage != null && !ogImage.contains("/ogw/") && !ogImage.contains("/a/") && ogImage.contains("googleusercontent.com/")) {
            return ogImage;
        }
        Set<String> lh3 = new LinkedHashSet<>();
        collectMatchingUrls(html, "https://lh3.googleusercontent.com/", lh3);
        for (String cand : lh3) {
            if (cand.contains("/pw/") && !cand.contains("/ogw/") && !cand.contains("/a/")) {
                return cand;
            }
        }
        if (ogImage != null && !ogImage.contains("/ogw/") && !ogImage.contains("/a/")) {
            return ogImage;
        }
        return null;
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
