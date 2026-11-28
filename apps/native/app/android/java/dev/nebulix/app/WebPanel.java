// "Web" mode of the Nebulix launcher on Android: the exact website in the system WebView, inside the app.
// The app's window belongs to NativeActivity, which takes all of its input for the Rust/Slint UI, so the WebView
// lives in a full-screen Dialog (its own window, its own touch and keyboard input) with a small native bar on top:
// back, the title and "Native app" (closes the website and shows the native app again).
// Called from Rust through JNI (apps/native/app/src/web.rs); compiled to classes.dex by packaging/android/add-dex.sh.
package dev.nebulix.app;

import android.app.Activity;
import android.app.Dialog;
import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Environment;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.URLUtil;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

public final class WebPanel {
    private static Dialog dialog;
    private static WebView view;
    private static String origin = "";

    private WebPanel() {}

    static String originOf(String u) {
        try { Uri x = Uri.parse(u); return (x.getScheme() + "://" + x.getAuthority()).toLowerCase(); } catch (Exception e) { return ""; }
    }

    public static void show(final Activity a, final String url, final String ua, final String nativeLabel, final boolean dark) {
        a.runOnUiThread(new Runnable() { public void run() { open(a, url, ua, nativeLabel, dark); } });
    }

    private static void open(final Activity a, String url, String ua, String nativeLabel, boolean dark) {
        origin = originOf(url);
        if (dialog != null && view != null) { view.loadUrl(url); dialog.show(); return; }
        final int bg = dark ? Color.rgb(14, 15, 23) : Color.rgb(244, 245, 251);
        final int panel = dark ? Color.rgb(23, 25, 39) : Color.WHITE;
        final int text = dark ? Color.rgb(238, 240, 255) : Color.rgb(20, 22, 37);
        final float dp = a.getResources().getDisplayMetrics().density;

        Dialog d = new Dialog(a, android.R.style.Theme_DeviceDefault_NoActionBar);
        d.requestWindowFeature(Window.FEATURE_NO_TITLE);
        LinearLayout root = new LinearLayout(a);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(bg);

        LinearLayout bar = new LinearLayout(a);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundColor(panel);
        bar.setPadding((int) (6 * dp), 0, (int) (6 * dp), 0);
        Button back = new Button(a);
        back.setText("←");
        back.setTextColor(text);
        back.setBackgroundColor(Color.TRANSPARENT);
        back.setTextSize(20);
        back.setOnClickListener(new View.OnClickListener() { public void onClick(View v) { if (view != null && view.canGoBack()) view.goBack(); } });
        TextView title = new TextView(a);
        title.setText("Nebulix");
        title.setTextColor(text);
        title.setTextSize(16);
        title.setSingleLine(true);
        Button nat = new Button(a);
        nat.setText(nativeLabel);
        nat.setAllCaps(false);
        nat.setTextColor(Color.WHITE);
        nat.setBackgroundColor(Color.rgb(124, 92, 255));
        nat.setOnClickListener(new View.OnClickListener() { public void onClick(View v) { hideNow(); } });
        bar.addView(back, new LinearLayout.LayoutParams((int) (48 * dp), (int) (48 * dp)));
        bar.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        bar.addView(nat, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, (int) (40 * dp)));
        root.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, (int) (56 * dp)));

        final WebView w = new WebView(a);
        w.setBackgroundColor(bg);
        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportMultipleWindows(false);
        s.setUserAgentString(ua);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(w, true);
        w.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                String u = r.getUrl().toString();
                if (!r.isForMainFrame() || originOf(u).equals(origin)) return false;
                // other sites open in the system browser, like links in an app
                try { a.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(u))); } catch (Exception e) { return false; }
                return true;
            }
        });
        w.setWebChromeClient(new WebChromeClient() {
            @Override public void onReceivedTitle(WebView v, String t) { if (t != null && t.length() > 0) title.setText(t); }
            @Override public void onPermissionRequest(PermissionRequest r) {
                // camera / microphone for calls and voice rooms: only for the Nebulix site itself
                if (originOf(r.getOrigin().toString()).equals(origin)) r.grant(r.getResources()); else r.deny();
            }
        });
        w.setDownloadListener((u, userAgent, disposition, mime, length) -> {
            try {
                DownloadManager.Request q = new DownloadManager.Request(Uri.parse(u));
                q.setMimeType(mime);
                q.addRequestHeader("Cookie", CookieManager.getInstance().getCookie(u));
                q.addRequestHeader("User-Agent", userAgent);
                q.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                q.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, URLUtil.guessFileName(u, disposition, mime));
                ((DownloadManager) a.getSystemService(Context.DOWNLOAD_SERVICE)).enqueue(q);
            } catch (Exception e) {
                try { a.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(u))); } catch (Exception ignored) {}
            }
        });
        root.addView(w, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        d.setContentView(root);
        d.setOnKeyListener((di, code, ev) -> {
            if (code != KeyEvent.KEYCODE_BACK || ev.getAction() != KeyEvent.ACTION_UP) return code == KeyEvent.KEYCODE_BACK;
            if (view != null && view.canGoBack()) view.goBack(); else hideNow();
            return true;
        });
        Window win = d.getWindow();
        if (win != null) { win.setLayout(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT); win.setStatusBarColor(panel); }
        dialog = d;
        view = w;
        w.loadUrl(url);
        d.show();
    }

    private static void hideNow() {
        if (dialog != null) dialog.dismiss();
        if (view != null) { view.stopLoading(); view.destroy(); }
        dialog = null;
        view = null;
    }

    public static void hide(Activity a) { a.runOnUiThread(new Runnable() { public void run() { hideNow(); } }); }
    public static void back(Activity a) { a.runOnUiThread(new Runnable() { public void run() { if (view != null && view.canGoBack()) view.goBack(); } }); }
    public static boolean isOpen() { return dialog != null; }
}
