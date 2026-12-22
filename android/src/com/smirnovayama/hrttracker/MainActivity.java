package com.smirnovayama.hrttracker;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.res.AssetManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Message;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

public class MainActivity extends Activity {

    private static final String TAG = "OyamaHRT";
    private static final String APP_HOST = "appassets.androidplatform.net";
    private static final String APP_ORIGIN = "https://" + APP_HOST;
    private static final String APP_URL = APP_ORIGIN + "/";
    private static final String ASSET_PREFIX = "web";
    private static final String DOWNLOAD_SUBDIR = "OyamaHRTTracker";
    private static final int FILE_CHOOSER_REQUEST_CODE = 1001;
    private static final int MAX_EXPORT_BYTES = 50 * 1024 * 1024;

    private FrameLayout rootContainer;
    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private Object backInvokedCallback;

    private static final String BRIDGE_INJECT_JS =
            "(function(){"
            + "if(window.__oyamaAndroidBridgeInstalled)return;"
            + "window.__oyamaAndroidBridgeInstalled=true;"
            + "var blobs=new Map();"
            + "var origCreate=URL.createObjectURL.bind(URL);"
            + "var origRevoke=URL.revokeObjectURL.bind(URL);"
            + "URL.createObjectURL=function(obj){"
            + "  var u=origCreate(obj);"
            + "  if(obj instanceof Blob)blobs.set(u,obj);"
            + "  return u;"
            + "};"
            + "URL.revokeObjectURL=function(u){"
            + "  if(blobs.has(u)){"
            + "    window.setTimeout(function(){blobs.delete(u);origRevoke(u);},10000);"
            + "    return;"
            + "  }"
            + "  origRevoke(u);"
            + "};"
            + "function sendBlob(blob,filename){"
            + "  var reader=new FileReader();"
            + "  reader.onloadend=function(){"
            + "    var res=typeof reader.result==='string'?reader.result:'';"
            + "    var comma=res.indexOf(',');"
            + "    if(comma<0)return;"
            + "    var b64=res.slice(comma+1);"
            + "    var mime=blob.type||'application/octet-stream';"
            + "    if(window.AndroidBridge&&window.AndroidBridge.saveFile){"
            + "      window.AndroidBridge.saveFile(filename||'hrt-export.bin',mime,b64);"
            + "    }"
            + "  };"
            + "  reader.readAsDataURL(blob);"
            + "}"
            + "var origClick=HTMLAnchorElement.prototype.click;"
            + "HTMLAnchorElement.prototype.click=function(){"
            + "  try{"
            + "    var dl=this.getAttribute('download');"
            + "    var href=this.getAttribute('href')||this.href||'';"
            + "    if(dl!==null&&href.indexOf('blob:')===0){"
            + "      var b=blobs.get(href);"
            + "      if(b){sendBlob(b,dl||'hrt-export.bin');return;}"
            + "      fetch(href).then(function(r){return r.blob();}).then(function(fb){sendBlob(fb,dl||'hrt-export.bin');});"
            + "      return;"
            + "    }"
            + "    if(dl!==null&&href.indexOf('data:')===0){"
            + "      var comma=href.indexOf(',');"
            + "      if(comma>5){"
            + "        var meta=href.slice(5,comma);"
            + "        var isB64=meta.indexOf(';base64')>=0;"
            + "        var mime=meta.split(';')[0]||'application/octet-stream';"
            + "        var payload=href.slice(comma+1);"
            + "        var b64=isB64?payload:btoa(unescape(encodeURIComponent(decodeURIComponent(payload))));"
            + "        if(window.AndroidBridge&&window.AndroidBridge.saveFile){"
            + "          window.AndroidBridge.saveFile(dl||'hrt-export.bin',mime,b64);"
            + "          return;"
            + "        }"
            + "      }"
            + "    }"
            + "  }catch(e){}"
            + "  return origClick.apply(this,arguments);"
            + "};"
            + "function syncTheme(){"
            + "  try{"
            + "    var m=document.querySelector('meta[name=\"theme-color\"]');"
            + "    var c=m&&m.getAttribute('content');"
            + "    if(!c&&document.body)c=getComputedStyle(document.body).backgroundColor;"
            + "    if(c&&window.AndroidBridge&&window.AndroidBridge.setThemeColor){"
            + "      window.AndroidBridge.setThemeColor(c);"
            + "    }"
            + "  }catch(e){}"
            + "}"
            + "syncTheme();"
            + "var obs=new MutationObserver(syncTheme);"
            + "var head=document.head||document.documentElement;"
            + "if(head)obs.observe(head,{subtree:true,attributes:true,attributeFilter:['content','class'],childList:true});"
            + "obs.observe(document.documentElement,{attributes:true,attributeFilter:['class','data-theme']});"
            + "})();";

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        rootContainer = new FrameLayout(this);
        rootContainer.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));

        try {
            webView = new WebView(this);
        } catch (Throwable err) {
            Log.e(TAG, "Failed to initialize WebView", err);
            showStartupError("Unable to initialize Android System WebView.\n\n" + err);
            return;
        }
        webView.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT));
        webView.setOverScrollMode(View.OVER_SCROLL_IF_CONTENT_SCROLLS);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setSupportMultipleWindows(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);

        try {
            CookieManager cookieManager = CookieManager.getInstance();
            cookieManager.setAcceptCookie(true);
            cookieManager.setAcceptThirdPartyCookies(webView, true);
        } catch (Throwable err) {
            Log.w(TAG, "CookieManager setup failed", err);
        }

        webView.addJavascriptInterface(new AndroidBridge(), "AndroidBridge");
        webView.setWebViewClient(new LocalAppWebViewClient());
        webView.setWebChromeClient(new LocalAppWebChromeClient());
        webView.setDownloadListener(new FallbackDownloadListener());

        rootContainer.addView(webView);
        setContentView(rootContainer);

        boolean isNight = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
                == Configuration.UI_MODE_NIGHT_YES;
        applySystemBarColor(isNight ? Color.parseColor("#0F172A") : Color.WHITE);
        setupWindowInsets(rootContainer);
        setupBackNavigation();

        if (savedInstanceState == null || webView.restoreState(savedInstanceState) == null) {
            webView.loadUrl(APP_URL);
        }
    }

    private void showStartupError(String message) {
        ScrollView scroll = new ScrollView(this);
        TextView tv = new TextView(this);
        int pad = Math.round(20 * getResources().getDisplayMetrics().density);
        tv.setPadding(pad, pad, pad, pad);
        tv.setTextColor(Color.parseColor("#111827"));
        tv.setTextSize(15f);
        tv.setText(message);
        scroll.setBackgroundColor(Color.WHITE);
        scroll.addView(tv);
        setContentView(scroll);
    }

    private void setupWindowInsets(View target) {
        try {
            target.setOnApplyWindowInsetsListener((v, insets) -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    return Api30WindowHelper.applyInsets(v, insets);
                }
                @SuppressWarnings("deprecation")
                int left = insets.getSystemWindowInsetLeft();
                @SuppressWarnings("deprecation")
                int top = insets.getSystemWindowInsetTop();
                @SuppressWarnings("deprecation")
                int right = insets.getSystemWindowInsetRight();
                @SuppressWarnings("deprecation")
                int bottom = insets.getSystemWindowInsetBottom();
                v.setPadding(left, top, right, bottom);
                @SuppressWarnings("deprecation")
                WindowInsets consumed = insets.consumeSystemWindowInsets();
                return consumed;
            });
            target.requestApplyInsets();
        } catch (Throwable err) {
            Log.w(TAG, "setupWindowInsets failed", err);
        }
    }

    private void setupBackNavigation() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            try {
                backInvokedCallback = Api33BackHelper.register(this, this::handleBackAction);
            } catch (Throwable err) {
                Log.w(TAG, "setupBackNavigation failed", err);
            }
        }
    }

    private static final class Api30WindowHelper {
        static WindowInsets applyInsets(View v, WindowInsets insets) {
            Insets bars = insets.getInsets(
                    WindowInsets.Type.systemBars()
                            | WindowInsets.Type.displayCutout()
                            | WindowInsets.Type.ime());
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsets.CONSUMED;
        }

        static void setLightSystemBars(Window window, boolean lightBackground) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                controller.setSystemBarsAppearance(lightBackground ? mask : 0, mask);
            }
        }
    }

    private static final class Api29MediaHelper {
        static String writeDownload(ContentResolver resolver, String subdir, String filename, String mimeType, byte[] bytes)
                throws IOException {
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, filename);
            values.put(MediaStore.MediaColumns.MIME_TYPE, mimeType);
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + subdir);
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);

            Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) {
                throw new IOException("Unable to create MediaStore download entry");
            }
            try (OutputStream out = resolver.openOutputStream(uri)) {
                if (out == null) {
                    throw new IOException("Unable to open output stream");
                }
                out.write(bytes);
                out.flush();
            } catch (IOException ex) {
                resolver.delete(uri, null, null);
                throw ex;
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(uri, done, null, null);
            return "Downloads/" + subdir + "/" + filename;
        }
    }

    private static final class Api33BackHelper {
        static Object register(Activity activity, Runnable action) {
            OnBackInvokedCallback callback = action::run;
            activity.getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback);
            return callback;
        }

        static void unregister(Activity activity, Object token) {
            if (token instanceof OnBackInvokedCallback) {
                activity.getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback((OnBackInvokedCallback) token);
            }
        }
    }

    private void handleBackAction() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            finish();
        }
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) {
            webView.saveState(outState);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.onResume();
        }
    }

    @Override
    protected void onPause() {
        if (webView != null) {
            webView.onPause();
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && backInvokedCallback != null) {
            Api33BackHelper.unregister(this, backInvokedCallback);
            backInvokedCallback = null;
        }
        if (filePathCallback != null) {
            filePathCallback.onReceiveValue(null);
            filePathCallback = null;
        }
        if (webView != null) {
            webView.removeJavascriptInterface("AndroidBridge");
            rootContainer.removeView(webView);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST_CODE) {
            if (filePathCallback == null) {
                return;
            }
            Uri[] results = null;
            if (resultCode == Activity.RESULT_OK && data != null) {
                ClipData clipData = data.getClipData();
                if (clipData != null && clipData.getItemCount() > 0) {
                    List<Uri> uris = new ArrayList<>();
                    for (int i = 0; i < clipData.getItemCount(); i++) {
                        Uri u = clipData.getItemAt(i).getUri();
                        if (u != null) {
                            uris.add(u);
                        }
                    }
                    results = uris.toArray(new Uri[0]);
                } else if (data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    private void openExternalUrl(Uri uri) {
        if (uri == null) return;
        String scheme = uri.getScheme();
        if (scheme == null) return;
        String lower = scheme.toLowerCase(Locale.US);
        if (!lower.equals("http") && !lower.equals("https") && !lower.equals("mailto") && !lower.equals("tel")) {
            return;
        }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            startActivity(intent);
        } catch (Exception ignored) {
            Toast.makeText(this, "No app available to open link", Toast.LENGTH_SHORT).show();
        }
    }

    private void applySystemBarColor(int color) {
        try {
            if (rootContainer != null) {
                rootContainer.setBackgroundColor(color);
            }
            Window window = getWindow();
            if (window == null) return;

            double luminance = (0.299 * Color.red(color) + 0.587 * Color.green(color) + 0.114 * Color.blue(color)) / 255.0;
            boolean lightBackground = luminance > 0.5;

            if (Build.VERSION.SDK_INT < 35) {
                @SuppressWarnings("deprecation")
                int unused = color;
                window.setStatusBarColor(unused);
                window.setNavigationBarColor(unused);
            }

            // Ensure PhoneWindow.mDecor is installed before calling getInsetsController() (avoids NPE on API 30+).
            View decor = window.getDecorView();
            if (decor == null) return;

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Api30WindowHelper.setLightSystemBars(window, lightBackground);
            } else {
                @SuppressWarnings("deprecation")
                int flags = decor.getSystemUiVisibility();
                @SuppressWarnings("deprecation")
                int lightFlags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                if (lightBackground) {
                    flags |= lightFlags;
                } else {
                    flags &= ~lightFlags;
                }
                @SuppressWarnings("deprecation")
                int finalFlags = flags;
                decor.setSystemUiVisibility(finalFlags);
            }
        } catch (Throwable err) {
            Log.w(TAG, "applySystemBarColor failed", err);
        }
    }

    private static Integer parseCssColor(String raw) {
        if (raw == null) return null;
        String s = raw.trim();
        if (s.startsWith("#")) {
            try {
                if (s.length() == 4) {
                    char r = s.charAt(1), g = s.charAt(2), b = s.charAt(3);
                    s = "#" + r + r + g + g + b + b;
                }
                return Color.parseColor(s);
            } catch (IllegalArgumentException ignored) {
                return null;
            }
        }
        if (s.startsWith("rgb(") || s.startsWith("rgba(")) {
            int open = s.indexOf('(');
            int close = s.indexOf(')');
            if (open > 0 && close > open) {
                String[] parts = s.substring(open + 1, close).split(",");
                if (parts.length >= 3) {
                    try {
                        int r = Math.max(0, Math.min(255, Integer.parseInt(parts[0].trim())));
                        int g = Math.max(0, Math.min(255, Integer.parseInt(parts[1].trim())));
                        int b = Math.max(0, Math.min(255, Integer.parseInt(parts[2].trim())));
                        return Color.rgb(r, g, b);
                    } catch (NumberFormatException ignored) {
                        return null;
                    }
                }
            }
        }
        return null;
    }

    private final class AndroidBridge {
        @JavascriptInterface
        public void setThemeColor(String colorStr) {
            Integer parsed = parseCssColor(colorStr);
            if (parsed != null) {
                runOnUiThread(() -> {
                    if (!isFinishing() && !isDestroyed()) {
                        applySystemBarColor(parsed);
                    }
                });
            }
        }

        @JavascriptInterface
        public void saveFile(String rawFilename, String rawMimeType, String base64Data) {
            if (base64Data == null || base64Data.isEmpty()) return;
            final String filename = sanitizeFilename(rawFilename);
            final String mimeType = (rawMimeType == null || rawMimeType.trim().isEmpty())
                    ? guessMimeType(filename)
                    : rawMimeType.trim();

            new Thread(() -> {
                try {
                    byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                    if (bytes.length == 0 || bytes.length > MAX_EXPORT_BYTES) {
                        runOnUiThread(() -> Toast.makeText(
                                MainActivity.this,
                                "Export failed: invalid file size",
                                Toast.LENGTH_LONG).show());
                        return;
                    }
                    String savedLocation = writeDownloadFile(filename, mimeType, bytes);
                    runOnUiThread(() -> Toast.makeText(
                            MainActivity.this,
                            "Saved: " + savedLocation,
                            Toast.LENGTH_LONG).show());
                } catch (Exception e) {
                    runOnUiThread(() -> Toast.makeText(
                            MainActivity.this,
                            "Save failed: " + filename,
                            Toast.LENGTH_LONG).show());
                }
            }).start();
        }
    }

    private String writeDownloadFile(String filename, String mimeType, byte[] bytes) throws IOException {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            return Api29MediaHelper.writeDownload(getContentResolver(), DOWNLOAD_SUBDIR, filename, mimeType, bytes);
        } else {
            File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (dir == null) {
                dir = new File(getFilesDir(), "downloads");
            }
            if (!dir.exists() && !dir.mkdirs()) {
                throw new IOException("Unable to create downloads directory");
            }
            File outFile = new File(dir, filename);
            try (FileOutputStream fos = new FileOutputStream(outFile)) {
                fos.write(bytes);
                fos.flush();
            }
            return outFile.getName();
        }
    }

    private static String sanitizeFilename(String raw) {
        String name = (raw == null) ? "" : raw.trim();
        name = name.replaceAll("[\\\\/:*?\"<>|\\r\\n\\t]+", "_");
        while (name.startsWith(".")) {
            name = name.substring(1);
        }
        if (name.isEmpty()) {
            return "hrt-export.bin";
        }
        if (name.length() > 120) {
            name = name.substring(0, 120);
        }
        return name;
    }

    private final class FallbackDownloadListener implements DownloadListener {
        @Override
        public void onDownloadStart(String url, String userAgent, String contentDisposition,
                                    String mimetype, long contentLength) {
            if (url == null) return;
            if (url.startsWith("data:")) {
                int comma = url.indexOf(',');
                if (comma > 5) {
                    String meta = url.substring(5, comma);
                    boolean isBase64 = meta.contains(";base64");
                    String mime = meta.split(";")[0];
                    String payload = url.substring(comma + 1);
                    String b64 = isBase64
                            ? payload
                            : Base64.encodeToString(Uri.decode(payload).getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
                    String filename = URLUtil.guessFileName(url, contentDisposition, mime);
                    new AndroidBridge().saveFile(filename, mime, b64);
                }
                return;
            }
            openExternalUrl(Uri.parse(url));
        }
    }

    private final class LocalAppWebChromeClient extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                         FileChooserParams params) {
            if (filePathCallback != null) {
                filePathCallback.onReceiveValue(null);
            }
            filePathCallback = callback;

            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);

            String[] acceptTypes = params.getAcceptTypes();
            List<String> validMimes = new ArrayList<>();
            boolean wantsJson = false;
            if (acceptTypes != null) {
                for (String raw : acceptTypes) {
                    if (raw == null) continue;
                    for (String part : raw.split(",")) {
                        String t = part.trim();
                        if (t.isEmpty()) continue;
                        if (t.equalsIgnoreCase("application/json") || t.equalsIgnoreCase(".json")) {
                            wantsJson = true;
                        } else if (t.contains("/")) {
                            validMimes.add(t);
                        }
                    }
                }
            }

            // Many Android OEM file pickers grey out .json files when restricted to application/json.
            if (wantsJson || validMimes.isEmpty()) {
                intent.setType("*/*");
            } else if (validMimes.size() == 1) {
                intent.setType(validMimes.get(0));
            } else {
                intent.setType("*/*");
                intent.putExtra(Intent.EXTRA_MIME_TYPES, validMimes.toArray(new String[0]));
            }

            if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            }

            try {
                startActivityForResult(Intent.createChooser(intent, "Select file"), FILE_CHOOSER_REQUEST_CODE);
            } catch (Exception e) {
                filePathCallback = null;
                Toast.makeText(MainActivity.this, "Cannot open file picker", Toast.LENGTH_SHORT).show();
                return false;
            }
            return true;
        }

        @Override
        public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
            WebView tempView = new WebView(MainActivity.this);
            tempView.setWebViewClient(new WebViewClient() {
                @Override
                public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                    openExternalUrl(request.getUrl());
                    v.destroy();
                    return true;
                }
            });
            WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
            transport.setWebView(tempView);
            resultMsg.sendToTarget();
            return true;
        }
    }

    private final class LocalAppWebViewClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (uri == null) return false;
            if (APP_HOST.equalsIgnoreCase(uri.getHost())) {
                return false;
            }
            openExternalUrl(uri);
            return true;
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            super.onPageFinished(view, url);
            if (url != null && url.startsWith(APP_ORIGIN)) {
                view.evaluateJavascript(BRIDGE_INJECT_JS, null);
            }
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (uri == null || !"https".equalsIgnoreCase(uri.getScheme())
                    || !APP_HOST.equalsIgnoreCase(uri.getHost())) {
                return super.shouldInterceptRequest(view, request);
            }

            String rawPath = uri.getPath();
            String relPath = (rawPath == null || rawPath.isEmpty() || "/".equals(rawPath))
                    ? "index.html"
                    : (rawPath.startsWith("/") ? rawPath.substring(1) : rawPath);

            if (relPath.contains("..") || relPath.contains("\\")) {
                return plainResponse(403, "Forbidden", "Forbidden");
            }

            // Disable PWA service worker inside bundled APK so app updates always serve fresh local assets.
            if (relPath.equals("sw.js") || relPath.startsWith("workbox-")) {
                return plainResponse(404, "Not Found", "Service worker disabled in APK");
            }

            AssetManager assets = getAssets();
            WebResourceResponse exact = openAssetResponse(assets, relPath);
            if (exact != null) {
                return exact;
            }

            if (request.isForMainFrame() && !relPath.startsWith("api/") && !relPath.startsWith("assets/")) {
                WebResourceResponse fallback = openAssetResponse(assets, "index.html");
                if (fallback != null) {
                    return fallback;
                }
            }

            return plainResponse(404, "Not Found", "Not Found");
        }
    }

    private WebResourceResponse openAssetResponse(AssetManager assets, String relPath) {
        String assetPath = ASSET_PREFIX + "/" + relPath;
        try {
            InputStream stream = assets.open(assetPath);
            String mime = guessMimeType(relPath);
            String encoding = isTextMime(mime) ? "UTF-8" : null;
            Map<String, String> headers = new HashMap<>();
            headers.put("Cache-Control", relPath.startsWith("assets/")
                    ? "public, max-age=31536000, immutable"
                    : "no-cache");
            return new WebResourceResponse(mime, encoding, 200, "OK", headers, stream);
        } catch (IOException ex) {
            Log.w("OyamaWeb", "openAsset failed for " + assetPath + ": " + ex);
            return null;
        }
    }

    private static WebResourceResponse plainResponse(int status, String reason, String body) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        return new WebResourceResponse(
                "text/plain",
                "UTF-8",
                status,
                reason,
                headers,
                new ByteArrayInputStream(body.getBytes(StandardCharsets.UTF_8)));
    }

    private static boolean isTextMime(String mime) {
        return mime.startsWith("text/")
                || mime.equals("application/javascript")
                || mime.equals("application/json")
                || mime.equals("application/manifest+json")
                || mime.equals("image/svg+xml");
    }

    private static String guessMimeType(String path) {
        String lower = path.toLowerCase(Locale.US);
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".webmanifest")) return "application/manifest+json";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".ico")) return "image/x-icon";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".woff")) return "font/woff";
        if (lower.endsWith(".ttf")) return "font/ttf";
        if (lower.endsWith(".wasm")) return "application/wasm";
        if (lower.endsWith(".txt")) return "text/plain";
        if (lower.endsWith(".csv")) return "text/csv";
        if (lower.endsWith(".pdf")) return "application/pdf";
        return "application/octet-stream";
    }
}
