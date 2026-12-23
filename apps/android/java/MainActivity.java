package com.smartinnovate.gatepass;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.PermissionRequest;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.LinkedHashSet;
import java.util.Set;

/** The Android app: one window that shows the web app of this system. It stores no records itself. */
public class MainActivity extends Activity {
    private static final Uri HOME = Uri.parse(Server.ADDRESS);
    private static final int CAMERA_FOR_PAGE = 1, CAMERA_FOR_PHOTO = 2, FILES = 3, CHOOSE = 4, PHOTO = 5;
    /**
     * A web view can neither save files that the page makes itself nor print, so these two go to Android.
     * It runs from here, not from the page, so the page's strict content policy stays as it is.
     */
    private static final String HELP = "(function(){if(window.gpmsApp)return;window.gpmsApp=1;var made={},make=URL.createObjectURL,end=URL.revokeObjectURL,press=HTMLAnchorElement.prototype.click;"
        + "URL.createObjectURL=function(b){var u=make.call(URL,b);made[u]=b;return u};"
        + "URL.revokeObjectURL=function(u){delete made[u];end.call(URL,u)};"
        + "HTMLAnchorElement.prototype.click=function(){var b=this.download&&made[this.href];if(!b)return press.call(this);var n=this.download,r=new FileReader();"
        + "r.onload=function(){GatePassAndroid.save(n,b.type||'',String(r.result).split(',')[1]||'')};r.readAsDataURL(b)};"
        + "window.print=function(){GatePassAndroid.print()}})()";

    private WebView web;
    private View problem;
    private boolean failed;
    private PermissionRequest asking;
    private ValueCallback<Uri[]> choosing;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.main);
        web = findViewById(R.id.web);
        problem = findViewById(R.id.problem);
        findViewById(R.id.again).setOnClickListener(v -> { failed = false; if (web.getUrl() == null) web.loadUrl(Server.ADDRESS); else web.reload(); });
        // Android 15 draws apps behind the system bars. Keep the page clear of them and of the keyboard.
        if (Build.VERSION.SDK_INT >= 35) findViewById(R.id.root).setOnApplyWindowInsetsListener((v, all) -> {
            Insets i = all.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            v.setPadding(i.left, i.top, i.right, i.bottom);
            return WindowInsets.CONSUMED;
        });

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false); // the camera picture on the gate screen
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setUserAgentString(s.getUserAgentString() + " GatePassAndroid/" + Server.VERSION);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        // Only pages of this system are ever shown here, see shouldOverrideUrlLoading.
        web.addJavascriptInterface(new Bridge(), "GatePassAndroid");
        web.setWebViewClient(new Pages());
        web.setWebChromeClient(new Chrome());
        web.setDownloadListener((url, agent, disposition, type, size) -> { if (ours(Uri.parse(url))) fetch(url, disposition, type, web.getSettings().getUserAgentString()); });
        if (state == null || web.restoreState(state) == null) web.loadUrl(Server.ADDRESS);
    }
    @Override protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); web.saveState(out); }
    @Override protected void onPause() { super.onPause(); CookieManager.getInstance().flush(); }
    @Override protected void onDestroy() { super.onDestroy(); web.destroy(); }
    @Override public void onBackPressed() { if (web.canGoBack()) web.goBack(); else moveTaskToBack(true); }

    private static boolean ours(Uri u) { return HOME.getScheme().equals(u.getScheme()) && HOME.getEncodedAuthority().equals(u.getEncodedAuthority()); }
    private void tell(String text) { runOnUiThread(() -> Toast.makeText(this, text, Toast.LENGTH_LONG).show()); }
    private boolean allowed(String permission) { return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED; }

    private class Pages extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            // New versions of this app are installed by the phone's browser.
            if (ours(u) && !String.valueOf(u.getPath()).startsWith("/downloads/")) return false;
            String scheme = String.valueOf(u.getScheme());
            if (scheme.equals("https") || scheme.equals("http") || scheme.equals("mailto") || scheme.equals("tel"))
                try { startActivity(new Intent(scheme.equals("tel") ? Intent.ACTION_DIAL : Intent.ACTION_VIEW, u)); } catch (ActivityNotFoundException e) { tell(getString(R.string.no_app)); }
            return true;
        }
        @Override public void onPageCommitVisible(WebView v, String url) { v.evaluateJavascript(HELP, null); }
        @Override public void onPageFinished(WebView v, String url) {
            v.evaluateJavascript(HELP, null);
            problem.setVisibility(failed ? View.VISIBLE : View.GONE);
        }
        @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) { if (r.isForMainFrame()) { failed = true; problem.setVisibility(View.VISIBLE); } }
        @Override public void onReceivedSslError(WebView v, android.webkit.SslErrorHandler h, android.net.http.SslError e) { h.cancel(); failed = true; problem.setVisibility(View.VISIBLE); }
    }

    private class Chrome extends WebChromeClient {
        @Override public void onPermissionRequest(PermissionRequest r) {
            boolean camera = r.getResources().length == 1 && PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r.getResources()[0]);
            if (!camera || !ours(r.getOrigin().buildUpon().path("").build())) { r.deny(); return; }
            if (allowed(Manifest.permission.CAMERA)) { r.grant(r.getResources()); return; }
            asking = r;
            requestPermissions(new String[] { Manifest.permission.CAMERA }, CAMERA_FOR_PAGE);
        }
        @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> done, FileChooserParams p) {
            if (choosing != null) choosing.onReceiveValue(null);
            choosing = done;
            if (p.isCaptureEnabled()) {
                if (allowed(Manifest.permission.CAMERA)) photo(); else requestPermissions(new String[] { Manifest.permission.CAMERA }, CAMERA_FOR_PHOTO);
                return true;
            }
            Set<String> types = new LinkedHashSet<>();
            for (String list : p.getAcceptTypes()) for (String x : list.split(",")) {
                x = x.trim();
                String type = x.startsWith(".") ? MimeTypeMap.getSingleton().getMimeTypeFromExtension(x.substring(1)) : x;
                if (type != null && !type.isEmpty()) types.add(type);
                if (x.equals(".csv")) { types.add("text/csv"); types.add("text/comma-separated-values"); types.add("text/plain"); }
            }
            Intent i = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType(types.size() == 1 ? types.iterator().next() : "*/*");
            if (types.size() > 1) i.putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0]));
            i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, p.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
            open(i, CHOOSE);
            return true;
        }
    }
    private void open(Intent i, int code) { try { startActivityForResult(i, code); } catch (ActivityNotFoundException e) { chosen(null); tell(getString(R.string.no_app)); } }
    private void photo() {
        File f = PhotoFile.file(this);
        try { new FileOutputStream(f).close(); } catch (IOException e) { chosen(null); return; }
        open(new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, PhotoFile.ADDRESS)
            .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION), PHOTO);
    }
    private void chosen(Uri[] files) { if (choosing != null) choosing.onReceiveValue(files); choosing = null; }

    @Override public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        boolean yes = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
        if (code == CAMERA_FOR_PAGE && asking != null) { if (yes) asking.grant(asking.getResources()); else asking.deny(); asking = null; }
        if (code == CAMERA_FOR_PHOTO) { if (yes) photo(); else chosen(null); }
    }
    @Override protected void onActivityResult(int code, int result, Intent data) {
        if (code == PHOTO) chosen(result == RESULT_OK && PhotoFile.file(this).length() > 0 ? new Uri[] { PhotoFile.ADDRESS } : null);
        if (code != CHOOSE) return;
        if (result != RESULT_OK || data == null) { chosen(null); return; }
        if (data.getClipData() == null) { chosen(data.getData() == null ? null : new Uri[] { data.getData() }); return; }
        Uri[] files = new Uri[data.getClipData().getItemCount()];
        for (int i = 0; i < files.length; i++) files[i] = data.getClipData().getItemAt(i).getUri();
        chosen(files);
    }

    /** What the page may ask of the phone: save a file it made, and print itself. */
    private class Bridge {
        @JavascriptInterface public void save(String name, String type, String base64) { store(name, type, new ByteArrayInputStream(Base64.decode(base64, Base64.DEFAULT))); }
        @JavascriptInterface public void print() {
            runOnUiThread(() -> ((PrintManager) getSystemService(PRINT_SERVICE)).print("Gate Pass", web.createPrintDocumentAdapter("Gate Pass"), new PrintAttributes.Builder().build()));
        }
    }
    /** A document the web view cannot show, such as a PDF. The session cookie goes only to our own server. */
    private void fetch(String url, String disposition, String type, String agent) {
        String cookie = CookieManager.getInstance().getCookie(url), name = URLUtil.guessFileName(url, disposition, type);
        new Thread(() -> {
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setInstanceFollowRedirects(false);
                c.setConnectTimeout(15000); c.setReadTimeout(60000);
                c.setRequestProperty("User-Agent", agent);
                if (cookie != null) c.setRequestProperty("Cookie", cookie);
                if (c.getResponseCode() != 200) throw new IOException();
                try (InputStream in = c.getInputStream()) { store(name, type, in); }
            } catch (IOException e) { tell(getString(R.string.not_saved)); } finally { if (c != null) c.disconnect(); }
        }).start();
    }
    private void store(String wanted, String type, InputStream in) {
        String name = wanted.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_");
        int dot = name.lastIndexOf('.');
        String known = dot < 0 ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substring(dot + 1).toLowerCase(java.util.Locale.ROOT));
        String mime = known != null ? known : type == null || type.isEmpty() ? "application/octet-stream" : type.split(";")[0];
        try {
            if (Build.VERSION.SDK_INT < 29) {
                if (!allowed(Manifest.permission.WRITE_EXTERNAL_STORAGE)) {
                    runOnUiThread(() -> requestPermissions(new String[] { Manifest.permission.WRITE_EXTERNAL_STORAGE }, FILES));
                    tell(getString(R.string.allow_and_repeat));
                    return;
                }
                File folder = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), f = new File(folder, name);
                folder.mkdirs();
                for (int n = 1; f.exists(); n++) f = new File(folder, dot < 0 ? name + " (" + n + ")" : name.substring(0, dot) + " (" + n + ")" + name.substring(dot));
                try (OutputStream out = new FileOutputStream(f)) { copy(in, out); }
                tell(getString(R.string.saved, f.getName()));
                return;
            }
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            Uri u = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            if (u == null) throw new IOException();
            try (OutputStream out = getContentResolver().openOutputStream(u)) { copy(in, out); } catch (IOException e) { getContentResolver().delete(u, null, null); throw e; }
            tell(getString(R.string.saved, name));
            runOnUiThread(() -> { try { startActivity(new Intent(Intent.ACTION_VIEW).setDataAndType(u, mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)); } catch (ActivityNotFoundException e) { /* the message above says where it is */ } });
        } catch (IOException | RuntimeException e) { tell(getString(R.string.not_saved)); }
    }
    private static void copy(InputStream in, OutputStream out) throws IOException { byte[] b = new byte[16384]; for (int n; (n = in.read(b)) > 0; ) out.write(b, 0, n); }
}
