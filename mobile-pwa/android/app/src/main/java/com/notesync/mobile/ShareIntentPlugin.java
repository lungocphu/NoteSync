package com.notesync.mobile;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.OpenableColumns;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

@CapacitorPlugin(name = "ShareIntent")
public class ShareIntentPlugin extends Plugin {

    private static final String GOOGLE_PHOTOS_PACKAGE = "com.google.android.apps.photos";
    private static final String GOOGLE_PHOTOS_WEB_URL = "https://photos.google.com";
    private static final long MAX_SHARED_VIDEO_BYTES = 500L * 1024L * 1024L;
    private static final Pattern URL_PATTERN = Pattern.compile("https?://[^\\s\"'<>]+", Pattern.CASE_INSENSITIVE);

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Object lock = new Object();
    private JSObject pendingShare = null;

    @Override
    public void load() {
        super.load();
        if (getActivity() != null && getActivity().getIntent() != null) {
            processIncomingIntent(getActivity().getIntent());
        }
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (intent != null) {
            processIncomingIntent(intent);
        }
    }

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
    }

    private void processIncomingIntent(Intent intent) {
        if (intent == null) return;
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) {
            return;
        }
        String action = intent.getAction();
        if (!Intent.ACTION_SEND.equals(action)) {
            return;
        }

        final String mimeType = intent.getType() != null ? intent.getType() : "";
        String rawExtraText = intent.getStringExtra(Intent.EXTRA_TEXT);
        if ((rawExtraText == null || rawExtraText.trim().isEmpty())
            && intent.getClipData() != null
            && intent.getClipData().getItemCount() > 0) {
            CharSequence clipText = intent.getClipData().getItemAt(0).getText();
            if (clipText != null && clipText.length() > 0) {
                rawExtraText = clipText.toString();
            }
        }
        final String extraText = rawExtraText;
        final String extraSubject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        final Uri streamUri = extractStreamUri(intent);

        // Clear action so configuration changes / re-checks don't reprocess the same share
        intent.setAction(Intent.ACTION_MAIN);

        if (mimeType.startsWith("video/") && streamUri != null) {
            final Context appCtx = getContext().getApplicationContext();
            executor.execute(() -> {
                try {
                    JSObject payload = copySharedVideoToCache(appCtx, streamUri, mimeType, extraSubject, extraText);
                    deliverSharePayload(payload);
                } catch (Exception e) {
                    JSObject errPayload = new JSObject();
                    errPayload.put("kind", "error");
                    errPayload.put("error", e.getMessage() != null ? e.getMessage() : "Không đọc được video được chia sẻ.");
                    if (extraText != null) errPayload.put("text", extraText);
                    deliverSharePayload(errPayload);
                }
            });
            return;
        }

        if (extraText != null && !extraText.trim().isEmpty()) {
            JSObject payload = new JSObject();
            String url = extractFirstUrl(extraText);
            payload.put("kind", url != null ? "link" : "text");
            payload.put("text", extraText.trim());
            if (url != null) payload.put("url", url);
            if (extraSubject != null && !extraSubject.trim().isEmpty()) {
                payload.put("subject", extraSubject.trim());
            }
            payload.put("mimeType", mimeType);
            payload.put("receivedAt", System.currentTimeMillis());
            deliverSharePayload(payload);
        }
    }

    private void deliverSharePayload(JSObject payload) {
        synchronized (lock) {
            pendingShare = payload;
        }
        // Only notify active listeners (no retain); cold-start shares are consumed via consumePendingShare()
        notifyListeners("shareReceived", payload, false);
    }

    @SuppressWarnings("deprecation")
    private static Uri extractStreamUri(Intent intent) {
        Uri uri;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            uri = intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
        } else {
            uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
        }
        if (uri == null && intent.getClipData() != null && intent.getClipData().getItemCount() > 0) {
            uri = intent.getClipData().getItemAt(0).getUri();
        }
        return uri;
    }

    private static String extractFirstUrl(String text) {
        if (text == null) return null;
        Matcher m = URL_PATTERN.matcher(text);
        if (m.find()) {
            return m.group().replaceAll("[),.;!?'\"<>\\]}]+$", "");
        }
        return null;
    }

    private static JSObject copySharedVideoToCache(
        Context ctx,
        Uri uri,
        String fallbackMime,
        String subject,
        String extraText
    ) throws Exception {
        ContentResolver resolver = ctx.getContentResolver();
        String detectedMime = resolver.getType(uri);
        if (detectedMime == null || detectedMime.isEmpty()) {
            detectedMime = fallbackMime != null && !fallbackMime.isEmpty() ? fallbackMime : "video/mp4";
        }

        String fileName = "shared_video.mp4";
        long reportedSize = -1L;
        try (Cursor cursor = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (nameIdx >= 0) {
                    String n = cursor.getString(nameIdx);
                    if (n != null && !n.trim().isEmpty()) {
                        fileName = n.trim();
                    }
                }
                int sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                    reportedSize = cursor.getLong(sizeIdx);
                }
            }
        } catch (Exception ignored) {}

        if (reportedSize > MAX_SHARED_VIDEO_BYTES) {
            throw new Exception("Video quá lớn (> 500 MB). Trong Google Photos hãy chọn Chia sẻ → Tạo đường liên kết để chèn link tức thì.");
        }

        File cacheDir = new File(ctx.getCacheDir(), "shared_videos");
        if (!cacheDir.exists()) {
            cacheDir.mkdirs();
        }
        cleanupOldCacheFiles(cacheDir);

        String safeName = fileName.replaceAll("[^a-zA-Z0-9._-]", "_");
        if (!safeName.contains(".")) {
            safeName = safeName + ".mp4";
        }
        File outFile = new File(cacheDir, System.currentTimeMillis() + "_" + safeName);

        long copiedBytes = 0L;
        try (InputStream is = resolver.openInputStream(uri);
             FileOutputStream fos = new FileOutputStream(outFile)) {
            if (is == null) {
                throw new Exception("Không mở được dữ liệu video từ ứng dụng chia sẻ.");
            }
            byte[] buf = new byte[64 * 1024];
            int read;
            while ((read = is.read(buf)) != -1) {
                copiedBytes += read;
                if (copiedBytes > MAX_SHARED_VIDEO_BYTES) {
                    outFile.delete();
                    throw new Exception("Video quá lớn (> 500 MB). Trong Google Photos hãy chọn Chia sẻ → Tạo đường liên kết để chèn link tức thì.");
                }
                fos.write(buf, 0, read);
            }
            fos.flush();
        }

        JSObject out = new JSObject();
        out.put("kind", "video");
        out.put("filePath", outFile.getAbsolutePath());
        out.put("fileName", fileName);
        out.put("mimeType", detectedMime);
        out.put("sizeBytes", copiedBytes);
        String authority = uri.getAuthority();
        if (authority != null && authority.contains("photos")) {
            out.put("sourceApp", "Google Photos");
        }
        if (subject != null && !subject.trim().isEmpty()) {
            out.put("subject", subject.trim());
        }
        if (extraText != null && !extraText.trim().isEmpty()) {
            out.put("text", extraText.trim());
            String url = extractFirstUrl(extraText);
            if (url != null) out.put("url", url);
        }
        out.put("receivedAt", System.currentTimeMillis());
        return out;
    }

    private static void cleanupOldCacheFiles(File dir) {
        File[] files = dir.listFiles();
        if (files == null) return;
        long cutoff = System.currentTimeMillis() - (60L * 60L * 1000L);
        for (File f : files) {
            if (f.lastModified() < cutoff) {
                f.delete();
            }
        }
    }

    @PluginMethod
    public void consumePendingShare(PluginCall call) {
        JSObject payload;
        synchronized (lock) {
            payload = pendingShare;
            pendingShare = null;
        }
        JSObject out = new JSObject();
        if (payload != null) {
            out.put("payload", payload);
        } else {
            out.put("payload", JSObject.NULL);
        }
        call.resolve(out);
    }

    @PluginMethod
    public void openGooglePhotos(PluginCall call) {
        try {
            Context ctx = getContext();
            PackageManager pm = ctx.getPackageManager();
            Intent launchIntent = pm.getLaunchIntentForPackage(GOOGLE_PHOTOS_PACKAGE);
            if (launchIntent != null) {
                launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(launchIntent);
                JSObject out = new JSObject();
                out.put("launchedApp", true);
                call.resolve(out);
                return;
            }
            Intent webIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(GOOGLE_PHOTOS_WEB_URL));
            webIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(webIntent);
            JSObject out = new JSObject();
            out.put("launchedApp", false);
            call.resolve(out);
        } catch (Exception e) {
            call.reject("Không mở được Google Photos: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void readClipboardText(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            try {
                ClipboardManager cm = (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
                String resultText = "";
                if (cm != null && cm.hasPrimaryClip()) {
                    ClipData clip = cm.getPrimaryClip();
                    if (clip != null && clip.getItemCount() > 0) {
                        CharSequence cs = clip.getItemAt(0).coerceToText(getContext());
                        if (cs != null) {
                            resultText = cs.toString();
                        }
                    }
                }
                JSObject out = new JSObject();
                out.put("text", resultText);
                call.resolve(out);
            } catch (Exception e) {
                JSObject out = new JSObject();
                out.put("text", "");
                call.resolve(out);
            }
        });
    }

    @PluginMethod
    public void cleanupSharedCache(PluginCall call) {
        final String specificPath = call.getString("filePath", null);
        executor.execute(() -> {
            try {
                if (specificPath != null && !specificPath.isEmpty()) {
                    File f = new File(specificPath);
                    File cacheDir = new File(getContext().getCacheDir(), "shared_videos");
                    if (f.getCanonicalPath().startsWith(cacheDir.getCanonicalPath())) {
                        f.delete();
                    }
                } else {
                    File cacheDir = new File(getContext().getCacheDir(), "shared_videos");
                    File[] files = cacheDir.listFiles();
                    if (files != null) {
                        for (File f : files) f.delete();
                    }
                }
            } catch (Exception ignored) {}
            call.resolve();
        });
    }
}
