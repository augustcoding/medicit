package com.medicit.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.provider.Settings;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * In-app updates from GitHub Releases for the public MediCite repository.
 *
 * The app asks GitHub for the latest release, compares its tag with this
 * build's version, and - only after the user taps Update - downloads the
 * release asset named "medicit.apk". The download URL is fixed to this
 * repository; the release API response is only trusted for version, notes and
 * the optional SHA-256 digest. Android's package installer verifies that the
 * APK is signed with the same release key before replacing the installed app.
 */
final class AppUpdater {
    private static final String RELEASES_API =
            "https://api.github.com/repos/augustcoding/medicit/releases/latest";
    private static final String APK_URL =
            "https://github.com/augustcoding/medicit/releases/latest/download/medicit.apk";
    private static final String APK_NAME = "medicit.apk";
    private static final String APK_DOWNLOAD_NAME = "medicit-update.apk";

    // Automatic checks at launch are throttled; the menu action always checks.
    private static final long AUTO_CHECK_INTERVAL_MS = 12L * 60 * 60 * 1000;
    private static final int MAX_API_RESPONSE_BYTES = 256 * 1024;
    private static final Pattern VERSION_PATTERN =
            Pattern.compile("^[vV]?(\\d{1,4})\\.(\\d{1,4})\\.(\\d{1,4})$");

    private static final String PREFS = "medicit_update";
    private static final String KEY_LAST_CHECK = "last_check_ms";
    private static final String KEY_DISMISSED_VERSION = "dismissed_version";
    private static final String KEY_DOWNLOAD_ID = "download_id";
    private static final String KEY_EXPECTED_DIGEST = "expected_digest";
    private static final String KEY_PENDING_INSTALL_URI = "pending_install_uri";

    private static final class UpdateInfo {
        final String tag;
        final String version;
        final String notes;
        final String digest;

        UpdateInfo(String tag, String version, String notes, String digest) {
            this.tag = tag;
            this.version = version;
            this.notes = notes;
            this.digest = digest == null ? "" : digest.trim();
        }
    }

    private final Activity activity;
    private final SharedPreferences prefs;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final AtomicBoolean destroyed = new AtomicBoolean(false);
    private final AtomicBoolean checking = new AtomicBoolean(false);
    private final AtomicBoolean manualQueued = new AtomicBoolean(false);

    private final BroadcastReceiver downloadReceiver;
    private boolean receiverRegistered;
    private AlertDialog dialog;
    private UpdateInfo pendingInfo;
    private boolean waitingForDownloadPermission;

    AppUpdater(Activity activity) {
        this.activity = activity;
        this.prefs = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        this.downloadReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (intent == null) return;
                long id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L);
                if (id != -1L && id == prefs.getLong(KEY_DOWNLOAD_ID, -1L)) {
                    checkDownloadStatus(id);
                }
            }
        };
        try {
            IntentFilter filter = new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                activity.registerReceiver(downloadReceiver, filter, Context.RECEIVER_EXPORTED);
            } else {
                activity.registerReceiver(downloadReceiver, filter);
            }
            receiverRegistered = true;
        } catch (Exception ignored) {
            // If the receiver cannot be registered, onResume still checks the download
            // status whenever the user returns to the app.
            receiverRegistered = false;
        }
    }

    /** Check GitHub Releases. Manual checks always surface the result; automatic ones stay quiet. */
    void checkForUpdates(boolean manual) {
        if (destroyed.get()) return;
        long now = System.currentTimeMillis();
        long last = prefs.getLong(KEY_LAST_CHECK, 0L);
        if (!manual && last > 0L && now - last < AUTO_CHECK_INTERVAL_MS) return;
        if (!checking.compareAndSet(false, true)) {
            if (manual) manualQueued.set(true);
            return;
        }
        try {
            io.execute(() -> runCheck(manual));
        } catch (Exception rejected) {
            checking.set(false);
        }
    }

    private void runCheck(boolean manual) {
        UpdateInfo info;
        try {
            info = fetchLatestRelease();
        } catch (Exception error) {
            mainHandler.post(() -> {
                if (destroyed.get()) return;
                checking.set(false);
                if (manual) {
                    showMessage("Couldn't check for updates",
                            "MediCite couldn't reach GitHub to check for updates. Check your internet connection and try again.");
                }
                if (manualQueued.getAndSet(false)) checkForUpdates(true);
            });
            return;
        }
        prefs.edit().putLong(KEY_LAST_CHECK, System.currentTimeMillis()).apply();
        mainHandler.post(() -> {
            if (destroyed.get()) return;
            checking.set(false);
            handleCheckResult(info, manual);
            if (manualQueued.getAndSet(false)) checkForUpdates(true);
        });
    }

    private UpdateInfo fetchLatestRelease() throws Exception {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(RELEASES_API).openConnection();
            connection.setConnectTimeout(15000);
            connection.setReadTimeout(15000);
            connection.setUseCaches(false);
            connection.setRequestMethod("GET");
            connection.setRequestProperty("Accept", "application/vnd.github+json");
            connection.setRequestProperty("X-GitHub-Api-Version", "2022-11-28");
            connection.setRequestProperty("User-Agent", "MediCite-Android/" + BuildConfig.VERSION_NAME);
            int status = connection.getResponseCode();
            if (status != HttpURLConnection.HTTP_OK) {
                throw new IOException("GitHub responded with HTTP " + status);
            }
            String body = readBody(connection.getInputStream());
            JSONObject json = new JSONObject(body);
            String tag = json.optString("tag_name", "").trim();
            String version = normalizeVersion(tag);
            if (version == null) throw new IOException("Release tag is not a semantic version");
            String notes = json.isNull("body") ? "" : json.optString("body", "");
            String digest = "";
            boolean hasApkAsset = false;
            JSONArray assets = json.optJSONArray("assets");
            if (assets != null) {
                for (int i = 0; i < assets.length(); i++) {
                    JSONObject asset = assets.optJSONObject(i);
                    if (asset == null) continue;
                    if (APK_NAME.equals(asset.optString("name", ""))) {
                        hasApkAsset = true;
                        digest = asset.isNull("digest") ? "" : asset.optString("digest", "");
                        break;
                    }
                }
            }
            if (!hasApkAsset) throw new IOException("Latest release does not include " + APK_NAME);
            return new UpdateInfo(tag, version, notes, digest);
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private void handleCheckResult(UpdateInfo info, boolean manual) {
        if (compareVersions(info.version, BuildConfig.VERSION_NAME) > 0) {
            if (!manual && info.tag.equals(prefs.getString(KEY_DISMISSED_VERSION, ""))) return;
            showUpdateDialog(info);
        } else if (manual) {
            showMessage("You're up to date",
                    "MediCite " + BuildConfig.VERSION_NAME + " is the latest version.");
        }
    }

    private void showUpdateDialog(UpdateInfo info) {
        pendingInfo = info;
        StringBuilder message = new StringBuilder();
        message.append("MediCite ").append(info.version).append(" is available. You have ")
                .append(BuildConfig.VERSION_NAME).append(".");
        String notes = plainTextNotes(info.notes);
        if (!notes.isEmpty()) {
            if (notes.length() > 900) notes = notes.substring(0, 900).trim() + "…";
            message.append("\n\n").append(notes);
        }
        message.append("\n\nDownload and install the update from GitHub?");
        AlertDialog updateDialog = new AlertDialog.Builder(activity)
                .setTitle("Update available")
                .setMessage(message.toString())
                .setPositiveButton("Update", (ignored, which) -> beginUpdate())
                .setNegativeButton("Later", (ignored, which) ->
                        prefs.edit().putString(KEY_DISMISSED_VERSION, info.tag).apply())
                .create();
        showDialog(updateDialog);
    }

    private void beginUpdate() {
        if (destroyed.get()) return;
        if (hasInstallPermission()) {
            startDownloadOrResume();
            return;
        }
        AlertDialog permissionDialog = new AlertDialog.Builder(activity)
                .setTitle("Allow app updates")
                .setMessage("Android needs your permission for MediCite to install updates. "
                        + "On the next screen, turn on \"Allow from this source\", then come back to MediCite.")
                .setPositiveButton("Open settings", (ignored, which) -> {
                    waitingForDownloadPermission = true;
                    openInstallPermissionSettings();
                })
                .setNegativeButton("Cancel", null)
                .create();
        showDialog(permissionDialog);
    }

    private void startDownloadOrResume() {
        if (destroyed.get()) return;
        DownloadManager downloadManager = (DownloadManager) activity.getSystemService(Context.DOWNLOAD_SERVICE);
        if (downloadManager == null) {
            showMessage("Couldn't start the update", "The update download is not available on this device.");
            return;
        }

        long existing = prefs.getLong(KEY_DOWNLOAD_ID, -1L);
        if (existing != -1L) {
            boolean handled = false;
            Cursor cursor = null;
            try {
                cursor = downloadManager.query(new DownloadManager.Query().setFilterById(existing));
                if (cursor != null && cursor.moveToFirst()) {
                    int status = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
                    if (status == DownloadManager.STATUS_SUCCESSFUL) {
                        checkDownloadStatus(existing);
                        handled = true;
                    } else if (status == DownloadManager.STATUS_RUNNING
                            || status == DownloadManager.STATUS_PENDING
                            || status == DownloadManager.STATUS_PAUSED) {
                        Toast.makeText(activity,
                                "The update is still downloading. Check the notification shade for progress.",
                                Toast.LENGTH_LONG).show();
                        handled = true;
                    }
                }
            } catch (Exception ignored) {
                // Fall through and start a fresh download.
            } finally {
                if (cursor != null) cursor.close();
            }
            if (handled) return;
            try {
                downloadManager.remove(existing);
            } catch (Exception ignored) {
                // Already removed.
            }
            prefs.edit().remove(KEY_DOWNLOAD_ID).remove(KEY_EXPECTED_DIGEST).apply();
        }

        try {
            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(APK_URL));
            request.setMimeType("application/vnd.android.package-archive");
            request.setTitle("MediCite update");
            request.setDescription("Downloading the latest MediCite app");
            request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setAllowedOverMetered(true);
            request.setAllowedOverRoaming(false);
            request.setDestinationInExternalFilesDir(activity, Environment.DIRECTORY_DOWNLOADS, APK_DOWNLOAD_NAME);
            long id = downloadManager.enqueue(request);
            prefs.edit()
                    .putLong(KEY_DOWNLOAD_ID, id)
                    .putString(KEY_EXPECTED_DIGEST, pendingInfo == null ? "" : pendingInfo.digest)
                    .apply();
            Toast.makeText(activity, "Downloading the update…", Toast.LENGTH_SHORT).show();
        } catch (Exception error) {
            showMessage("Couldn't start the update",
                    "The update download could not be started. Check your internet connection and try again.");
        }
    }

    /** Called from MainActivity.onResume: resumes permission and download flows. */
    void onResume() {
        if (destroyed.get()) return;
        if (waitingForDownloadPermission) {
            waitingForDownloadPermission = false;
            if (hasInstallPermission()) {
                startDownloadOrResume();
            } else {
                Toast.makeText(activity, "Install permission is needed to update MediCite.", Toast.LENGTH_LONG).show();
            }
            return;
        }
        String pendingUri = prefs.getString(KEY_PENDING_INSTALL_URI, "");
        if (!pendingUri.isEmpty()) {
            prefs.edit().remove(KEY_PENDING_INSTALL_URI).apply();
            if (hasInstallPermission()) {
                launchInstaller(Uri.parse(pendingUri));
            } else {
                Toast.makeText(activity, "Allow installs from MediCite, then check for updates again.",
                        Toast.LENGTH_LONG).show();
            }
            return;
        }
        long id = prefs.getLong(KEY_DOWNLOAD_ID, -1L);
        if (id != -1L) checkDownloadStatus(id);
    }

    private void checkDownloadStatus(long id) {
        if (destroyed.get()) return;
        DownloadManager downloadManager = (DownloadManager) activity.getSystemService(Context.DOWNLOAD_SERVICE);
        if (downloadManager == null) {
            prefs.edit().remove(KEY_DOWNLOAD_ID).remove(KEY_EXPECTED_DIGEST).apply();
            return;
        }
        Cursor cursor = null;
        try {
            cursor = downloadManager.query(new DownloadManager.Query().setFilterById(id));
            if (cursor == null || !cursor.moveToFirst()) {
                prefs.edit().remove(KEY_DOWNLOAD_ID).remove(KEY_EXPECTED_DIGEST).apply();
                return;
            }
            int status = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
            if (status == DownloadManager.STATUS_SUCCESSFUL) {
                onDownloadSuccessful(id, downloadManager);
            } else if (status == DownloadManager.STATUS_FAILED) {
                try {
                    downloadManager.remove(id);
                } catch (Exception ignored) {
                    // Already removed.
                }
                prefs.edit().remove(KEY_DOWNLOAD_ID).remove(KEY_EXPECTED_DIGEST).apply();
                showMessage("Couldn't download the update",
                        "The update download failed. Check your internet connection and try again.");
            }
            // Running, pending or paused: wait for the completion broadcast (or next resume).
        } catch (Exception error) {
            prefs.edit().remove(KEY_DOWNLOAD_ID).remove(KEY_EXPECTED_DIGEST).apply();
        } finally {
            if (cursor != null) cursor.close();
        }
    }

    private void onDownloadSuccessful(long id, DownloadManager downloadManager) {
        String expected = prefs.getString(KEY_EXPECTED_DIGEST, "");
        if (expected != null && !expected.isEmpty()) {
            String actual;
            try {
                ParcelFileDescriptor descriptor = downloadManager.openDownloadedFile(id);
                if (descriptor == null) throw new IOException("Downloaded file is not available");
                try (InputStream input = new ParcelFileDescriptor.AutoCloseInputStream(descriptor)) {
                    actual = "sha256:" + sha256Hex(input);
                }
            } catch (Exception error) {
                actual = "";
            }
            if (!expected.trim().equalsIgnoreCase(actual)) {
                clearDownload(id, downloadManager);
                showMessage("Couldn't verify the update",
                        "The downloaded update did not match the published release. Please try again.");
                return;
            }
        }

        Uri uri = null;
        try {
            uri = downloadManager.getUriForDownloadedFile(id);
        } catch (Exception ignored) {
            // Treated as a failed download below.
        }
        if (uri == null) {
            clearDownload(id, downloadManager);
            showMessage("Couldn't open the update",
                    "The update downloaded, but Android did not return an installable file. Please try again.");
            return;
        }

        prefs.edit().remove(KEY_DOWNLOAD_ID).remove(KEY_EXPECTED_DIGEST).apply();
        if (!hasInstallPermission()) {
            prefs.edit().putString(KEY_PENDING_INSTALL_URI, uri.toString()).apply();
            openInstallPermissionSettings();
            return;
        }
        launchInstaller(uri);
    }

    private void clearDownload(long id, DownloadManager downloadManager) {
        try {
            downloadManager.remove(id);
        } catch (Exception ignored) {
            // Already removed.
        }
        prefs.edit().remove(KEY_DOWNLOAD_ID).remove(KEY_EXPECTED_DIGEST).apply();
    }

    private void launchInstaller(Uri uri) {
        if (destroyed.get() || activity.isFinishing()) return;
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            activity.startActivity(intent);
        } catch (ActivityNotFoundException | SecurityException error) {
            showMessage("Couldn't open the installer",
                    "Android's package installer could not be opened. Make sure installs from MediCite are allowed, then try again.");
        }
    }

    private boolean hasInstallPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true;
        try {
            return activity.getPackageManager().canRequestPackageInstalls();
        } catch (Exception ignored) {
            return false;
        }
    }

    private void openInstallPermissionSettings() {
        try {
            Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + activity.getPackageName()));
            activity.startActivity(intent);
        } catch (ActivityNotFoundException error) {
            try {
                activity.startActivity(new Intent(Settings.ACTION_SECURITY_SETTINGS));
            } catch (ActivityNotFoundException ignored) {
                waitingForDownloadPermission = false;
                showMessage("Couldn't open settings",
                        "Open Android Settings, allow installs from MediCite, then check for updates again.");
            }
        }
    }

    private void showMessage(String title, String message) {
        AlertDialog messageDialog = new AlertDialog.Builder(activity)
                .setTitle(title)
                .setMessage(message)
                .setPositiveButton("OK", null)
                .create();
        showDialog(messageDialog);
    }

    private void showDialog(AlertDialog next) {
        if (destroyed.get() || activity.isFinishing()) {
            try {
                next.dismiss();
            } catch (Exception ignored) {
                // Never shown.
            }
            return;
        }
        if (dialog != null && dialog.isShowing()) {
            try {
                dialog.dismiss();
            } catch (Exception ignored) {
                // Already dismissed.
            }
        }
        dialog = next;
        next.show();
    }

    /** Release app resources; call from Activity.onDestroy. */
    void destroy() {
        destroyed.set(true);
        if (dialog != null) {
            try {
                dialog.dismiss();
            } catch (Exception ignored) {
                // Already dismissed.
            }
            dialog = null;
        }
        if (downloadReceiver != null && receiverRegistered) {
            try {
                activity.unregisterReceiver(downloadReceiver);
            } catch (Exception ignored) {
                // Already unregistered.
            }
            receiverRegistered = false;
        }
        io.shutdownNow();
    }

    // ---------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------

    /**
     * GitHub release notes are Markdown, but this dialog is plain text. Strip
     * the common markers so users see tidy headings, bullets and links.
     */
    static String plainTextNotes(String markdown) {
        if (markdown == null) return "";
        String text = markdown.replace("\r\n", "\n").replace('\r', '\n');
        text = text.replaceAll("(?s)<!--.*?-->", "");
        text = text.replaceAll("\\[([^\\]]+)\\]\\(([^)]+)\\)", "$1 ($2)");
        StringBuilder out = new StringBuilder();
        for (String rawLine : text.split("\n", -1)) {
            String line = rawLine.trim();
            if (line.matches("^[-*_]{3,}$")) continue;
            boolean heading = line.matches("^#{1,6}\\s+.*");
            if (heading) {
                line = line.replaceFirst("^#{1,6}\\s+", "");
            } else if (line.matches("^[*+-]\\s+.*")) {
                line = "• " + line.replaceFirst("^[*+-]\\s+", "");
            } else if (line.matches("^>\\s?.*")) {
                line = line.replaceFirst("^>\\s?", "");
            }
            line = line.replace("**", "").replace("__", "").replace("`", "");
            if (heading && out.length() > 0) out.append('\n');
            out.append(line).append('\n');
        }
        return out.toString().replaceAll("\n{3,}", "\n\n").trim();
    }

    private static String normalizeVersion(String tag) {
        if (tag == null) return null;
        Matcher matcher = VERSION_PATTERN.matcher(tag.trim());
        if (!matcher.matches()) return null;
        return matcher.group(1) + "." + matcher.group(2) + "." + matcher.group(3);
    }

    private static int[] parseVersion(String version) {
        if (version == null) return null;
        Matcher matcher = Pattern.compile("^(\\d{1,4})\\.(\\d{1,4})\\.(\\d{1,4})$").matcher(version.trim());
        if (!matcher.matches()) return null;
        return new int[]{
                Integer.parseInt(matcher.group(1)),
                Integer.parseInt(matcher.group(2)),
                Integer.parseInt(matcher.group(3)),
        };
    }

    private static int compareVersions(String left, String right) {
        int[] a = parseVersion(left);
        int[] b = parseVersion(right);
        if (a == null || b == null) return 0;
        for (int i = 0; i < 3; i++) {
            if (a[i] != b[i]) return Integer.compare(a[i], b[i]);
        }
        return 0;
    }

    private static String readBody(InputStream input) throws IOException {
        try (InputStream in = input; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int read;
            int total = 0;
            while ((read = in.read(buffer)) != -1) {
                total += read;
                if (total > MAX_API_RESPONSE_BYTES) throw new IOException("Response too large");
                out.write(buffer, 0, read);
            }
            return out.toString(StandardCharsets.UTF_8.name());
        }
    }

    private static String sha256Hex(InputStream input) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] buffer = new byte[8192];
        int read;
        while ((read = input.read(buffer)) != -1) {
            digest.update(buffer, 0, read);
        }
        StringBuilder hex = new StringBuilder(64);
        for (byte value : digest.digest()) {
            hex.append(String.format(Locale.ROOT, "%02x", value));
        }
        return hex.toString();
    }
}
