package com.medicit.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.text.method.PasswordTransformationMethod;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Self-contained MediCite shell.
 *
 * The research engine and UI are bundled in assets/www and loaded from a local
 * HTTPS-like origin (served via shouldInterceptRequest). The WebView never
 * makes direct Gemini or PubMed requests: JavaScript calls the native bridge,
 * and this activity performs HTTPS requests to those two hosts only, adding
 * the user's Gemini API key on the native side.
 */
public class MainActivity extends Activity {
    private static final String TAG = "MediCite";
    private static final String APP_HOST = "appassets.androidplatform.net";
    private static final String START_URL = "https://" + APP_HOST + "/index.html";
    private static final String GEMINI_HOST = "generativelanguage.googleapis.com";
    private static final String PUBMED_HOST = "eutils.ncbi.nlm.nih.gov";
    // Only the two models the bundled engine is allowed to use. The bridge adds
    // the saved API key, so it must never forward a request for anything else.
    private static final Set<String> ALLOWED_GEMINI_PATHS = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
            "/v1beta/models/gemini-3.5-flash-lite:generateContent",
            "/v1beta/models/gemini-3.1-flash-lite:generateContent")));
    private static final Set<String> ALLOWED_PUBMED_PATHS = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
            "/entrez/eutils/esearch.fcgi",
            "/entrez/eutils/efetch.fcgi")));
    private static final int MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
    private static final int MAX_REQUEST_CHARS = 2_000_000;
    private static final int MAX_REQUEST_ID_LENGTH = 80;

    private WebView webView;
    private View loadingView;
    private SecureKeyStore keyStore;
    private AppUpdater appUpdater;
    private AlertDialog keyDialog;
    private Handler mainHandler;
    private ExecutorService networkExecutor;

    private final Map<String, HttpURLConnection> activeConnections = new ConcurrentHashMap<>();
    private final Set<String> abortedRequests = ConcurrentHashMap.newKeySet();
    private final AtomicBoolean destroyed = new AtomicBoolean(false);

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        mainHandler = new Handler(Looper.getMainLooper());
        keyStore = new SecureKeyStore(this);
        appUpdater = new AppUpdater(this);
        networkExecutor = Executors.newFixedThreadPool(4);

        setContentView(buildContentView());
        configureWebView();
        webView.loadUrl(START_URL);
        // Must run after setContentView: on API 30+ the PhoneWindow's insets
        // controller needs the decor view to exist already.
        configureWindow();
        // Give the UI and the first-run key dialog a moment to appear first.
        mainHandler.postDelayed(this::maybeAutoCheckUpdates, 3000);
    }

    private void maybeAutoCheckUpdates() {
        if (destroyed.get() || isFinishing() || appUpdater == null) return;
        // Don't stack an update prompt on top of the first-run API key dialog;
        // the dialog's dismiss listener calls this again once it closes.
        if (keyDialog != null && keyDialog.isShowing()) return;
        appUpdater.checkForUpdates(false);
    }

    private void configureWindow() {
        Window window = getWindow();
        int background = getColor(R.color.app_background);
        window.setStatusBarColor(background);
        window.setNavigationBarColor(background);
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            View decor = window.getDecorView();
            WindowInsetsController controller = decor.getWindowInsetsController();
            if (controller != null) {
                int appearance = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                controller.setSystemBarsAppearance(appearance, appearance);
            }
        } else {
            int flags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            }
            window.getDecorView().setSystemUiVisibility(flags);
        }
    }

    private View buildContentView() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.app_background));

        webView = new WebView(this);
        webView.setBackgroundColor(getColor(R.color.app_background));
        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        ProgressBar spinner = new ProgressBar(this);
        spinner.setContentDescription("Loading MediCite");
        int spinnerSize = dp(40);
        FrameLayout.LayoutParams spinnerParams = new FrameLayout.LayoutParams(spinnerSize, spinnerSize, Gravity.CENTER);
        root.addView(spinner, spinnerParams);
        loadingView = spinner;

        return root;
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configureWebView() {
        if (isDebuggable()) {
            // Debug builds only: lets local automated tests attach via DevTools.
            WebView.setWebContentsDebuggingEnabled(true);
        }

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setSafeBrowsingEnabled(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        webView.setOverScrollMode(View.OVER_SCROLL_IF_CONTENT_SCROLLS);
        webView.addJavascriptInterface(new Bridge(), "MediCiteAndroid");

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage message) {
                if (isDebuggable() && message != null
                        && message.messageLevel() == ConsoleMessage.MessageLevel.ERROR) {
                    Log.w(TAG, "WebView console: " + message.message());
                }
                return true;
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (isAppUri(uri)) return serveAppAsset(uri.getPath());
                // The UI only talks to the network through the native bridge, so
                // the WebView itself never needs to load remote resources.
                return blockedResponse();
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (isAppUri(uri)) return false;
                openExternalLink(uri);
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                showLoading(false);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    showLoading(false);
                    Toast.makeText(MainActivity.this, "Could not load the app files. Please reinstall MediCite.", Toast.LENGTH_LONG).show();
                }
            }
        });
    }

    private boolean isDebuggable() {
        return (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
    }

    private void showLoading(boolean show) {
        if (loadingView != null) loadingView.setVisibility(show ? View.VISIBLE : View.GONE);
    }

    private static boolean isAppUri(Uri uri) {
        return uri != null
                && "https".equalsIgnoreCase(uri.getScheme())
                && APP_HOST.equalsIgnoreCase(uri.getHost());
    }

    private WebResourceResponse serveAppAsset(String rawPath) {
        String path = rawPath == null ? "" : rawPath;
        if (path.isEmpty() || "/".equals(path)) path = "/index.html";
        try {
            path = Uri.decode(path);
        } catch (Exception ignored) {
            return notFoundResponse();
        }
        if (path.contains("\\") || path.contains("..") || path.startsWith("//")) return notFoundResponse();

        String assetPath = "www" + (path.startsWith("/") ? path : "/" + path);
        try {
            InputStream stream = getAssets().open(assetPath);
            String mime = mimeTypeFor(path);
            String encoding = isTextMime(mime) ? "UTF-8" : null;
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache");
            headers.put("X-Content-Type-Options", "nosniff");
            return new WebResourceResponse(mime, encoding, 200, "OK", headers, stream);
        } catch (IOException error) {
            return notFoundResponse();
        }
    }

    private static WebResourceResponse notFoundResponse() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", new HashMap<>(),
                new ByteArrayInputStream(new byte[0]));
    }

    private static WebResourceResponse blockedResponse() {
        return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", new HashMap<>(),
                new ByteArrayInputStream(new byte[0]));
    }

    private static boolean isTextMime(String mime) {
        return mime.startsWith("text/")
                || "application/json".equals(mime)
                || "application/manifest+json".equals(mime)
                || "image/svg+xml".equals(mime);
    }

    private static String mimeTypeFor(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".html")) return "text/html";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "text/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".ico")) return "image/x-icon";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".woff")) return "font/woff";
        if (lower.endsWith(".ttf")) return "font/ttf";
        if (lower.endsWith(".webmanifest")) return "application/manifest+json";
        return "application/octet-stream";
    }

    private void openExternalLink(Uri uri) {
        if (uri == null) return;
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if (!"https".equals(scheme) && !"http".equals(scheme)) return;
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addCategory(Intent.CATEGORY_BROWSABLE);
            startActivity(intent);
        } catch (ActivityNotFoundException error) {
            Toast.makeText(this, "No browser is available to open this link.", Toast.LENGTH_SHORT).show();
        }
    }

    private void notifyKeyChanged() {
        if (destroyed.get() || webView == null) return;
        webView.evaluateJavascript("window.dispatchEvent(new Event('medicit-key-changed'));", null);
    }

    private void showApiKeyDialog() {
        if (destroyed.get() || isFinishing()) return;
        if (keyDialog != null && keyDialog.isShowing()) return;
        final boolean hasKey = keyStore.hasKey();

        int pad = dp(22);
        LinearLayout container = new LinearLayout(this);
        container.setOrientation(LinearLayout.VERTICAL);
        container.setPadding(pad, dp(6), pad, 0);

        final EditText input = new EditText(this);
        // Order matters: setSingleLine() installs SingleLineTransformationMethod,
        // so it must come before the password input type / transformation.
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        input.setTransformationMethod(PasswordTransformationMethod.getInstance());
        input.setImeOptions(EditorInfo.IME_ACTION_DONE);
        input.setHint("Paste your Gemini API key");
        input.setSaveEnabled(false);
        input.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        input.setTextColor(Color.rgb(0x14, 0x23, 0x1F));
        input.setHintTextColor(Color.rgb(0x7A, 0x8A, 0x85));
        container.addView(input, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView help = new TextView(this);
        help.setText("Your key is encrypted with Android Keystore and stays on this phone. It is sent only to Google's Gemini API when MediCite researches a question.\n\nCreate a free key at aistudio.google.com/apikey");
        help.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        help.setTextColor(Color.rgb(0x4A, 0x5A, 0x55));
        help.setLineSpacing(0f, 1.12f);
        help.setPadding(0, dp(10), 0, 0);
        container.addView(help, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        AlertDialog.Builder builder = new AlertDialog.Builder(this)
                .setTitle(hasKey ? "Gemini API key" : "Add your Gemini API key")
                .setView(container)
                .setPositiveButton("Save", null)
                .setNegativeButton("Cancel", null);
        if (hasKey) builder.setNeutralButton("Remove", null);

        final AlertDialog dialog = builder.create();
        dialog.setOnShowListener(ignored -> {
            Window dialogWindow = dialog.getWindow();
            if (dialogWindow != null) {
                // Keep the key entry out of screenshots and screen recordings.
                dialogWindow.addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                dialogWindow.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE);
            }
            Button saveButton = dialog.getButton(AlertDialog.BUTTON_POSITIVE);
            saveButton.setOnClickListener(view -> {
                String key = input.getText().toString().replaceAll("\\s+", "");
                if (key.isEmpty()) {
                    input.setError("Enter your Gemini API key");
                    return;
                }
                if (key.length() < 20 || key.length() > 300 || !key.matches("[A-Za-z0-9._~+/=-]+")) {
                    input.setError("That doesn't look like a Gemini API key");
                    return;
                }
                if (!keyStore.saveKey(key)) {
                    input.setError("Could not save the key securely on this device. Please try again.");
                    return;
                }
                input.setText("");
                dialog.dismiss();
                notifyKeyChanged();
                Toast.makeText(MainActivity.this, "API key saved on this device", Toast.LENGTH_SHORT).show();
            });
            if (hasKey) {
                Button removeButton = dialog.getButton(AlertDialog.BUTTON_NEUTRAL);
                removeButton.setOnClickListener(view -> {
                    keyStore.clearKey();
                    input.setText("");
                    dialog.dismiss();
                    notifyKeyChanged();
                    Toast.makeText(MainActivity.this, "API key removed", Toast.LENGTH_SHORT).show();
                });
            }
            input.requestFocus();
        });
        dialog.setOnDismissListener(ignored -> {
            hideKeyboard(input);
            input.setText("");
            if (keyDialog == dialog) keyDialog = null;
            // Covers the first-run case where the launch update check was deferred
            // while this dialog was open. AppUpdater throttles repeat checks itself.
            mainHandler.postDelayed(() -> {
                if (!destroyed.get() && !isFinishing()) maybeAutoCheckUpdates();
            }, 800);
        });
        keyDialog = dialog;
        dialog.show();
    }

    private void hideKeyboard(View view) {
        if (view == null) return;
        try {
            InputMethodManager imm = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
            if (imm != null) imm.hideSoftInputFromWindow(view.getWindowToken(), 0);
        } catch (Exception ignored) {
            // The dialog window may already be detached; the IME closes on its own.
        }
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (appUpdater != null) appUpdater.onResume();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (keyDialog != null && keyDialog.isShowing()) {
            keyDialog.dismiss();
            return;
        }
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        destroyed.set(true);
        if (appUpdater != null) {
            appUpdater.destroy();
            appUpdater = null;
        }
        if (keyDialog != null) {
            keyDialog.dismiss();
            keyDialog = null;
        }
        for (HttpURLConnection connection : activeConnections.values()) {
            try {
                connection.disconnect();
            } catch (Exception ignored) {
                // Best-effort cleanup of in-flight requests.
            }
        }
        activeConnections.clear();
        abortedRequests.clear();
        if (networkExecutor != null) networkExecutor.shutdownNow();
        if (webView != null) {
            webView.removeJavascriptInterface("MediCiteAndroid");
            ViewGroup parent = (ViewGroup) webView.getParent();
            if (parent != null) parent.removeView(webView);
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    // ---------------------------------------------------------------------
    // JavaScript bridge
    // ---------------------------------------------------------------------

    private final class Bridge {
        @JavascriptInterface
        public boolean hasApiKey() {
            return keyStore.hasKey();
        }

        @JavascriptInterface
        public void openApiKeyDialog() {
            mainHandler.post(() -> {
                if (!destroyed.get() && !isFinishing()) showApiKeyDialog();
            });
        }

        @JavascriptInterface
        public String getAppVersion() {
            return BuildConfig.VERSION_NAME;
        }

        @JavascriptInterface
        public void checkForUpdates() {
            mainHandler.post(() -> {
                if (!destroyed.get() && !isFinishing() && appUpdater != null) {
                    appUpdater.checkForUpdates(true);
                }
            });
        }

        @JavascriptInterface
        public void httpRequest(String requestId, String url, String method, String body) {
            if (destroyed.get() || requestId == null || requestId.isEmpty()
                    || requestId.length() > MAX_REQUEST_ID_LENGTH || url == null) {
                return;
            }
            if (body != null && body.length() > MAX_REQUEST_CHARS) {
                try {
                    JSONObject result = new JSONObject();
                    result.put("ok", false);
                    result.put("code", "REQUEST_TOO_LARGE");
                    result.put("message", "The request was too large.");
                    deliverHttpResult(requestId, result);
                } catch (Exception ignored) {
                    // Nothing else to do for an oversized request.
                }
                return;
            }
            final String httpMethod = "POST".equalsIgnoreCase(method) ? "POST" : "GET";
            try {
                networkExecutor.execute(() -> executeHttpRequest(requestId, url, httpMethod, body));
            } catch (Exception ignored) {
                // Executor is shutting down because the activity is finishing.
            }
        }

        @JavascriptInterface
        public void abortHttp(String requestId) {
            if (requestId == null) return;
            abortedRequests.add(requestId);
            HttpURLConnection connection = activeConnections.remove(requestId);
            if (connection != null) {
                try {
                    connection.disconnect();
                } catch (Exception ignored) {
                    // Already closed.
                }
            }
        }
    }

    private static final class BridgeRequestException extends Exception {
        final String code;

        BridgeRequestException(String code, String message) {
            super(message);
            this.code = code;
        }
    }

    private void executeHttpRequest(String requestId, String url, String method, String body) {
        if (destroyed.get() || abortedRequests.remove(requestId)) return;

        JSONObject result = null;
        HttpURLConnection connection = null;
        try {
            URL parsed = new URL(url);
            String scheme = parsed.getProtocol();
            String host = parsed.getHost();
            String path = parsed.getPath() == null ? "" : parsed.getPath();
            int port = parsed.getPort();

            if (!"https".equalsIgnoreCase(scheme) || parsed.getUserInfo() != null
                    || (port != -1 && port != 443)) {
                throw new BridgeRequestException("UNSUPPORTED_REQUEST", "That network request is not allowed.");
            }
            boolean gemini = GEMINI_HOST.equalsIgnoreCase(host);
            boolean pubmed = PUBMED_HOST.equalsIgnoreCase(host);
            if (gemini && (!"POST".equals(method) || parsed.getQuery() != null
                    || !ALLOWED_GEMINI_PATHS.contains(path))) {
                throw new BridgeRequestException("UNSUPPORTED_REQUEST", "That Gemini request is not allowed.");
            }
            if (pubmed && (!"GET".equals(method) || !ALLOWED_PUBMED_PATHS.contains(path))) {
                throw new BridgeRequestException("UNSUPPORTED_REQUEST", "That PubMed request is not allowed.");
            }
            if (!gemini && !pubmed) {
                throw new BridgeRequestException("UNSUPPORTED_REQUEST", "That host is not allowed.");
            }

            connection = (HttpURLConnection) parsed.openConnection();
            activeConnections.put(requestId, connection);
            if (abortedRequests.contains(requestId)) {
                abortedRequests.remove(requestId);
                return;
            }
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setConnectTimeout(15000);
            connection.setRequestMethod(method);

            if (gemini) {
                String apiKey = keyStore.loadKey();
                if (apiKey.isEmpty()) {
                    throw new BridgeRequestException("NO_API_KEY",
                            "No Gemini API key is saved yet. Add your key to start researching.");
                }
                // The real key is attached here and never returned to JavaScript.
                connection.setRequestProperty("x-goog-api-key", apiKey);
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                connection.setRequestProperty("Accept", "application/json");
                connection.setReadTimeout(100000);
            } else {
                connection.setRequestProperty("Accept", "application/json, application/xml;q=0.9, text/xml;q=0.8");
                connection.setRequestProperty("User-Agent", "MediCite-Android/" + BuildConfig.VERSION_NAME + " (PubMed evidence assistant)");
                connection.setReadTimeout(30000);
            }

            if ("POST".equals(method)) {
                byte[] payload = (body == null ? "" : body).getBytes(StandardCharsets.UTF_8);
                connection.setDoOutput(true);
                connection.setFixedLengthStreamingMode(payload.length);
                try (OutputStream out = connection.getOutputStream()) {
                    out.write(payload);
                }
            }

            int status = connection.getResponseCode();
            if (status < 100 || status > 599) throw new IOException("Unexpected HTTP status");
            InputStream stream = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
            String responseBody = stream == null ? "" : readStream(stream);
            String statusText = connection.getResponseMessage();

            result = new JSONObject();
            result.put("ok", true);
            result.put("status", status);
            result.put("statusText", statusText == null ? "" : statusText);
            result.put("body", responseBody);
        } catch (Exception error) {
            if (abortedRequests.remove(requestId)) return;
            String code;
            String message;
            if (error instanceof BridgeRequestException) {
                code = ((BridgeRequestException) error).code;
                message = error.getMessage();
            } else if (error instanceof SocketTimeoutException) {
                code = "TIMEOUT";
                message = "The network request timed out.";
            } else {
                code = "NETWORK";
                message = "Could not reach the online service. Check your internet connection and try again.";
            }
            if (isDebuggable()) {
                Log.w(TAG, "Bridge request failed (" + code + "): " + error.getClass().getSimpleName());
            }
            try {
                result = new JSONObject();
                result.put("ok", false);
                result.put("code", code);
                result.put("message", message);
            } catch (Exception ignored) {
                result = null;
            }
        } finally {
            activeConnections.remove(requestId);
            if (connection != null) {
                try {
                    connection.disconnect();
                } catch (Exception ignored) {
                    // Already closed.
                }
            }
        }

        if (result != null && !destroyed.get()) deliverHttpResult(requestId, result);
    }

    private static String readStream(InputStream input) throws IOException {
        try (InputStream in = input; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int total = 0;
            int read;
            while ((read = in.read(buffer)) != -1) {
                total += read;
                if (total > MAX_RESPONSE_BYTES) throw new IOException("Response too large");
                out.write(buffer, 0, read);
            }
            return out.toString("UTF-8");
        }
    }

    private void deliverHttpResult(String requestId, JSONObject result) {
        if (destroyed.get()) return;
        final String script = "(function(){try{window.__medicitHttpResult&&window.__medicitHttpResult("
                + JSONObject.quote(requestId) + "," + JSONObject.quote(result.toString()) + ");}catch(e){}})();";
        mainHandler.post(() -> {
            if (!destroyed.get() && webView != null) webView.evaluateJavascript(script, null);
        });
    }
}
