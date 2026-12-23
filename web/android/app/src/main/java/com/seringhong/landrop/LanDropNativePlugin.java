package com.seringhong.landrop;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Color;
import android.media.MediaScannerConnection;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.provider.Settings;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.MimeTypeMap;
import androidx.activity.result.ActivityResult;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.annotation.RequiresApi;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.documentfile.provider.DocumentFile;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Logger;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.ref.WeakReference;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.MalformedURLException;
import java.net.NetworkInterface;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Production Android native plugin for LanDrop Console:
 * - SAF custom save directory & save preferences
 * - Background streaming downloads (SAF, MediaStore Gallery/Downloads, Legacy fallback)
 * - Real-time download progress, speed calculation, cancellation, and native file opening
 * - ConnectivityManager network monitoring & app resume lifecycle events
 * - Native LAN auto-discovery (UDP broadcast/multicast + fast parallel /24 subnet scan)
 * - System bars styling & predictive back button integration
 */
@CapacitorPlugin(name = "LanDropNative")
public class LanDropNativePlugin extends Plugin {

    private static final String PREFS_NAME = "landrop_native_prefs";
    private static final String KEY_SAVE_TREE_URI = "save_tree_uri";
    private static final String KEY_SAVE_DISPLAY_PATH = "save_display_path";
    private static final String KEY_SAVE_MEDIA_TO_GALLERY = "save_media_to_gallery";
    private static final String KEY_SUBFOLDER_BY_CONVERSATION = "subfolder_by_conversation";

    private static final String DEFAULT_DISPLAY_PATH = "Download/LanDrop";
    private static final String DISCOVERY_PROBE_PAYLOAD = "LANDROP_DISCOVER_V1";
    private static final String MULTICAST_GROUP = "224.0.0.167";
    private static final int DEFAULT_HTTP_PORT = 17890;
    private static final int DEFAULT_DISCOVERY_PORT = 17891;
    private static final int DEFAULT_DISCOVERY_TIMEOUT_MS = 1200;

    private static final int DOWNLOAD_BUFFER_SIZE = 65536;
    private static final int MAX_DOWNLOAD_RETRIES = 5;
    private static final long PROGRESS_EMIT_INTERVAL_MS = 120L;
    private static final long SPEED_WINDOW_MS = 400L;
    private static final long NETWORK_DEBOUNCE_MS = 400L;
    private static final String[] EXCLUDED_INTERFACE_PREFIXES = {
        "tun",
        "tap",
        "wg",
        "tailscale",
        "utun",
        "ppp",
        "dummy",
        "rmnet",
        "ccmni",
        "v4-rmnet",
        "ipsec",
        "lo",
        "docker",
        "veth",
        "br-",
    };

    private static volatile WeakReference<LanDropNativePlugin> activeInstance = new WeakReference<>(null);

    private final ExecutorService downloadExecutor = Executors.newFixedThreadPool(3);
    private final ExecutorService discoveryExecutor = Executors.newCachedThreadPool();
    private final ConcurrentHashMap<String, DownloadTask> activeDownloads = new ConcurrentHashMap<>();
    private final Object destinationCreateLock = new Object();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private final Object transferLock = new Object();
    private int activeTransferCount = 0;
    private boolean uploadActive = false;
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;

    private ConnectivityManager.NetworkCallback networkCallback;
    private final Runnable networkEmitRunnable = () -> {
        if (bridge == null || discoveryExecutor.isShutdown()) {
            return;
        }
        try {
            discoveryExecutor.execute(() -> {
                if (bridge == null) {
                    return;
                }
                emitEvent("networkChanged", buildNetworkInfo());
            });
        } catch (RejectedExecutionException ignored) {}
    };

    private static final class DownloadTask {
        final AtomicBoolean cancelled = new AtomicBoolean(false);
        volatile HttpURLConnection conn;

        void abortConnection() {
            HttpURLConnection c = this.conn;
            if (c != null) {
                try {
                    c.disconnect();
                } catch (Exception ignored) {}
            }
        }
    }

    private static final class PreparedDestination {
        final OutputStream outputStream;
        final Uri uri;
        final String displayPath;
        final String fileName;
        final boolean isMediaStore;
        final boolean isSaf;
        @Nullable
        final File legacyFile;

        PreparedDestination(
            OutputStream outputStream,
            Uri uri,
            String displayPath,
            String fileName,
            boolean isMediaStore,
            boolean isSaf,
            @Nullable File legacyFile
        ) {
            this.outputStream = outputStream;
            this.uri = uri;
            this.displayPath = displayPath;
            this.fileName = fileName;
            this.isMediaStore = isMediaStore;
            this.isSaf = isSaf;
            this.legacyFile = legacyFile;
        }
    }

    @Override
    public void load() {
        super.load();
        activeInstance = new WeakReference<>(this);
        registerNetworkMonitor();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        JSObject data = new JSObject();
        data.put("timestamp", System.currentTimeMillis());
        emitEvent("appResumed", data);
    }

    @Override
    protected void handleOnDestroy() {
        unregisterNetworkMonitor();
        mainHandler.removeCallbacks(networkEmitRunnable);

        for (DownloadTask task : activeDownloads.values()) {
            task.cancelled.set(true);
            task.abortConnection();
        }
        activeDownloads.clear();

        downloadExecutor.shutdownNow();
        discoveryExecutor.shutdownNow();
        releaseLocksQuietly();

        LanDropNativePlugin current = activeInstance.get();
        if (current == this) {
            activeInstance = new WeakReference<>(null);
        }
        super.handleOnDestroy();
    }

    /**
     * Called from MainActivity's OnBackPressedCallback.
     * Checks listeners and emits {@code backButton} on Capacitor's plugin thread to avoid
     * cross-thread races on {@code eventListeners}, falling back to backgrounding the activity
     * if no listener is registered.
     *
     * @return {@code true} if the plugin instance is active and queued the dispatch,
     *         {@code false} if the plugin is not loaded yet.
     */
    public static boolean dispatchBackPressed(@Nullable Activity activity) {
        LanDropNativePlugin plugin = activeInstance.get();
        if (plugin == null || plugin.bridge == null) {
            return false;
        }
        try {
            plugin.execute(() -> {
                try {
                    if (plugin.hasListeners("backButton")) {
                        JSObject payload = new JSObject();
                        payload.put("timestamp", System.currentTimeMillis());
                        plugin.notifyListeners("backButton", payload);
                    } else if (activity != null) {
                        activity.runOnUiThread(() -> {
                            if (!activity.isFinishing() && !activity.isDestroyed()) {
                                activity.moveTaskToBack(true);
                            }
                        });
                    }
                } catch (Exception e) {
                    Logger.warn(plugin.getLogTag(), "Failed to dispatch backButton event: " + e.getMessage());
                    if (activity != null) {
                        activity.runOnUiThread(() -> {
                            if (!activity.isFinishing() && !activity.isDestroyed()) {
                                activity.moveTaskToBack(true);
                            }
                        });
                    }
                }
            });
            return true;
        } catch (Exception e) {
            Logger.warn(plugin.getLogTag(), "Failed to queue backButton dispatch: " + e.getMessage());
            return false;
        }
    }

    private void emitEvent(String eventName, JSObject data) {
        if (bridge == null) {
            return;
        }
        execute(() -> notifyListeners(eventName, data));
    }

    private SharedPreferences getPrefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    // =========================================================================
    // A. Unified Custom Save Directory (SAF) & Preferences
    // =========================================================================

    @PluginMethod
    public void pickSaveDirectory(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION |
            Intent.FLAG_GRANT_WRITE_URI_PERMISSION |
            Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION |
            Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
        );

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            String savedUriStr = getPrefs().getString(KEY_SAVE_TREE_URI, null);
            if (savedUriStr != null && !savedUriStr.isEmpty()) {
                try {
                    intent.putExtra(DocumentsContract.EXTRA_INITIAL_URI, Uri.parse(savedUriStr));
                } catch (Exception ignored) {}
            }
        }

        try {
            startActivityForResult(call, intent, "handlePickDirectoryResult");
        } catch (ActivityNotFoundException e) {
            call.reject("当前系统不支持目录选择器", "UNAVAILABLE", e);
        } catch (Exception e) {
            call.reject("打开目录选择器失败: " + e.getMessage(), e);
        }
    }

    @ActivityCallback
    private void handlePickDirectoryResult(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        if (
            result == null ||
            result.getResultCode() != Activity.RESULT_OK ||
            result.getData() == null ||
            result.getData().getData() == null
        ) {
            JSObject cancelled = new JSObject();
            cancelled.put("cancelled", true);
            call.resolve(cancelled);
            return;
        }

        Intent data = result.getData();
        Uri treeUri = data.getData();
        if (treeUri == null) {
            JSObject cancelled = new JSObject();
            cancelled.put("cancelled", true);
            call.resolve(cancelled);
            return;
        }

        int takeFlags =
            data.getFlags() & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        if (takeFlags == 0) {
            takeFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
        }

        ContentResolver resolver = getContext().getContentResolver();
        SharedPreferences prefs = getPrefs();
        String oldUriStr = prefs.getString(KEY_SAVE_TREE_URI, null);

        try {
            resolver.takePersistableUriPermission(treeUri, takeFlags);
        } catch (SecurityException e) {
            call.reject("无法持久化该目录的读写权限，请重新选择其他目录", "PERMISSION_DENIED", e);
            return;
        } catch (Exception e) {
            call.reject("授权目录失败: " + e.getMessage(), e);
            return;
        }

        if (oldUriStr != null && !oldUriStr.equals(treeUri.toString())) {
            releasePersistedUriQuietly(resolver, oldUriStr);
        }

        String docId = null;
        try {
            docId = DocumentsContract.getTreeDocumentId(treeUri);
        } catch (Exception ignored) {}
        String displayPath = LanDropNativeUtils.formatTreeUriDisplayPath(docId);
        boolean saveMediaToGallery = prefs.getBoolean(KEY_SAVE_MEDIA_TO_GALLERY, true);
        boolean subfolderByConversation = prefs.getBoolean(KEY_SUBFOLDER_BY_CONVERSATION, false);

        prefs
            .edit()
            .putString(KEY_SAVE_TREE_URI, treeUri.toString())
            .putString(KEY_SAVE_DISPLAY_PATH, displayPath)
            .apply();

        JSObject ret = new JSObject();
        ret.put("uri", treeUri.toString());
        ret.put("displayPath", displayPath);
        ret.put("isCustom", true);
        ret.put("valid", true);
        ret.put("saveMediaToGallery", saveMediaToGallery);
        ret.put("subfolderByConversation", subfolderByConversation);
        ret.put("cancelled", false);
        call.resolve(ret);
    }

    @PluginMethod
    public void getSaveDirectory(PluginCall call) {
        call.resolve(buildSaveDirectoryInfo());
    }

    @PluginMethod
    public void resetSaveDirectory(PluginCall call) {
        SharedPreferences prefs = getPrefs();
        String savedUriStr = prefs.getString(KEY_SAVE_TREE_URI, null);
        if (savedUriStr != null && !savedUriStr.isEmpty()) {
            releasePersistedUriQuietly(getContext().getContentResolver(), savedUriStr);
        }

        prefs.edit().remove(KEY_SAVE_TREE_URI).remove(KEY_SAVE_DISPLAY_PATH).apply();

        call.resolve(buildSaveDirectoryInfo());
    }

    @PluginMethod
    public void setSaveOptions(PluginCall call) {
        SharedPreferences prefs = getPrefs();
        boolean currentGallery = prefs.getBoolean(KEY_SAVE_MEDIA_TO_GALLERY, true);
        boolean currentSubfolder = prefs.getBoolean(KEY_SUBFOLDER_BY_CONVERSATION, false);

        Boolean galleryArg = call.getBoolean("saveMediaToGallery");
        Boolean subfolderArg = call.getBoolean("subfolderByConversation");

        boolean nextGallery = galleryArg != null ? galleryArg : currentGallery;
        boolean nextSubfolder = subfolderArg != null ? subfolderArg : currentSubfolder;

        prefs
            .edit()
            .putBoolean(KEY_SAVE_MEDIA_TO_GALLERY, nextGallery)
            .putBoolean(KEY_SUBFOLDER_BY_CONVERSATION, nextSubfolder)
            .apply();

        call.resolve(buildSaveDirectoryInfo());
    }

    private JSObject buildSaveDirectoryInfo() {
        Context ctx = getContext();
        SharedPreferences prefs = getPrefs();
        String savedUriStr = prefs.getString(KEY_SAVE_TREE_URI, null);
        String savedDisplayPath = prefs.getString(KEY_SAVE_DISPLAY_PATH, null);
        boolean saveMediaToGallery = prefs.getBoolean(KEY_SAVE_MEDIA_TO_GALLERY, true);
        boolean subfolderByConversation = prefs.getBoolean(KEY_SUBFOLDER_BY_CONVERSATION, false);

        JSObject ret = new JSObject();
        if (savedUriStr != null && !savedUriStr.isEmpty()) {
            boolean valid = false;
            try {
                valid = isTreeUriValid(ctx, Uri.parse(savedUriStr));
            } catch (Exception ignored) {
                valid = false;
            }
            ret.put("uri", savedUriStr);
            ret.put(
                "displayPath",
                savedDisplayPath != null && !savedDisplayPath.isEmpty() ? savedDisplayPath : DEFAULT_DISPLAY_PATH
            );
            ret.put("isCustom", true);
            ret.put("valid", valid);
        } else {
            ret.put("uri", JSONObject.NULL);
            ret.put("displayPath", DEFAULT_DISPLAY_PATH);
            ret.put("isCustom", false);
            ret.put("valid", true);
        }
        ret.put("saveMediaToGallery", saveMediaToGallery);
        ret.put("subfolderByConversation", subfolderByConversation);
        return ret;
    }

    private void releasePersistedUriQuietly(ContentResolver resolver, String uriStr) {
        try {
            resolver.releasePersistableUriPermission(
                Uri.parse(uriStr),
                Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
            );
        } catch (Exception ignored) {}
    }

    private boolean isTreeUriValid(Context ctx, @Nullable Uri treeUri) {
        if (treeUri == null) {
            return false;
        }
        boolean hasPersistedWrite = false;
        try {
            List<UriPermission> perms = ctx.getContentResolver().getPersistedUriPermissions();
            for (UriPermission perm : perms) {
                if (treeUri.equals(perm.getUri()) && perm.isWritePermission()) {
                    hasPersistedWrite = true;
                    break;
                }
            }
        } catch (Exception e) {
            return false;
        }
        if (!hasPersistedWrite) {
            return false;
        }
        try {
            DocumentFile doc = DocumentFile.fromTreeUri(ctx, treeUri);
            return doc != null && doc.exists() && doc.canWrite();
        } catch (Exception e) {
            return false;
        }
    }

    // =========================================================================
    // B. Native Streaming Downloader with Real-Time Progress, Cancel & Open
    // =========================================================================

    @PluginMethod
    public void downloadFile(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.trim().isEmpty()) {
            call.reject("缺少下载地址", "INVALID_ARGUMENT");
            return;
        }

        String rawId = call.getString("downloadId");
        final String downloadId = (rawId != null && !rawId.trim().isEmpty())
            ? rawId.trim()
            : UUID.randomUUID().toString();
        final String token = call.getString("token");
        final String rawFileName = call.getString("fileName");
        final String rawMimeType = call.getString("mimeType");
        final long expectedSize = getLongOpt(call, "expectedSize", -1L);
        final String conversationName = call.getString("conversationName");
        final Boolean saveToGalleryArg = call.getBoolean("saveToGallery");

        final DownloadTask task = new DownloadTask();
        activeDownloads.put(downloadId, task);
        acquireTransferLocks();

        try {
            downloadExecutor.execute(() -> {
            HttpURLConnection conn = null;
            InputStream input = null;
            PreparedDestination dest = null;
            boolean succeeded = false;

            String safeFileName = LanDropNativeUtils.sanitizeFileName(rawFileName);
            String finalFileName = safeFileName;
            String displayPath = DEFAULT_DISPLAY_PATH;

            try {
                if (task.cancelled.get()) {
                    emitDownloadState(downloadId, 0L, expectedSize, 0, 0L, "cancelled", finalFileName, displayPath, null, null);
                    resolveDownloadCancelled(call, downloadId, finalFileName, displayPath, 0L, expectedSize);
                    return;
                }

                long totalBytes = expectedSize;
                String realMime = null;
                OutputStream output = null;

                byte[] buffer = new byte[DOWNLOAD_BUFFER_SIZE];
                long totalRead = 0L;
                long startTime = System.currentTimeMillis();
                long windowStartTime = startTime;
                long windowStartBytes = 0L;
                long lastEmitTime = 0L;
                long currentSpeed = 0L;
                int failedAttempts = 0;

                // Wi-Fi hiccups are routine on phones: reconnect and resume from the last written byte.
                while (!task.cancelled.get()) {
                    long bytesAtAttemptStart = totalRead;
                    try {
                        conn = (HttpURLConnection) new URL(url.trim()).openConnection();
                        task.conn = conn;
                        conn.setRequestMethod("GET");
                        conn.setConnectTimeout(10000);
                        conn.setReadTimeout(30000);
                        conn.setInstanceFollowRedirects(true);
                        // Transparent gzip would make byte offsets meaningless for resuming
                        conn.setRequestProperty("Accept-Encoding", "identity");
                        if (token != null && !token.trim().isEmpty()) {
                            conn.setRequestProperty("X-Device-Token", token.trim());
                        }
                        if (totalRead > 0L) {
                            conn.setRequestProperty("Range", "bytes=" + totalRead + "-");
                        }

                        int responseCode = conn.getResponseCode();
                        if (responseCode != HttpURLConnection.HTTP_OK && responseCode != HttpURLConnection.HTTP_PARTIAL) {
                            throw new HttpStatusException(responseCode);
                        }

                        if (dest == null) {
                            totalBytes = resolveContentLength(conn, expectedSize);
                            realMime = resolveMimeType(rawMimeType, safeFileName, conn.getContentType());
                            try {
                                dest = prepareDownloadDestination(
                                    getContext(),
                                    safeFileName,
                                    realMime,
                                    conversationName,
                                    saveToGalleryArg
                                );
                            } catch (IOException e) {
                                throw new LocalStorageException(e);
                            }
                            output = dest.outputStream;
                            finalFileName = dest.fileName;
                            displayPath = dest.displayPath;
                            emitDownloadState(
                                downloadId,
                                0L,
                                totalBytes,
                                0,
                                0L,
                                "downloading",
                                finalFileName,
                                displayPath,
                                null,
                                null
                            );
                        }

                        input = conn.getInputStream();
                        // Server ignored the Range header and restarted from byte 0: discard what we already have
                        long bytesToSkip = responseCode == HttpURLConnection.HTTP_PARTIAL ? 0L : totalRead;

                        int bytesRead;
                        while ((bytesRead = input.read(buffer)) != -1) {
                            if (task.cancelled.get()) {
                                break;
                            }
                            int offset = (int) Math.min(bytesToSkip, bytesRead);
                            bytesToSkip -= offset;
                            int length = bytesRead - offset;
                            if (length <= 0) {
                                continue;
                            }
                            try {
                                output.write(buffer, offset, length);
                            } catch (IOException e) {
                                throw new LocalStorageException(e);
                            }
                            totalRead += length;

                            long now = System.currentTimeMillis();
                            long windowElapsed = now - windowStartTime;
                            if (windowElapsed >= SPEED_WINDOW_MS) {
                                currentSpeed = (long) (((totalRead - windowStartBytes) * 1000.0) / windowElapsed);
                                windowStartTime = now;
                                windowStartBytes = totalRead;
                            } else if (currentSpeed == 0L && now > startTime) {
                                currentSpeed = (long) ((totalRead * 1000.0) / (now - startTime));
                            }

                            if (now - lastEmitTime >= PROGRESS_EMIT_INTERVAL_MS) {
                                int percent = totalBytes > 0L
                                    ? (int) Math.min(99L, (totalRead * 100L) / totalBytes)
                                    : 0;
                                emitDownloadState(
                                    downloadId,
                                    totalRead,
                                    totalBytes,
                                    percent,
                                    currentSpeed,
                                    "downloading",
                                    finalFileName,
                                    displayPath,
                                    null,
                                    null
                                );
                                lastEmitTime = now;
                            }
                        }

                        if (!task.cancelled.get() && totalBytes > 0L && totalRead < totalBytes) {
                            throw new EOFException("connection closed early");
                        }
                        break;
                    } catch (IOException e) {
                        if (task.cancelled.get()) {
                            break;
                        }
                        // Any progress means the link recovered in between, so start counting afresh
                        failedAttempts = totalRead > bytesAtAttemptStart ? 1 : failedAttempts + 1;
                        if (!isRetryableDownloadError(e) || failedAttempts > MAX_DOWNLOAD_RETRIES) {
                            throw e;
                        }
                        closeQuietly(input);
                        input = null;
                        conn.disconnect();
                        waitBeforeRetry(task, LanDropNativeUtils.retryDelayMs(failedAttempts));
                    }
                }

                if (task.cancelled.get()) {
                    closeQuietly(output);
                    cleanupDestination(getContext(), dest);
                    emitDownloadState(
                        downloadId,
                        totalRead,
                        totalBytes,
                        0,
                        0L,
                        "cancelled",
                        finalFileName,
                        displayPath,
                        null,
                        null
                    );
                    resolveDownloadCancelled(call, downloadId, finalFileName, displayPath, totalRead, totalBytes);
                    return;
                }

                try {
                    output.flush();
                    output.close();
                } catch (IOException e) {
                    throw new LocalStorageException(e);
                }

                String resolvedFinalName = finalizeDestination(getContext(), dest, realMime);
                if (resolvedFinalName != null && !resolvedFinalName.isEmpty()) {
                    finalFileName = resolvedFinalName;
                }

                succeeded = true;
                String finalUriStr = dest.uri.toString();
                long finalTotal = totalBytes > 0L ? totalBytes : totalRead;

                emitDownloadState(
                    downloadId,
                    totalRead,
                    finalTotal,
                    100,
                    currentSpeed,
                    "completed",
                    finalFileName,
                    displayPath,
                    finalUriStr,
                    null
                );

                JSObject result = new JSObject();
                result.put("downloadId", downloadId);
                result.put("status", "completed");
                result.put("uri", finalUriStr);
                result.put("fileName", finalFileName);
                result.put("displayPath", displayPath);
                result.put("size", totalRead);
                result.put("loadedBytes", totalRead);
                result.put("totalBytes", finalTotal);
                call.resolve(result);
            } catch (Exception e) {
                if (dest != null && !succeeded) {
                    closeQuietly(dest.outputStream);
                    cleanupDestination(getContext(), dest);
                }

                if (task.cancelled.get()) {
                    emitDownloadState(
                        downloadId,
                        0L,
                        expectedSize,
                        0,
                        0L,
                        "cancelled",
                        finalFileName,
                        displayPath,
                        null,
                        null
                    );
                    resolveDownloadCancelled(call, downloadId, finalFileName, displayPath, 0L, expectedSize);
                } else {
                    String errMsg = describeDownloadError(e);
                    emitDownloadState(
                        downloadId,
                        0L,
                        expectedSize,
                        0,
                        0L,
                        "failed",
                        finalFileName,
                        displayPath,
                        null,
                        errMsg
                    );
                    call.reject(errMsg, "DOWNLOAD_FAILED", e);
                }
            } finally {
                closeQuietly(input);
                if (conn != null) {
                    try {
                        conn.disconnect();
                    } catch (Exception ignored) {}
                }
                activeDownloads.remove(downloadId, task);
                releaseTransferLocks();
            }
        });
        } catch (RejectedExecutionException e) {
            activeDownloads.remove(downloadId, task);
            releaseTransferLocks();
            call.reject("下载服务已停止", "UNAVAILABLE", e);
        }
    }

    /** Server answered with an HTTP error; only 5xx/408/429 are worth retrying. */
    private static final class HttpStatusException extends IOException {
        final int statusCode;

        HttpStatusException(int statusCode) {
            super("服务器返回 HTTP " + statusCode);
            this.statusCode = statusCode;
        }
    }

    /** Failure on the phone side (storage full, directory revoked): reconnecting cannot help. */
    private static final class LocalStorageException extends IOException {
        LocalStorageException(IOException cause) {
            super(cause.getMessage(), cause);
        }
    }

    private static boolean isRetryableDownloadError(IOException e) {
        if (e instanceof LocalStorageException || e instanceof MalformedURLException) {
            return false;
        }
        if (e instanceof HttpStatusException) {
            return LanDropNativeUtils.isRetryableHttpStatus(((HttpStatusException) e).statusCode);
        }
        return true;
    }

    private static String describeDownloadError(Exception e) {
        if (e instanceof HttpStatusException) {
            int code = ((HttpStatusException) e).statusCode;
            if (code == 401) return "设备未配对或已失效，请重新配对";
            if (code == 404) return "电脑上的原文件已不存在";
            return e.getMessage();
        }
        if (e instanceof LocalStorageException) {
            return "无法写入手机存储，请检查剩余空间和保存目录：" + e.getMessage();
        }
        if (e instanceof IOException) {
            return "多次重连后仍连不上电脑，请确认手机和电脑在同一 Wi-Fi";
        }
        return e.getMessage() != null && !e.getMessage().isEmpty() ? e.getMessage() : "下载失败";
    }

    /** Sleeps in short slices so that cancelling takes effect immediately. */
    private static void waitBeforeRetry(DownloadTask task, long delayMs) throws InterruptedException {
        long deadline = System.currentTimeMillis() + delayMs;
        while (!task.cancelled.get() && System.currentTimeMillis() < deadline) {
            Thread.sleep(100L);
        }
    }

    // ---------- Keep CPU / Wi-Fi awake while transferring ----------

    @SuppressWarnings("deprecation")
    private void acquireTransferLocks() {
        synchronized (transferLock) {
            activeTransferCount++;
            try {
                if (wakeLock == null) {
                    PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "LanDrop:transfer");
                    wakeLock.setReferenceCounted(false);
                }
                // Timeout is a safety net so a bug can never drain the battery forever
                wakeLock.acquire(60L * 60L * 1000L);
                if (wifiLock == null) {
                    WifiManager wm = (WifiManager) getContext().getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                    wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "LanDrop:transfer");
                    wifiLock.setReferenceCounted(false);
                }
                if (!wifiLock.isHeld()) {
                    wifiLock.acquire();
                }
            } catch (Exception e) {
                Logger.warn(getLogTag(), "Failed to acquire transfer locks: " + e.getMessage());
            }
        }
    }

    private void releaseTransferLocks() {
        synchronized (transferLock) {
            activeTransferCount = Math.max(0, activeTransferCount - 1);
            if (activeTransferCount == 0) {
                releaseLocksQuietly();
            }
        }
    }

    private void releaseLocksQuietly() {
        synchronized (transferLock) {
            try {
                if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
            } catch (Exception ignored) {}
            try {
                if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
            } catch (Exception ignored) {}
        }
    }

    /**
     * Uploads run inside the WebView, which the system freezes once the screen turns off,
     * so the screen is kept on for their duration.
     */
    @PluginMethod
    public void setTransferActive(PluginCall call) {
        final boolean active = Boolean.TRUE.equals(call.getBoolean("active", false));
        synchronized (transferLock) {
            if (active != uploadActive) {
                uploadActive = active;
                if (active) {
                    acquireTransferLocks();
                } else {
                    releaseTransferLocks();
                }
            }
        }
        final Activity activity = getActivity();
        if (activity != null) {
            activity.runOnUiThread(() -> {
                if (active) {
                    activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                } else {
                    activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
            });
        }
        call.resolve();
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        String downloadId = call.getString("downloadId");
        DownloadTask task = downloadId != null ? activeDownloads.get(downloadId) : null;
        boolean cancelled = false;
        if (task != null) {
            task.cancelled.set(true);
            cancelled = true;
            try {
                discoveryExecutor.execute(task::abortConnection);
            } catch (RejectedExecutionException ignored) {
                task.abortConnection();
            }
        }
        JSObject ret = new JSObject();
        ret.put("cancelled", cancelled);
        call.resolve(ret);
    }

    @PluginMethod
    public void openFile(PluginCall call) {
        String uriStr = call.getString("uri");
        if (uriStr == null || uriStr.trim().isEmpty()) {
            call.reject("缺少文件 URI", "INVALID_ARGUMENT");
            return;
        }
        String mimeTypeArg = call.getString("mimeType");
        String fileNameArg = call.getString("fileName");

        Context ctx = getContext();
        Uri parsedUri;
        try {
            parsedUri = Uri.parse(uriStr.trim());
            if ("file".equalsIgnoreCase(parsedUri.getScheme()) && parsedUri.getPath() != null) {
                parsedUri = FileProvider.getUriForFile(
                    ctx,
                    ctx.getPackageName() + ".fileprovider",
                    new File(parsedUri.getPath())
                );
            }
        } catch (Exception e) {
            call.reject("无效的文件 URI: " + e.getMessage(), e);
            return;
        }

        String effectiveMime = resolveOpenFileMime(ctx, parsedUri, mimeTypeArg, fileNameArg);

        Intent viewIntent = new Intent(Intent.ACTION_VIEW);
        viewIntent.setDataAndType(parsedUri, effectiveMime);
        viewIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);

        try {
            ctx.startActivity(viewIntent);
            JSObject ret = new JSObject();
            ret.put("opened", true);
            call.resolve(ret);
        } catch (ActivityNotFoundException firstEx) {
            try {
                Intent fallback = new Intent(Intent.ACTION_VIEW);
                fallback.setDataAndType(parsedUri, "*/*");
                fallback.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                Intent chooser = Intent.createChooser(fallback, "选择打开方式");
                chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(chooser);
                JSObject ret = new JSObject();
                ret.put("opened", true);
                call.resolve(ret);
            } catch (ActivityNotFoundException secondEx) {
                call.reject("未找到可打开此文件的应用", "NO_APP_FOUND", secondEx);
            } catch (Exception ex) {
                call.reject("无法打开文件: " + ex.getMessage(), ex);
            }
        } catch (Exception e) {
            call.reject("无法打开文件: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        try {
            Context ctx = getContext();
            Intent intent = new Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.fromParts("package", ctx.getPackageName(), null)
            );
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            JSObject ret = new JSObject();
            ret.put("opened", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("无法打开应用设置: " + e.getMessage(), e);
        }
    }

    private PreparedDestination prepareDownloadDestination(
        Context ctx,
        String safeFileName,
        String realMime,
        @Nullable String conversationName,
        @Nullable Boolean saveToGalleryArg
    ) throws IOException {
        SharedPreferences prefs = getPrefs();
        String savedTreeUriStr = prefs.getString(KEY_SAVE_TREE_URI, null);
        String savedDisplayPath = prefs.getString(KEY_SAVE_DISPLAY_PATH, null);
        boolean prefSaveMediaToGallery = prefs.getBoolean(KEY_SAVE_MEDIA_TO_GALLERY, true);
        boolean subfolderByConversation = prefs.getBoolean(KEY_SUBFOLDER_BY_CONVERSATION, false);

        String safeConversation =
            subfolderByConversation && conversationName != null && !conversationName.trim().isEmpty()
                ? LanDropNativeUtils.sanitizeFileName(conversationName.trim())
                : null;

        boolean isMediaMime = isGalleryMediaMime(realMime);
        boolean explicitSaveToGallery = Boolean.TRUE.equals(saveToGalleryArg);

        Uri customTreeUri = null;
        if (savedTreeUriStr != null && !savedTreeUriStr.isEmpty()) {
            try {
                Uri candidate = Uri.parse(savedTreeUriStr);
                if (isTreeUriValid(ctx, candidate)) {
                    customTreeUri = candidate;
                }
            } catch (Exception ignored) {}
        }

        // 1. Custom SAF Directory (when valid and not overridden by explicit saveToGallery on media)
        if (customTreeUri != null && !(explicitSaveToGallery && isMediaMime)) {
            return prepareSafDestination(ctx, customTreeUri, savedDisplayPath, safeFileName, safeConversation);
        }

        // 2. MediaStore Gallery (API 29+) when saveToGallery is enabled (explicitly or via pref without custom dir)
        boolean shouldSaveToGallery =
            isMediaMime &&
            (explicitSaveToGallery || (prefSaveMediaToGallery && !Boolean.FALSE.equals(saveToGalleryArg)));
        if (shouldSaveToGallery && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            try {
                return prepareMediaStoreGalleryDestination(ctx, safeFileName, realMime);
            } catch (IllegalArgumentException e) {
                Logger.warn(getLogTag(), "MediaStore gallery rejected MIME " + realMime + ", falling back to Downloads");
            }
        }

        // 3. Default MediaStore Downloads (API 29+)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            return prepareMediaStoreDownloadsDestination(ctx, safeFileName, realMime, safeConversation);
        }

        // 4. Legacy API 23-28 Fallback
        return prepareLegacyDestination(ctx, safeFileName, realMime, safeConversation, shouldSaveToGallery);
    }

    private PreparedDestination prepareSafDestination(
        Context ctx,
        Uri treeUri,
        @Nullable String savedDisplayPath,
        String safeFileName,
        @Nullable String safeConversation
    ) throws IOException {
        ContentResolver cr = ctx.getContentResolver();
        String displayPath;
        Uri docUri;
        String actualName;

        synchronized (destinationCreateLock) {
            DocumentFile targetDir = DocumentFile.fromTreeUri(ctx, treeUri);
            if (targetDir == null || !targetDir.exists() || !targetDir.canWrite()) {
                throw new IOException("自定义保存目录不可写，请重新选择目录");
            }

            displayPath =
                savedDisplayPath != null && !savedDisplayPath.isEmpty() ? savedDisplayPath : "已选目录";

            if (safeConversation != null && !safeConversation.isEmpty()) {
                DocumentFile subDir = findChildDirectory(targetDir, safeConversation);
                if (subDir == null) {
                    subDir = targetDir.createDirectory(safeConversation);
                }
                if (subDir != null && subDir.canWrite()) {
                    targetDir = subDir;
                    displayPath = displayPath + "/" + safeConversation;
                }
            }

            Set<String> existingNames = new HashSet<>();
            DocumentFile[] children = targetDir.listFiles();
            if (children != null) {
                for (DocumentFile child : children) {
                    String childName = child.getName();
                    if (childName != null) {
                        existingNames.add(childName);
                    }
                }
            }
            String uniqueName = LanDropNativeUtils.dedupeFileName(safeFileName, existingNames);

            // Pass application/octet-stream so ExternalStorageProvider never double-appends extensions (e.g. .jpg.jpg)
            try {
                docUri = DocumentsContract.createDocument(
                    cr,
                    targetDir.getUri(),
                    "application/octet-stream",
                    uniqueName
                );
            } catch (Exception e) {
                throw new IOException("无法在所选目录创建文件: " + e.getMessage(), e);
            }
            if (docUri == null) {
                throw new IOException("无法在所选目录创建文件: " + uniqueName);
            }

            actualName = uniqueName;
            try {
                DocumentFile createdDoc = DocumentFile.fromSingleUri(ctx, docUri);
                if (createdDoc != null && createdDoc.getName() != null && !createdDoc.getName().isEmpty()) {
                    actualName = createdDoc.getName();
                }
            } catch (Exception ignored) {}
        }

        OutputStream out = cr.openOutputStream(docUri, "w");
        if (out == null) {
            try {
                DocumentsContract.deleteDocument(cr, docUri);
            } catch (Exception ignored) {}
            throw new IOException("无法打开目标文件写入流");
        }

        return new PreparedDestination(out, docUri, displayPath, actualName, false, true, null);
    }

    @RequiresApi(api = Build.VERSION_CODES.Q)
    private PreparedDestination prepareMediaStoreGalleryDestination(
        Context ctx,
        String safeFileName,
        String realMime
    ) throws IOException {
        boolean isVideo = isVideoMime(realMime);
        Uri collection = isVideo
            ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI
            : MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
        String relativePath = (isVideo ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_PICTURES) + "/LanDrop";
        String displayPath = isVideo ? "Movies/LanDrop" : "Pictures/LanDrop";

        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeFileName);
        values.put(MediaStore.MediaColumns.MIME_TYPE, realMime);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath);
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);

        ContentResolver cr = ctx.getContentResolver();
        Uri mediaUri = cr.insert(collection, values);
        if (mediaUri == null) {
            throw new IOException("无法写入系统相册");
        }

        OutputStream out = cr.openOutputStream(mediaUri, "w");
        if (out == null) {
            try {
                cr.delete(mediaUri, null, null);
            } catch (Exception ignored) {}
            throw new IOException("无法打开相册文件写入流");
        }

        return new PreparedDestination(out, mediaUri, displayPath, safeFileName, true, false, null);
    }

    @RequiresApi(api = Build.VERSION_CODES.Q)
    private PreparedDestination prepareMediaStoreDownloadsDestination(
        Context ctx,
        String safeFileName,
        String realMime,
        @Nullable String safeConversation
    ) throws IOException {
        String relativePath = Environment.DIRECTORY_DOWNLOADS + "/LanDrop";
        String displayPath = DEFAULT_DISPLAY_PATH;
        if (safeConversation != null && !safeConversation.isEmpty()) {
            relativePath = relativePath + "/" + safeConversation;
            displayPath = displayPath + "/" + safeConversation;
        }

        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeFileName);
        values.put(MediaStore.MediaColumns.MIME_TYPE, realMime);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath);
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);

        ContentResolver cr = ctx.getContentResolver();
        Uri downloadUri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (downloadUri == null) {
            throw new IOException("无法写入系统下载目录");
        }

        OutputStream out = cr.openOutputStream(downloadUri, "w");
        if (out == null) {
            try {
                cr.delete(downloadUri, null, null);
            } catch (Exception ignored) {}
            throw new IOException("无法打开下载文件写入流");
        }

        return new PreparedDestination(out, downloadUri, displayPath, safeFileName, true, false, null);
    }

    @SuppressWarnings("deprecation")
    private PreparedDestination prepareLegacyDestination(
        Context ctx,
        String safeFileName,
        String realMime,
        @Nullable String safeConversation,
        boolean shouldSaveToGallery
    ) throws IOException {
        boolean hasWritePerm =
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.WRITE_EXTERNAL_STORAGE) ==
            PackageManager.PERMISSION_GRANTED;

        String displayPath;
        String uniqueName;
        File outFile;
        OutputStream out;

        synchronized (destinationCreateLock) {
            File baseDir = null;
            displayPath = DEFAULT_DISPLAY_PATH;

            if (hasWritePerm) {
                String publicType = Environment.DIRECTORY_DOWNLOADS;
                if (shouldSaveToGallery) {
                    publicType = isVideoMime(realMime) ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_PICTURES;
                    displayPath = isVideoMime(realMime) ? "Movies/LanDrop" : "Pictures/LanDrop";
                }
                File publicBase = new File(Environment.getExternalStoragePublicDirectory(publicType), "LanDrop");
                if (safeConversation != null && !safeConversation.isEmpty() && !shouldSaveToGallery) {
                    publicBase = new File(publicBase, safeConversation);
                    displayPath = displayPath + "/" + safeConversation;
                }
                if ((publicBase.exists() || publicBase.mkdirs()) && publicBase.canWrite()) {
                    baseDir = publicBase;
                }
            }

            if (baseDir == null) {
                File appExternal = ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                if (appExternal == null) {
                    appExternal = new File(ctx.getFilesDir(), "downloads");
                }
                baseDir = new File(appExternal, "LanDrop");
                displayPath = "应用下载目录/LanDrop";
                if (safeConversation != null && !safeConversation.isEmpty()) {
                    baseDir = new File(baseDir, safeConversation);
                    displayPath = displayPath + "/" + safeConversation;
                }
                if (!baseDir.exists() && !baseDir.mkdirs()) {
                    throw new IOException("无法创建本地保存目录");
                }
            }

            Set<String> existingNames = new HashSet<>();
            String[] list = baseDir.list();
            if (list != null) {
                Collections.addAll(existingNames, list);
            }
            uniqueName = LanDropNativeUtils.dedupeFileName(safeFileName, existingNames);
            outFile = new File(baseDir, uniqueName);
            out = new FileOutputStream(outFile);
        }

        Uri fileUri;
        try {
            fileUri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", outFile);
        } catch (Exception e) {
            closeQuietly(out);
            //noinspection ResultOfMethodCallIgnored
            outFile.delete();
            throw new IOException("无法生成文件共享 URI: " + e.getMessage(), e);
        }

        return new PreparedDestination(out, fileUri, displayPath, uniqueName, false, false, outFile);
    }

    @Nullable
    private String finalizeDestination(Context ctx, PreparedDestination dest, String realMime) {
        if (dest.isMediaStore && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver cr = ctx.getContentResolver();
            try {
                ContentValues done = new ContentValues();
                done.put(MediaStore.MediaColumns.IS_PENDING, 0);
                cr.update(dest.uri, done, null, null);
            } catch (Exception e) {
                Logger.warn(getLogTag(), "Failed clearing IS_PENDING: " + e.getMessage());
            }
            try (
                Cursor cursor = cr.query(
                    dest.uri,
                    new String[] { MediaStore.MediaColumns.DISPLAY_NAME },
                    null,
                    null,
                    null
                )
            ) {
                if (cursor != null && cursor.moveToFirst()) {
                    String name = cursor.getString(0);
                    if (name != null && !name.isEmpty()) {
                        return name;
                    }
                }
            } catch (Exception ignored) {}
        } else if (dest.legacyFile != null) {
            try {
                MediaScannerConnection.scanFile(
                    ctx,
                    new String[] { dest.legacyFile.getAbsolutePath() },
                    new String[] { realMime },
                    null
                );
            } catch (Exception ignored) {}
        }
        return dest.fileName;
    }

    private void cleanupDestination(Context ctx, PreparedDestination dest) {
        try {
            if (dest.isSaf) {
                DocumentsContract.deleteDocument(ctx.getContentResolver(), dest.uri);
            } else if (dest.isMediaStore) {
                ctx.getContentResolver().delete(dest.uri, null, null);
            } else if (dest.legacyFile != null && dest.legacyFile.exists()) {
                //noinspection ResultOfMethodCallIgnored
                dest.legacyFile.delete();
            }
        } catch (Exception ignored) {}
    }

    @Nullable
    private DocumentFile findChildDirectory(DocumentFile parent, String name) {
        DocumentFile[] children = parent.listFiles();
        if (children == null) {
            return null;
        }
        for (DocumentFile child : children) {
            if (child.isDirectory() && name.equalsIgnoreCase(child.getName())) {
                return child;
            }
        }
        return null;
    }

    private void resolveDownloadCancelled(
        PluginCall call,
        String downloadId,
        String fileName,
        String displayPath,
        long loadedBytes,
        long totalBytes
    ) {
        JSObject result = new JSObject();
        result.put("downloadId", downloadId);
        result.put("status", "cancelled");
        result.put("fileName", fileName);
        result.put("displayPath", displayPath);
        result.put("loadedBytes", loadedBytes);
        result.put("totalBytes", Math.max(0L, totalBytes));
        call.resolve(result);
    }

    private void emitDownloadState(
        String downloadId,
        long loaded,
        long total,
        int percent,
        long speedBytesPerSec,
        String status,
        String fileName,
        String displayPath,
        @Nullable String uri,
        @Nullable String error
    ) {
        long safeTotal = Math.max(0L, total);
        JSObject payload = new JSObject();
        payload.put("downloadId", downloadId);
        payload.put("loaded", loaded);
        payload.put("loadedBytes", loaded);
        payload.put("total", safeTotal);
        payload.put("totalBytes", safeTotal);
        payload.put("percent", percent);
        payload.put("speedBytesPerSec", speedBytesPerSec);
        payload.put("status", status);
        payload.put("fileName", fileName);
        payload.put("displayPath", displayPath);
        if (uri != null) {
            payload.put("uri", uri);
        }
        if (error != null) {
            payload.put("error", error);
        }
        emitEvent("downloadProgress", payload);
    }

    private long resolveContentLength(HttpURLConnection conn, long fallbackExpectedSize) {
        long len = -1L;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            len = conn.getContentLengthLong();
        } else {
            String header = conn.getHeaderField("Content-Length");
            if (header != null && !header.trim().isEmpty()) {
                try {
                    len = Long.parseLong(header.trim());
                } catch (NumberFormatException ignored) {
                    len = conn.getContentLength();
                }
            } else {
                len = conn.getContentLength();
            }
        }
        return len > 0L ? len : fallbackExpectedSize;
    }

    private String resolveMimeType(@Nullable String providedMime, String fileName, @Nullable String headerContentType) {
        if (providedMime != null) {
            String clean = stripMimeParams(providedMime);
            if (!clean.isEmpty() && !"application/octet-stream".equalsIgnoreCase(clean)) {
                return clean;
            }
        }
        String guessed = guessMimeFromFileName(fileName);
        if (guessed != null && !guessed.isEmpty()) {
            return guessed;
        }
        if (headerContentType != null) {
            String clean = stripMimeParams(headerContentType);
            if (!clean.isEmpty()) {
                return clean;
            }
        }
        return "application/octet-stream";
    }

    private String resolveOpenFileMime(
        Context ctx,
        Uri uri,
        @Nullable String mimeTypeArg,
        @Nullable String fileNameArg
    ) {
        if (mimeTypeArg != null) {
            String clean = stripMimeParams(mimeTypeArg);
            if (!clean.isEmpty() && !"application/octet-stream".equalsIgnoreCase(clean)) {
                return clean;
            }
        }
        try {
            String resolverType = ctx.getContentResolver().getType(uri);
            if (resolverType != null && !resolverType.isEmpty() && !"application/octet-stream".equalsIgnoreCase(resolverType)) {
                return resolverType;
            }
        } catch (Exception ignored) {}

        String candidateName = fileNameArg != null && !fileNameArg.isEmpty() ? fileNameArg : uri.getLastPathSegment();
        String guessed = guessMimeFromFileName(candidateName);
        if (guessed != null && !guessed.isEmpty()) {
            return guessed;
        }
        return "*/*";
    }

    @Nullable
    private String guessMimeFromFileName(@Nullable String fileName) {
        if (fileName == null || fileName.isEmpty()) {
            return null;
        }
        int lastDot = fileName.lastIndexOf('.');
        if (lastDot < 0 || lastDot >= fileName.length() - 1) {
            return null;
        }
        String ext = fileName.substring(lastDot + 1).toLowerCase(Locale.ROOT);
        return MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
    }

    private String stripMimeParams(String mime) {
        int semi = mime.indexOf(';');
        String base = semi >= 0 ? mime.substring(0, semi) : mime;
        return base.trim().toLowerCase(Locale.ROOT);
    }

    private boolean isVideoMime(@Nullable String mime) {
        return mime != null && mime.toLowerCase(Locale.ROOT).startsWith("video/");
    }

    private boolean isGalleryMediaMime(@Nullable String mime) {
        if (mime == null) {
            return false;
        }
        String lower = mime.toLowerCase(Locale.ROOT);
        if ("image/svg+xml".equals(lower) || "image/x-icon".equals(lower) || "image/vnd.microsoft.icon".equals(lower)) {
            return false;
        }
        return lower.startsWith("image/") || lower.startsWith("video/");
    }

    private long getLongOpt(PluginCall call, String key, long defaultValue) {
        JSObject data = call.getData();
        if (data == null || data.isNull(key)) {
            return defaultValue;
        }
        Object raw = data.opt(key);
        if (raw instanceof Number) {
            return ((Number) raw).longValue();
        }
        if (raw instanceof String) {
            try {
                return Long.parseLong(((String) raw).trim());
            } catch (NumberFormatException ignored) {
                return defaultValue;
            }
        }
        return defaultValue;
    }

    // =========================================================================
    // C. Native Network Monitor (ConnectivityManager.NetworkCallback)
    // =========================================================================

    private void registerNetworkMonitor() {
        try {
            ConnectivityManager cm =
                (ConnectivityManager) getContext().getApplicationContext().getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) {
                return;
            }
            networkCallback = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(@NonNull Network network) {
                    scheduleNetworkChangeEmit();
                }

                @Override
                public void onLost(@NonNull Network network) {
                    scheduleNetworkChangeEmit();
                }

                @Override
                public void onCapabilitiesChanged(@NonNull Network network, @NonNull NetworkCapabilities caps) {
                    scheduleNetworkChangeEmit();
                }

                @Override
                public void onLinkPropertiesChanged(@NonNull Network network, @NonNull LinkProperties linkProperties) {
                    scheduleNetworkChangeEmit();
                }
            };
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                cm.registerDefaultNetworkCallback(networkCallback);
            } else {
                cm.registerNetworkCallback(new NetworkRequest.Builder().build(), networkCallback);
            }
        } catch (Exception e) {
            Logger.warn(getLogTag(), "Failed to register network monitor: " + e.getMessage());
            networkCallback = null;
        }
    }

    private void unregisterNetworkMonitor() {
        if (networkCallback == null) {
            return;
        }
        try {
            ConnectivityManager cm =
                (ConnectivityManager) getContext().getApplicationContext().getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null) {
                cm.unregisterNetworkCallback(networkCallback);
            }
        } catch (Exception ignored) {}
        networkCallback = null;
    }

    private void scheduleNetworkChangeEmit() {
        mainHandler.removeCallbacks(networkEmitRunnable);
        mainHandler.postDelayed(networkEmitRunnable, NETWORK_DEBOUNCE_MS);
    }

    @PluginMethod
    public void getNetworkInfo(PluginCall call) {
        call.resolve(buildNetworkInfo());
    }

    @SuppressWarnings("deprecation")
    private JSObject buildNetworkInfo() {
        boolean connected = false;
        boolean isWifi = false;
        boolean isVpn = false;

        try {
            ConnectivityManager cm =
                (ConnectivityManager) getContext().getApplicationContext().getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null) {
                Network active = cm.getActiveNetwork();
                if (active != null) {
                    NetworkCapabilities caps = cm.getNetworkCapabilities(active);
                    if (caps != null) {
                        isWifi = caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI);
                        isVpn = caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN);
                        connected =
                            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) ||
                            isWifi ||
                            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET);
                    }
                }
                if (isVpn && !isWifi) {
                    Network[] allNetworks = cm.getAllNetworks();
                    if (allNetworks != null) {
                        for (Network net : allNetworks) {
                            if (net == null) {
                                continue;
                            }
                            NetworkCapabilities netCaps = cm.getNetworkCapabilities(net);
                            if (netCaps != null && netCaps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                                isWifi = true;
                                connected = true;
                                break;
                            }
                        }
                    }
                }
            }
        } catch (Exception e) {
            Logger.warn(getLogTag(), "Error inspecting active network: " + e.getMessage());
        }

        List<String> localIps = collectLocalPrivateIpv4s();
        if (!localIps.isEmpty()) {
            connected = true;
        }

        JSArray ipsArray = new JSArray();
        for (String ip : localIps) {
            ipsArray.put(ip);
        }

        JSObject ret = new JSObject();
        ret.put("connected", connected);
        ret.put("isWifi", isWifi);
        ret.put("isVpn", isVpn);
        ret.put("localIp", localIps.isEmpty() ? JSONObject.NULL : localIps.get(0));
        ret.put("localIps", ipsArray);
        return ret;
    }

    private boolean isExcludedNetworkInterface(String lowerIfName) {
        if (lowerIfName == null || lowerIfName.isEmpty()) {
            return false;
        }
        for (String prefix : EXCLUDED_INTERFACE_PREFIXES) {
            if (lowerIfName.startsWith(prefix)) {
                return true;
            }
        }
        return false;
    }

    private List<String> collectLocalPrivateIpv4s() {
        List<String> preferred = new ArrayList<>();
        List<String> secondary = new ArrayList<>();
        Set<String> seen = new HashSet<>();

        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            if (interfaces != null) {
                while (interfaces.hasMoreElements()) {
                    NetworkInterface nif = interfaces.nextElement();
                    if (nif == null || !nif.isUp() || nif.isLoopback()) {
                        continue;
                    }
                    String ifName = nif.getName() != null ? nif.getName().toLowerCase(Locale.ROOT) : "";
                    if (isExcludedNetworkInterface(ifName)) {
                        continue;
                    }
                    boolean isLanPreferred =
                        ifName.startsWith("wlan") ||
                        ifName.startsWith("ap") ||
                        ifName.startsWith("swlan") ||
                        ifName.startsWith("eth") ||
                        ifName.startsWith("rndis");

                    Enumeration<InetAddress> addrs = nif.getInetAddresses();
                    while (addrs.hasMoreElements()) {
                        InetAddress addr = addrs.nextElement();
                        if (addr instanceof Inet4Address && !addr.isLoopbackAddress()) {
                            String hostAddr = addr.getHostAddress();
                            if (LanDropNativeUtils.isPrivateLanIpv4(hostAddr) && seen.add(hostAddr)) {
                                if (isLanPreferred) {
                                    preferred.add(hostAddr);
                                } else {
                                    secondary.add(hostAddr);
                                }
                            }
                        }
                    }
                }
            }
        } catch (Exception e) {
            Logger.warn(getLogTag(), "Failed enumerating network interfaces: " + e.getMessage());
        }

        preferred.addAll(secondary);
        return preferred;
    }

    // =========================================================================
    // D. Native LAN Auto-Discovery (UDP Broadcast/Multicast + /24 Subnet Scan)
    // =========================================================================

    @PluginMethod
    public void discoverServers(PluginCall call) {
        Integer portArg = call.getInt("port", DEFAULT_HTTP_PORT);
        Integer discoveryPortArg = call.getInt("discoveryPort", DEFAULT_DISCOVERY_PORT);
        Integer timeoutArg = call.getInt("timeoutMs", DEFAULT_DISCOVERY_TIMEOUT_MS);
        Boolean subnetArg = call.getBoolean("includeSubnetScan", true);

        final int httpPort = (portArg != null && portArg > 0 && portArg <= 65535) ? portArg : DEFAULT_HTTP_PORT;
        final int discoveryPort =
            (discoveryPortArg != null && discoveryPortArg > 0 && discoveryPortArg <= 65535)
                ? discoveryPortArg
                : DEFAULT_DISCOVERY_PORT;
        final int timeoutMs = Math.max(400, Math.min(5000, timeoutArg != null ? timeoutArg : DEFAULT_DISCOVERY_TIMEOUT_MS));
        final boolean includeSubnetScan = Boolean.TRUE.equals(subnetArg);

        try {
            discoveryExecutor.execute(() -> {
                ConcurrentHashMap<String, JSObject> discoveredMap = new ConcurrentHashMap<>();

                // Phase 1: UDP broadcast + multicast
                runUdpDiscoveryPhase(httpPort, discoveryPort, timeoutMs, discoveredMap);

                // Phase 2: Fast parallel /24 subnet scan fallback if UDP found nothing
                if (discoveredMap.isEmpty() && includeSubnetScan) {
                    runSubnetScanPhase(httpPort, discoveredMap);
                }

                JSArray servers = new JSArray();
                for (JSObject server : discoveredMap.values()) {
                    servers.put(server);
                }

                JSObject ret = new JSObject();
                ret.put("servers", servers);
                call.resolve(ret);
            });
        } catch (RejectedExecutionException e) {
            call.reject("发现服务已停止", "UNAVAILABLE", e);
        }
    }

    private void runUdpDiscoveryPhase(
        int defaultHttpPort,
        int discoveryPort,
        int timeoutMs,
        ConcurrentHashMap<String, JSObject> discoveredMap
    ) {
        WifiManager.MulticastLock multicastLock = null;
        DatagramSocket socket = null;

        try {
            WifiManager wm =
                (WifiManager) getContext().getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm != null) {
                multicastLock = wm.createMulticastLock("LanDropDiscovery");
                multicastLock.setReferenceCounted(false);
                multicastLock.acquire();
            }
        } catch (Exception e) {
            Logger.warn(getLogTag(), "Could not acquire MulticastLock: " + e.getMessage());
        }

        try {
            Set<InetAddress> targets = collectUdpBroadcastTargets();
            socket = new DatagramSocket();
            socket.setBroadcast(true);
            socket.setReuseAddress(true);

            byte[] probeBytes = DISCOVERY_PROBE_PAYLOAD.getBytes(StandardCharsets.UTF_8);
            sendUdpProbes(socket, targets, discoveryPort, probeBytes);

            long startTime = System.currentTimeMillis();
            long deadline = startTime + timeoutMs;
            boolean sentSecondProbe = false;
            byte[] recvBuf = new byte[4096];

            while (System.currentTimeMillis() < deadline) {
                long now = System.currentTimeMillis();
                if (!sentSecondProbe && now - startTime >= 250L) {
                    sendUdpProbes(socket, targets, discoveryPort, probeBytes);
                    sentSecondProbe = true;
                }

                long remaining = deadline - System.currentTimeMillis();
                if (remaining <= 0L) {
                    break;
                }

                int soTimeout = (int) Math.max(50L, Math.min(200L, remaining));
                socket.setSoTimeout(soTimeout);

                DatagramPacket packet = new DatagramPacket(recvBuf, recvBuf.length);
                try {
                    socket.receive(packet);
                    String raw = new String(
                        packet.getData(),
                        packet.getOffset(),
                        packet.getLength(),
                        StandardCharsets.UTF_8
                    ).trim();
                    if (raw.isEmpty() || !raw.startsWith("{")) {
                        continue;
                    }
                    JSONObject json = new JSONObject(raw);
                    if (!"landrop-console".equals(json.optString("app"))) {
                        continue;
                    }
                    String senderIp = packet.getAddress() != null ? packet.getAddress().getHostAddress() : null;
                    JSObject serverObj = buildServerObject(json, senderIp, defaultHttpPort, "udp");
                    if (serverObj != null) {
                        recordDiscoveredServer(serverObj, discoveredMap);
                    }
                } catch (SocketTimeoutException ignored) {
                    // Loop to check second probe / deadline
                } catch (Exception parseEx) {
                    Logger.debug(getLogTag(), "Ignoring malformed UDP discovery packet: " + parseEx.getMessage());
                }
            }
        } catch (Exception e) {
            Logger.warn(getLogTag(), "UDP discovery error: " + e.getMessage());
        } finally {
            if (socket != null) {
                try {
                    socket.close();
                } catch (Exception ignored) {}
            }
            if (multicastLock != null && multicastLock.isHeld()) {
                try {
                    multicastLock.release();
                } catch (Exception ignored) {}
            }
        }
    }

    private Set<InetAddress> collectUdpBroadcastTargets() {
        Set<InetAddress> targets = new LinkedHashSet<>();
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            if (interfaces != null) {
                while (interfaces.hasMoreElements()) {
                    NetworkInterface nif = interfaces.nextElement();
                    if (nif == null || !nif.isUp() || nif.isLoopback()) {
                        continue;
                    }
                    for (InterfaceAddress ia : nif.getInterfaceAddresses()) {
                        if (ia == null) {
                            continue;
                        }
                        InetAddress broadcast = ia.getBroadcast();
                        if (broadcast != null) {
                            targets.add(broadcast);
                        }
                    }
                }
            }
        } catch (Exception e) {
            Logger.warn(getLogTag(), "Failed collecting interface broadcasts: " + e.getMessage());
        }

        try {
            targets.add(InetAddress.getByName("255.255.255.255"));
        } catch (Exception ignored) {}
        try {
            targets.add(InetAddress.getByName(MULTICAST_GROUP));
        } catch (Exception ignored) {}

        return targets;
    }

    private void sendUdpProbes(DatagramSocket socket, Set<InetAddress> targets, int discoveryPort, byte[] payload) {
        for (InetAddress target : targets) {
            try {
                DatagramPacket packet = new DatagramPacket(payload, payload.length, target, discoveryPort);
                socket.send(packet);
            } catch (Exception ignored) {}
        }
    }

    private void runSubnetScanPhase(int httpPort, ConcurrentHashMap<String, JSObject> discoveredMap) {
        List<String> localIps = collectLocalPrivateIpv4s();
        if (localIps.isEmpty()) {
            return;
        }

        Set<String> selfIps = new HashSet<>(localIps);
        Set<String> prefixes = new LinkedHashSet<>();
        for (String ip : localIps) {
            String prefix = LanDropNativeUtils.computeSubnetPrefix(ip);
            if (prefix != null) {
                prefixes.add(prefix);
                if (prefixes.size() >= 3) {
                    break;
                }
            }
        }
        if (prefixes.isEmpty()) {
            return;
        }

        ExecutorService scanPool = Executors.newFixedThreadPool(40);
        try {
            for (String prefix : prefixes) {
                for (int host = 1; host <= 254; host++) {
                    final String candidateIp = prefix + host;
                    if (selfIps.contains(candidateIp)) {
                        continue;
                    }
                    scanPool.execute(() -> probeSubnetHost(candidateIp, httpPort, discoveredMap));
                }
            }
            scanPool.shutdown();
            //noinspection ResultOfMethodCallIgnored
            scanPool.awaitTermination(8, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } finally {
            scanPool.shutdownNow();
        }
    }

    private void probeSubnetHost(
        String candidateIp,
        int httpPort,
        ConcurrentHashMap<String, JSObject> discoveredMap
    ) {
        try (Socket tcp = new Socket()) {
            tcp.connect(new InetSocketAddress(candidateIp, httpPort), 260);
        } catch (IOException e) {
            return;
        }

        HttpURLConnection conn = null;
        InputStream in = null;
        try {
            URL pingUrl = new URL("http://" + candidateIp + ":" + httpPort + "/api/ping");
            conn = (HttpURLConnection) pingUrl.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(800);
            conn.setReadTimeout(1000);
            conn.setInstanceFollowRedirects(false);

            if (conn.getResponseCode() != HttpURLConnection.HTTP_OK) {
                return;
            }

            in = conn.getInputStream();
            String body = readBoundedUtf8(in, 16384);
            if (body.isEmpty() || !body.startsWith("{")) {
                return;
            }
            JSONObject json = new JSONObject(body);
            if (!"landrop-console".equals(json.optString("app"))) {
                return;
            }

            JSObject serverObj = buildServerObject(json, candidateIp, httpPort, "subnet");
            if (serverObj != null) {
                recordDiscoveredServer(serverObj, discoveredMap);
            }
        } catch (Exception ignored) {
            // Not a LanDrop Console server
        } finally {
            closeQuietly(in);
            if (conn != null) {
                try {
                    conn.disconnect();
                } catch (Exception ignored) {}
            }
        }
    }

    @Nullable
    private JSObject buildServerObject(
        JSONObject json,
        @Nullable String preferredIp,
        int defaultHttpPort,
        String discoveredVia
    ) {
        int serverPort = json.optInt("port", defaultHttpPort);
        if (serverPort <= 0 || serverPort > 65535) {
            serverPort = defaultHttpPort;
        }

        JSArray addressesOut = new JSArray();
        String fallbackIp = null;
        JSONArray rawAddresses = json.optJSONArray("addresses");
        if (rawAddresses != null) {
            for (int i = 0; i < rawAddresses.length(); i++) {
                Object entry = rawAddresses.opt(i);
                String addrStr = null;
                if (entry instanceof String) {
                    addrStr = (String) entry;
                } else if (entry instanceof JSONObject) {
                    addrStr = ((JSONObject) entry).optString("address", null);
                }
                if (addrStr != null && !addrStr.trim().isEmpty()) {
                    addrStr = addrStr.trim();
                    addressesOut.put(addrStr);
                    if (fallbackIp == null && LanDropNativeUtils.isPrivateLanIpv4(addrStr)) {
                        fallbackIp = addrStr;
                    }
                }
            }
        }

        String chosenIp = (preferredIp != null && !preferredIp.isEmpty()) ? preferredIp : fallbackIp;
        if (chosenIp == null || chosenIp.isEmpty()) {
            return null;
        }
        if (addressesOut.length() == 0) {
            addressesOut.put(chosenIp);
        }

        String serverId = json.optString("serverId", "").trim();
        String hostName = json.optString("hostName", "LanDrop Console").trim();
        if (hostName.isEmpty()) {
            hostName = "LanDrop Console";
        }
        String authMode = json.optString("authMode", "pin").trim();
        if (authMode.isEmpty()) {
            authMode = "pin";
        }

        JSObject server = new JSObject();
        server.put("serverId", serverId.isEmpty() ? chosenIp + ":" + serverPort : serverId);
        server.put("hostName", hostName);
        server.put("authMode", authMode);
        server.put("port", serverPort);
        server.put("ip", chosenIp);
        server.put("url", "http://" + chosenIp + ":" + serverPort);
        server.put("addresses", addressesOut);
        server.put("discoveredVia", discoveredVia);
        return server;
    }

    private void recordDiscoveredServer(JSObject serverObj, Map<String, JSObject> discoveredMap) {
        String key = serverObj.getString("serverId");
        if (key == null || key.isEmpty()) {
            key = serverObj.getString("ip") + ":" + serverObj.getInteger("port", DEFAULT_HTTP_PORT);
        }
        if (discoveredMap.putIfAbsent(key, serverObj) == null) {
            emitEvent("serverDiscovered", serverObj);
        }
    }

    private String readBoundedUtf8(InputStream in, int maxBytes) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[1024];
        int total = 0;
        int read;
        while ((read = in.read(buf)) != -1) {
            int remaining = maxBytes - total;
            if (remaining <= 0) {
                break;
            }
            int toWrite = Math.min(read, remaining);
            out.write(buf, 0, toWrite);
            total += toWrite;
        }
        return new String(out.toByteArray(), StandardCharsets.UTF_8).trim();
    }

    // =========================================================================
    // E. System Bars & Backgrounding
    // =========================================================================

    @PluginMethod
    @SuppressWarnings("deprecation")
    public void setSystemBars(PluginCall call) {
        String statusBarColor = call.getString("statusBarColor");
        String navigationBarColor = call.getString("navigationBarColor");
        Boolean lightStatusBars = call.getBoolean("lightStatusBars");
        Boolean lightNavigationBars = call.getBoolean("lightNavigationBars");
        Boolean dark = call.getBoolean("dark");
        Boolean darkIcons = call.getBoolean("darkIcons");
        String style = call.getString("style");

        if (lightStatusBars == null && dark != null) {
            lightStatusBars = !dark;
        }
        if (lightStatusBars == null && darkIcons != null) {
            lightStatusBars = darkIcons;
        }
        if (lightStatusBars == null && style != null) {
            if ("light".equalsIgnoreCase(style)) {
                lightStatusBars = true;
            } else if ("dark".equalsIgnoreCase(style)) {
                lightStatusBars = false;
            }
        }
        if (lightNavigationBars == null) {
            lightNavigationBars = lightStatusBars;
        }

        final Boolean finalLightStatus = lightStatusBars;
        final Boolean finalLightNav = lightNavigationBars;

        AppCompatActivity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }

        activity.runOnUiThread(() -> {
            try {
                Window window = activity.getWindow();
                if (window != null) {
                    if (statusBarColor != null && !statusBarColor.trim().isEmpty()) {
                        try {
                            window.setStatusBarColor(Color.parseColor(statusBarColor.trim()));
                        } catch (IllegalArgumentException ignored) {}
                    }
                    if (navigationBarColor != null && !navigationBarColor.trim().isEmpty()) {
                        try {
                            window.setNavigationBarColor(Color.parseColor(navigationBarColor.trim()));
                        } catch (IllegalArgumentException ignored) {}
                    }
                    WindowInsetsControllerCompat controller =
                        WindowCompat.getInsetsController(window, window.getDecorView());
                    if (controller != null) {
                        if (finalLightStatus != null) {
                            controller.setAppearanceLightStatusBars(finalLightStatus);
                        }
                        if (finalLightNav != null) {
                            controller.setAppearanceLightNavigationBars(finalLightNav);
                        }
                    }
                }
            } catch (Exception e) {
                Logger.warn(getLogTag(), "Failed setting system bars: " + e.getMessage());
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void moveToBackground(PluginCall call) {
        AppCompatActivity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            try {
                activity.moveTaskToBack(true);
            } catch (Exception e) {
                Logger.warn(getLogTag(), "moveTaskToBack failed: " + e.getMessage());
            }
            call.resolve();
        });
    }

    private void closeQuietly(@Nullable InputStream in) {
        if (in != null) {
            try {
                in.close();
            } catch (Exception ignored) {}
        }
    }

    private void closeQuietly(@Nullable OutputStream out) {
        if (out != null) {
            try {
                out.close();
            } catch (Exception ignored) {}
        }
    }
}
