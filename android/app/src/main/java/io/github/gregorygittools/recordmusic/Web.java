package io.github.gregorygittools.recordmusic;

import android.annotation.SuppressLint;
import android.content.Context;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.webkit.WebViewAssetLoader;

/**
 * Окно-страница из www (assets): адрес https://appassets.androidplatform.net/assets/… — настоящий https,
 * поэтому работают модули, воркер переводчика, Cache Storage и запросы к LRCLIB
 */
final class Web {
    static final String BASE = "https://appassets.androidplatform.net/assets/";

    @SuppressLint({"SetJavaScriptEnabled", "JavascriptInterface"})
    static WebView make(Context ctx, String page, Bridge bridge) {
        WebView w = new WebView(ctx);
        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(ctx))
                .build();
        w.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                return loader.shouldInterceptRequest(r.getUrl());
            }
        });
        w.addJavascriptInterface(bridge, "RM");
        Hub.get(ctx).attach(w);
        w.loadUrl(BASE + page);
        return w;
    }

    static void drop(WebView w) {
        Hub.get(w.getContext()).detach(w);
        w.destroy();
    }
}
