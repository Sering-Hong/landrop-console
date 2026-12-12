package com.seringhong.landrop;

import android.Manifest;
import android.app.Activity;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Matrix;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Environment;
import android.os.Parcelable;
import android.os.PowerManager;
import android.os.ext.SdkExtensions;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Size;
import android.webkit.MimeTypeMap;
import androidx.activity.result.ActivityResult;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * LanDrop 原生能力：
 * - 系统照片选择器 / 文件选择器（返回 content:// URI，不复制文件）
 * - 原生流式上传（直接从 URI 读流，不经过 WebView 内存；附带缩略图；支持取消）
 * - 系统下载管理器保存文件（图片进相册 Pictures/LanDrop，视频进 Movies/LanDrop）
 * - 接收其他应用「分享到 LanDrop」的图片、文件与文字
 * - 根据深色模式调整状态栏 / 导航栏颜色
 */
@CapacitorPlugin(
    name = "LanDrop",
    permissions = { @Permission(alias = "storage", strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE }) }
)
public class LanDropPlugin extends Plugin {

    private static final int THUMB_MAX_EDGE = 480;
    private static final int BUFFER_SIZE = 64 * 1024;

    private final ExecutorService uploadExecutor = Executors.newFixedThreadPool(2);
    private final Map<String, HttpURLConnection> activeUploads = new ConcurrentHashMap<>();
    private final Map<String, Boolean> cancelledUploads = new ConcurrentHashMap<>();
    private final AtomicInteger runningUploads = new AtomicInteger(0);

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;

    private JSObject pendingShare;

    @Override
    public void load() {
        Activity activity = getActivity();
        if (activity != null) {
            handleShareIntent(activity.getIntent());
        }
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        handleShareIntent(intent);
    }

    @Override
    protected void handleOnDestroy() {
        for (HttpURLConnection conn : activeUploads.values()) {
            try {
                conn.disconnect();
            } catch (Exception ignored) {}
        }
        uploadExecutor.shutdownNow();
        releaseLocks(true);
        super.handleOnDestroy();
    }

    // ------------------------------------------------------------------
    // 选择照片 / 文件
    // ------------------------------------------------------------------

    @android.annotation.SuppressLint("NewApi")
    @PluginMethod
    public void pickMedia(PluginCall call) {
        boolean multiple = call.getBoolean("multiple", true);
        // 优先使用系统照片选择器（Android 11+ 通过系统更新提供）：按相册浏览、多选、无需存储权限
        if (isSystemPhotoPickerAvailable()) {
            Intent picker = new Intent(MediaStore.ACTION_PICK_IMAGES);
            if (multiple) {
                int max = Math.min(MediaStore.getPickImagesMaxLimit(), 100);
                if (max > 1) {
                    picker.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, max);
                }
            }
            try {
                startActivityForResult(call, picker, "onPickResult");
                return;
            } catch (ActivityNotFoundException ignored) {
                // 部分定制系统阉割了照片选择器，回退到通用选择
            }
        }
        Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[] { "image/*", "video/*" });
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
        launchPicker(call, intent);
    }

    @PluginMethod
    public void pickFiles(PluginCall call) {
        boolean multiple = call.getBoolean("multiple", true);
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
        launchPicker(call, intent);
    }

    private void launchPicker(PluginCall call, Intent intent) {
        try {
            startActivityForResult(call, intent, "onPickResult");
        } catch (ActivityNotFoundException e) {
            call.reject("系统中没有可用的文件选择器");
        }
    }

    @ActivityCallback
    private void onPickResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject ret = new JSObject();
        JSArray files = new JSArray();
        Intent data = result.getData();
        if (result.getResultCode() == Activity.RESULT_OK && data != null) {
            List<Uri> uris = new ArrayList<>();
            ClipData clip = data.getClipData();
            if (clip != null) {
                for (int i = 0; i < clip.getItemCount(); i++) {
                    Uri u = clip.getItemAt(i).getUri();
                    if (u != null) uris.add(u);
                }
            } else if (data.getData() != null) {
                uris.add(data.getData());
            }
            for (Uri u : uris) {
                files.put(describeUri(u));
            }
        }
        ret.put("files", files);
        call.resolve(ret);
    }

    private boolean isSystemPhotoPickerAvailable() {
        if (Build.VERSION.SDK_INT >= 33) return true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            return SdkExtensions.getExtensionVersion(Build.VERSION_CODES.R) >= 2;
        }
        return false;
    }

    /** 查询 URI 的文件名、大小、MIME；文件名没有扩展名时按 MIME 补上 */
    private JSObject describeUri(Uri uri) {
        ContentResolver resolver = getContext().getContentResolver();
        String name = null;
        long size = -1;
        try (Cursor c = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE }, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int ni = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                int si = c.getColumnIndex(OpenableColumns.SIZE);
                if (ni >= 0 && !c.isNull(ni)) name = c.getString(ni);
                if (si >= 0 && !c.isNull(si)) size = c.getLong(si);
            }
        } catch (Exception ignored) {}

        String mime = null;
        try {
            mime = resolver.getType(uri);
        } catch (Exception ignored) {}

        if (name == null || name.trim().isEmpty()) {
            String last = uri.getLastPathSegment();
            name = last != null ? last.replaceAll("[\\\\/:]", "_") : "file";
        }
        if (mime != null && !name.contains(".")) {
            String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
            if (ext != null) name = name + "." + ext;
        }
        if (mime == null) {
            String ext = MimeTypeMap.getFileExtensionFromUrl(name);
            if (ext != null) mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext.toLowerCase());
        }

        JSObject o = new JSObject();
        o.put("uri", uri.toString());
        o.put("name", name);
        o.put("size", size);
        o.put("mimeType", mime != null ? mime : "application/octet-stream");
        return o;
    }

    // ------------------------------------------------------------------
    // 原生上传
    // ------------------------------------------------------------------

    @PluginMethod
    public void upload(PluginCall call) {
        final String uploadId = call.getString("uploadId", UUID.randomUUID().toString());
        final String url = call.getString("url");
        final String token = call.getString("token", "");
        final String uriStr = call.getString("uri");
        final String name = call.getString("name", "file");
        final String mimeType = call.getString("mimeType", "application/octet-stream");
        final String caption = call.getString("caption", "");
        // PluginCall.getLong 不接受 Integer（2GB 以下的数字会被当成缺省值），直接从 JSON 读取
        final long declaredSize = call.getData().optLong("size", -1L);
        final boolean withThumb = call.getBoolean("thumbnail", true);

        if (url == null || uriStr == null) {
            call.reject("缺少上传参数");
            return;
        }
        acquireLocks();
        runningUploads.incrementAndGet();
        uploadExecutor.execute(() -> {
            try {
                JSObject ret = doUpload(uploadId, url, token, Uri.parse(uriStr), name, mimeType, caption, declaredSize, withThumb);
                call.resolve(ret);
            } catch (Exception e) {
                if (Boolean.TRUE.equals(cancelledUploads.get(uploadId))) {
                    call.reject("已取消", "CANCELLED");
                } else {
                    String msg = e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName();
                    call.reject("网络异常，上传中断：" + msg, "NETWORK");
                }
            } finally {
                activeUploads.remove(uploadId);
                cancelledUploads.remove(uploadId);
                if (runningUploads.decrementAndGet() <= 0) {
                    runningUploads.set(0);
                    releaseLocks(false);
                }
            }
        });
    }

    @PluginMethod
    public void cancelUpload(PluginCall call) {
        String uploadId = call.getString("uploadId");
        if (uploadId != null) {
            cancelledUploads.put(uploadId, true);
            HttpURLConnection conn = activeUploads.get(uploadId);
            if (conn != null) {
                uploadExecutor.execute(() -> {
                    try {
                        conn.disconnect();
                    } catch (Exception ignored) {}
                });
            }
        }
        call.resolve();
    }

    private JSObject doUpload(
        String uploadId,
        String url,
        String token,
        Uri uri,
        String name,
        String mimeType,
        String caption,
        long declaredSize,
        boolean withThumb
    ) throws IOException {
        ContentResolver resolver = getContext().getContentResolver();
        byte[] thumb = null;
        if (withThumb && (mimeType.startsWith("image/") || mimeType.startsWith("video/"))) {
            thumb = createThumbnail(uri, mimeType);
        }
        if (Boolean.TRUE.equals(cancelledUploads.get(uploadId))) throw new IOException("cancelled");

        String boundary = "----LanDropBoundary" + UUID.randomUUID().toString().replace("-", "");
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        activeUploads.put(uploadId, conn);
        conn.setConnectTimeout(10000);
        conn.setReadTimeout(120000);
        conn.setDoOutput(true);
        conn.setUseCaches(false);
        conn.setRequestMethod("POST");
        conn.setChunkedStreamingMode(BUFFER_SIZE);
        conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);
        if (token != null && !token.isEmpty()) {
            conn.setRequestProperty("X-Device-Token", token);
        }

        long total = declaredSize > 0 ? declaredSize : 0;
        long loaded = 0;
        long lastNotify = 0;

        try (InputStream in = resolver.openInputStream(uri)) {
            if (in == null) throw new IOException("无法读取所选文件");
            try (OutputStream out = conn.getOutputStream()) {
                if (caption != null && !caption.trim().isEmpty()) {
                    writeField(out, boundary, "caption", caption.trim());
                }
                if (thumb != null) {
                    writeFileHeader(out, boundary, "thumb", "thumb.jpg", "image/jpeg");
                    out.write(thumb);
                    out.write("\r\n".getBytes(StandardCharsets.UTF_8));
                }
                writeFileHeader(out, boundary, "files", name, mimeType);
                byte[] buf = new byte[BUFFER_SIZE];
                int n;
                while ((n = in.read(buf)) != -1) {
                    if (Boolean.TRUE.equals(cancelledUploads.get(uploadId))) throw new IOException("cancelled");
                    out.write(buf, 0, n);
                    loaded += n;
                    long now = System.currentTimeMillis();
                    if (now - lastNotify > 150) {
                        lastNotify = now;
                        emitProgress(uploadId, loaded, Math.max(total, loaded));
                    }
                }
                out.write(("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8));
                out.flush();
            }
        }
        emitProgress(uploadId, loaded, Math.max(total, loaded));

        int status = conn.getResponseCode();
        InputStream respStream = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
        String body = "";
        if (respStream != null) {
            try (InputStream rs = respStream) {
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                byte[] b = new byte[8192];
                int r;
                while ((r = rs.read(b)) != -1) bos.write(b, 0, r);
                body = bos.toString("UTF-8");
            }
        }
        conn.disconnect();

        JSObject ret = new JSObject();
        ret.put("status", status);
        ret.put("body", body);
        ret.put("bytes", loaded);
        return ret;
    }

    private void emitProgress(String uploadId, long loaded, long total) {
        JSObject ev = new JSObject();
        ev.put("uploadId", uploadId);
        ev.put("loaded", loaded);
        ev.put("total", total);
        notifyListeners("uploadProgress", ev);
    }

    private static String escapeHeaderValue(String v) {
        return v.replace("\r", " ").replace("\n", " ").replace("\"", "%22");
    }

    private static void writeField(OutputStream out, String boundary, String field, String value) throws IOException {
        String head = "--" + boundary + "\r\n" + "Content-Disposition: form-data; name=\"" + field + "\"\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.UTF_8));
        out.write(value.getBytes(StandardCharsets.UTF_8));
        out.write("\r\n".getBytes(StandardCharsets.UTF_8));
    }

    private static void writeFileHeader(OutputStream out, String boundary, String field, String fileName, String mime)
        throws IOException {
        // 与浏览器行为一致：文件名以原始 UTF-8 字节写入，服务端会按 UTF-8 还原中文名
        String head =
            "--" +
            boundary +
            "\r\n" +
            "Content-Disposition: form-data; name=\"" +
            field +
            "\"; filename=\"" +
            escapeHeaderValue(fileName) +
            "\"\r\n" +
            "Content-Type: " +
            (mime == null || mime.isEmpty() ? "application/octet-stream" : mime) +
            "\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.UTF_8));
    }

    // ------------------------------------------------------------------
    // 缩略图（电脑端列表直接显示，HEIC 原图在电脑浏览器里无法显示时也有预览）
    // ------------------------------------------------------------------

    private byte[] createThumbnail(Uri uri, String mimeType) {
        Bitmap bmp = null;
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                try {
                    bmp = getContext().getContentResolver().loadThumbnail(uri, new Size(THUMB_MAX_EDGE, THUMB_MAX_EDGE), null);
                } catch (Exception ignored) {
                    bmp = null;
                }
            }
            if (bmp == null) {
                if (mimeType.startsWith("video/")) {
                    bmp = videoFrame(uri);
                } else {
                    bmp = decodeSampled(uri);
                }
            }
            if (bmp == null) return null;
            bmp = scaleDown(bmp, THUMB_MAX_EDGE);
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            bmp.compress(Bitmap.CompressFormat.JPEG, 80, bos);
            byte[] bytes = bos.toByteArray();
            return bytes.length > 0 && bytes.length < 2 * 1024 * 1024 ? bytes : null;
        } catch (Throwable t) {
            return null;
        } finally {
            if (bmp != null) bmp.recycle();
        }
    }

    private Bitmap decodeSampled(Uri uri) throws IOException {
        ContentResolver resolver = getContext().getContentResolver();
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        try (InputStream in = resolver.openInputStream(uri)) {
            if (in == null) return null;
            BitmapFactory.decodeStream(in, null, bounds);
        }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null;
        int sample = 1;
        int longEdge = Math.max(bounds.outWidth, bounds.outHeight);
        while (longEdge / (sample * 2) >= THUMB_MAX_EDGE) sample *= 2;

        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inSampleSize = sample;
        Bitmap bmp;
        try (InputStream in = resolver.openInputStream(uri)) {
            if (in == null) return null;
            bmp = BitmapFactory.decodeStream(in, null, opts);
        }
        if (bmp == null) return null;

        int rotation = readExifRotation(uri);
        if (rotation != 0) {
            Matrix m = new Matrix();
            m.postRotate(rotation);
            Bitmap rotated = Bitmap.createBitmap(bmp, 0, 0, bmp.getWidth(), bmp.getHeight(), m, true);
            if (rotated != bmp) bmp.recycle();
            bmp = rotated;
        }
        return bmp;
    }

    private int readExifRotation(Uri uri) {
        if (Build.VERSION.SDK_INT < 24) return 0;
        try (InputStream in = getContext().getContentResolver().openInputStream(uri)) {
            if (in == null) return 0;
            android.media.ExifInterface exif = new android.media.ExifInterface(in);
            int o = exif.getAttributeInt(android.media.ExifInterface.TAG_ORIENTATION, android.media.ExifInterface.ORIENTATION_NORMAL);
            if (o == android.media.ExifInterface.ORIENTATION_ROTATE_90) return 90;
            if (o == android.media.ExifInterface.ORIENTATION_ROTATE_180) return 180;
            if (o == android.media.ExifInterface.ORIENTATION_ROTATE_270) return 270;
        } catch (Exception ignored) {}
        return 0;
    }

    private Bitmap videoFrame(Uri uri) {
        MediaMetadataRetriever r = new MediaMetadataRetriever();
        try {
            r.setDataSource(getContext(), uri);
            return r.getFrameAtTime(1_000_000, MediaMetadataRetriever.OPTION_CLOSEST_SYNC);
        } catch (Exception e) {
            return null;
        } finally {
            try {
                r.release();
            } catch (Exception ignored) {}
        }
    }

    private static Bitmap scaleDown(Bitmap src, int maxEdge) {
        int w = src.getWidth();
        int h = src.getHeight();
        int longEdge = Math.max(w, h);
        if (longEdge <= maxEdge) return src;
        float scale = (float) maxEdge / longEdge;
        Bitmap out = Bitmap.createScaledBitmap(src, Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)), true);
        if (out != src) src.recycle();
        return out;
    }

    // ------------------------------------------------------------------
    // 下载保存（系统下载管理器：后台下载、通知栏进度、图片自动进相册）
    // ------------------------------------------------------------------

    @PluginMethod
    public void download(PluginCall call) {
        if (Build.VERSION.SDK_INT < 29 && getPermissionState("storage") != PermissionState.GRANTED) {
            requestPermissionForAlias("storage", call, "onStoragePermission");
            return;
        }
        enqueueDownload(call);
    }

    @PermissionCallback
    private void onStoragePermission(PluginCall call) {
        if (getPermissionState("storage") == PermissionState.GRANTED) {
            enqueueDownload(call);
        } else {
            call.reject("需要存储权限才能把文件保存到手机", "PERMISSION_DENIED");
        }
    }

    private void enqueueDownload(PluginCall call) {
        String url = call.getString("url");
        String token = call.getString("token", "");
        String fileName = call.getString("fileName", "file");
        String mimeType = call.getString("mimeType", "application/octet-stream");
        if (url == null) {
            call.reject("缺少下载地址");
            return;
        }
        String safeName = fileName.replaceAll("[\\\\/:*?\"<>|\\x00-\\x1f]", "_").trim();
        if (safeName.isEmpty()) safeName = "file";

        String dir;
        String lower = mimeType.toLowerCase();
        if (lower.startsWith("image/")) dir = Environment.DIRECTORY_PICTURES;
        else if (lower.startsWith("video/")) dir = Environment.DIRECTORY_MOVIES;
        else dir = Environment.DIRECTORY_DOWNLOADS;

        try {
            DownloadManager dm = (DownloadManager) getContext().getSystemService(Context.DOWNLOAD_SERVICE);
            DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
            if (token != null && !token.isEmpty()) {
                req.addRequestHeader("X-Device-Token", token);
            }
            req.setTitle(safeName);
            req.setDescription("LanDrop 局域网传输");
            req.setMimeType(mimeType);
            req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            req.setDestinationInExternalPublicDir(dir, "LanDrop/" + safeName);
            if (Build.VERSION.SDK_INT < 29) {
                //noinspection deprecation
                req.allowScanningByMediaScanner();
            }
            long id = dm.enqueue(req);
            JSObject ret = new JSObject();
            ret.put("id", id);
            ret.put("folder", dir + "/LanDrop");
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("无法开始下载：" + e.getMessage());
        }
    }

    // ------------------------------------------------------------------
    // 接收其他应用的分享
    // ------------------------------------------------------------------

    @PluginMethod
    public void getSharedItems(PluginCall call) {
        JSObject ret = pendingShare != null ? pendingShare : emptyShare();
        pendingShare = null;
        call.resolve(ret);
    }

    private JSObject emptyShare() {
        JSObject o = new JSObject();
        o.put("files", new JSArray());
        o.put("text", "");
        return o;
    }

    private void handleShareIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) return;

        List<Uri> uris = new ArrayList<>();
        if (Intent.ACTION_SEND.equals(action)) {
            Uri u = getStreamExtra(intent);
            if (u != null) uris.add(u);
        } else {
            ArrayList<Uri> list = getStreamListExtra(intent);
            if (list != null) uris.addAll(list);
        }
        if (uris.isEmpty() && intent.getClipData() != null) {
            ClipData clip = intent.getClipData();
            for (int i = 0; i < clip.getItemCount(); i++) {
                Uri u = clip.getItemAt(i).getUri();
                if (u != null) uris.add(u);
            }
        }

        JSArray files = new JSArray();
        for (Uri u : uris) files.put(describeUri(u));
        CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);

        JSObject data = new JSObject();
        data.put("files", files);
        data.put("text", text != null && uris.isEmpty() ? text.toString() : "");
        pendingShare = data;

        // 标记为已处理，避免 Activity 重建时重复导入
        intent.setAction(Intent.ACTION_MAIN);
        notifyListeners("shareReceived", data, true);
    }

    @SuppressWarnings("deprecation")
    private static Uri getStreamExtra(Intent intent) {
        if (Build.VERSION.SDK_INT >= 33) {
            return intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
        }
        Parcelable p = intent.getParcelableExtra(Intent.EXTRA_STREAM);
        return p instanceof Uri ? (Uri) p : null;
    }

    @SuppressWarnings("deprecation")
    private static ArrayList<Uri> getStreamListExtra(Intent intent) {
        if (Build.VERSION.SDK_INT >= 33) {
            return intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri.class);
        }
        ArrayList<Parcelable> raw = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
        if (raw == null) return null;
        ArrayList<Uri> out = new ArrayList<>();
        for (Parcelable p : raw) {
            if (p instanceof Uri) out.add((Uri) p);
        }
        return out;
    }

    // ------------------------------------------------------------------
    // 系统栏颜色
    // ------------------------------------------------------------------

    @PluginMethod
    public void setSystemBars(PluginCall call) {
        final boolean dark = call.getBoolean("dark", false);
        Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            int color = dark ? Color.parseColor("#1e293b") : Color.WHITE;
            activity.getWindow().setStatusBarColor(color);
            activity.getWindow().setNavigationBarColor(color);
            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(
                activity.getWindow(),
                activity.getWindow().getDecorView()
            );
            controller.setAppearanceLightStatusBars(!dark);
            controller.setAppearanceLightNavigationBars(!dark);
            call.resolve();
        });
    }

    // ------------------------------------------------------------------
    // 上传期间保持 CPU 与 Wi-Fi 唤醒，熄屏时传输不中断
    // ------------------------------------------------------------------

    @SuppressWarnings("deprecation")
    private synchronized void acquireLocks() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "LanDrop:upload");
                wakeLock.setReferenceCounted(false);
            }
            if (!wakeLock.isHeld()) wakeLock.acquire(60 * 60 * 1000L);
        } catch (Exception ignored) {}
        try {
            if (wifiLock == null) {
                WifiManager wm = (WifiManager) getContext().getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "LanDrop:upload");
                wifiLock.setReferenceCounted(false);
            }
            if (!wifiLock.isHeld()) wifiLock.acquire();
        } catch (Exception ignored) {}
    }

    private synchronized void releaseLocks(boolean force) {
        if (!force && runningUploads.get() > 0) return;
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Exception ignored) {}
        try {
            if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        } catch (Exception ignored) {}
    }
}
