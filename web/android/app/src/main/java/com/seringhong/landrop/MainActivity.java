package com.seringhong.landrop;

import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Capacitor 7 requires registering custom local plugins before super.onCreate()
        registerPlugin(LanDropNativePlugin.class);
        super.onCreate(savedInstanceState);

        applyDefaultSystemBars();
        configureWebView();
        configurePredictiveBack();
    }

    @SuppressWarnings("deprecation")
    private void applyDefaultSystemBars() {
        // 让系统原生处理状态栏/导航栏安全区，避免手动监听 IME insets 导致 WebView 反复重排卡死
        WindowCompat.setDecorFitsSystemWindows(getWindow(), true);

        boolean isNight =
            (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES;
        int barColor = isNight ? Color.parseColor("#0F172A") : Color.WHITE;
        getWindow().setStatusBarColor(barColor);
        getWindow().setNavigationBarColor(barColor);

        WindowInsetsControllerCompat controller =
            WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (controller != null) {
            controller.setAppearanceLightStatusBars(!isNight);
            controller.setAppearanceLightNavigationBars(!isNight);
        }
    }

    private void configureWebView() {
        if (getBridge() == null) {
            return;
        }
        WebView webView = getBridge().getWebView();
        if (webView != null) {
            webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        }
        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                runOnUiThread(() -> {
                    if (!isFinishing() && !isDestroyed()) {
                        recreate();
                    }
                });
                return true;
            }
        });
    }

    private void configurePredictiveBack() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (!LanDropNativePlugin.dispatchBackPressed(MainActivity.this)) {
                    moveTaskToBack(true);
                }
            }
        });
    }
}
