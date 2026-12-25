package cv.synchat.app;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Display;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

/**
 * SYNC Android entry activity.
 * - Requests up to 144Hz (or highest supported display mode: 60/90/120/144Hz+) and re-applies on focus/resume.
 * - Enables hardware-accelerated WebView compositing and persistent caching.
 * - Renders an instant native pure-black AMOLED splash with official SYNC icon that fades out cleanly.
 * - Registers dedicated notification channels for Messages, Mentions, and Incoming Voice Calls.
 */
public class MainActivity extends BridgeActivity {
    public static final String CHANNEL_MESSAGES = "sync_messages";
    public static final String CHANNEL_MENTIONS = "sync_mentions";
    public static final String CHANNEL_CALLS = "sync_calls";
    private static final long SPLASH_SAFETY_TIMEOUT_MS = 9000L;

    private View splashOverlay;
    private boolean splashDismissed = false;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        enableHighRefreshRate();
        createNotificationChannels();
        configureWebViewPerformance();
        attachNativeSplashOverlay();
    }

    @Override
    public void onResume() {
        super.onResume();
        enableHighRefreshRate();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            enableHighRefreshRate();
        }
    }

    private void enableHighRefreshRate() {
        Window window = getWindow();
        if (window == null) {
            return;
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED);
        window.setStatusBarColor(Color.BLACK);
        window.setNavigationBarColor(Color.BLACK);

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            return;
        }
        Display display = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
            ? getDisplay()
            : getWindowManager().getDefaultDisplay();
        if (display == null) {
            return;
        }
        Display.Mode[] modes = display.getSupportedModes();
        Display.Mode current = display.getMode();
        Display.Mode best = current;
        for (Display.Mode mode : modes) {
            if (mode.getPhysicalWidth() == current.getPhysicalWidth()
                && mode.getPhysicalHeight() == current.getPhysicalHeight()
                && mode.getRefreshRate() > best.getRefreshRate()) {
                best = mode;
            }
        }
        float desiredRate = best.getRefreshRate();
        WindowManager.LayoutParams params = window.getAttributes();
        params.preferredDisplayModeId = best.getModeId();
        params.preferredRefreshRate = desiredRate;
        window.setAttributes(params);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && getBridge() != null && getBridge().getWebView() != null) {
            View decor = window.getDecorView();
            if (decor != null) {
                decor.post(() -> {
                    try {
                        WebView wv = getBridge().getWebView();
                        if (wv != null && wv.getDisplay() != null) {
                            wv.setLayerType(View.LAYER_TYPE_HARDWARE, null);
                        }
                    } catch (Throwable ignored) {
                    }
                });
            }
        }
    }

    private void configureWebViewPerformance() {
        Bridge bridge = getBridge();
        if (bridge == null) {
            return;
        }
        WebView webView = bridge.getWebView();
        if (webView == null) {
            return;
        }
        webView.setBackgroundColor(Color.BLACK);
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);

        WebSettings settings = webView.getSettings();
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setOffscreenPreRaster(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            settings.setSafeBrowsingEnabled(true);
        }

        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public void onPageCommitVisible(WebView view, String url) {
                super.onPageCommitVisible(view, url);
                mainHandler.postDelayed(MainActivity.this::dismissSplash, 220L);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                mainHandler.postDelayed(MainActivity.this::dismissSplash, 120L);
            }
        });
    }

    private void attachNativeSplashOverlay() {
        ViewGroup root = findViewById(android.R.id.content);
        if (root == null) {
            return;
        }

        FrameLayout overlay = new FrameLayout(this);
        overlay.setBackgroundColor(Color.parseColor("#050507"));
        overlay.setClickable(true);
        overlay.setFocusable(true);

        LinearLayout stack = new LinearLayout(this);
        stack.setOrientation(LinearLayout.VERTICAL);
        stack.setGravity(Gravity.CENTER);

        int logoBox = dp(92);
        FrameLayout logoFrame = new FrameLayout(this);
        GradientDrawable frameBg = new GradientDrawable();
        frameBg.setColor(Color.BLACK);
        frameBg.setCornerRadius(dp(24));
        frameBg.setStroke(dp(2), Color.parseColor("#FFE600"));
        logoFrame.setBackground(frameBg);
        logoFrame.setPadding(dp(12), dp(12), dp(12), dp(12));

        ImageView logo = new ImageView(this);
        logo.setImageResource(R.mipmap.ic_launcher);
        logo.setScaleType(ImageView.ScaleType.FIT_CENTER);
        logoFrame.addView(logo, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));

        TextView title = new TextView(this);
        title.setText("SYNC");
        title.setTextColor(Color.WHITE);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 26);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setLetterSpacing(0.22f);
        title.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams titleParams = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        titleParams.topMargin = dp(20);

        TextView subtitle = new TextView(this);
        subtitle.setText("Connecting to SYNC…");
        subtitle.setTextColor(Color.parseColor("#A1A1AA"));
        subtitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        subtitle.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams subParams = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        subParams.topMargin = dp(8);

        ProgressBar spinner = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        spinner.setIndeterminate(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            spinner.setIndeterminateTintList(android.content.res.ColorStateList.valueOf(Color.parseColor("#FFE600")));
        }
        LinearLayout.LayoutParams barParams = new LinearLayout.LayoutParams(dp(160), dp(6));
        barParams.topMargin = dp(22);

        stack.addView(logoFrame, new LinearLayout.LayoutParams(logoBox, logoBox));
        stack.addView(title, titleParams);
        stack.addView(subtitle, subParams);
        stack.addView(spinner, barParams);

        FrameLayout.LayoutParams stackParams = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
            Gravity.CENTER
        );
        overlay.addView(stack, stackParams);

        root.addView(overlay, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));
        splashOverlay = overlay;

        mainHandler.postDelayed(this::dismissSplash, SPLASH_SAFETY_TIMEOUT_MS);
    }

    private void dismissSplash() {
        if (splashDismissed || splashOverlay == null) {
            return;
        }
        splashDismissed = true;
        final View overlay = splashOverlay;
        overlay.animate()
            .alpha(0f)
            .setDuration(220L)
            .setListener(new AnimatorListenerAdapter() {
                @Override
                public void onAnimationEnd(Animator animation) {
                    ViewGroup parent = (ViewGroup) overlay.getParent();
                    if (parent != null) {
                        parent.removeView(overlay);
                    }
                    splashOverlay = null;
                }
            })
            .start();
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value,
            getResources().getDisplayMetrics()
        ));
    }

    @Override
    public void onDestroy() {
        mainHandler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }

    private void createNotificationChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null) {
            return;
        }

        NotificationChannel messages = new NotificationChannel(
            CHANNEL_MESSAGES,
            "Direct Messages & Chat",
            NotificationManager.IMPORTANCE_DEFAULT
        );
        messages.setDescription("New direct messages and channel updates");

        NotificationChannel mentions = new NotificationChannel(
            CHANNEL_MENTIONS,
            "Mentions & Friend Requests",
            NotificationManager.IMPORTANCE_HIGH
        );
        mentions.setDescription("Direct mentions, replies, and friend requests");

        NotificationChannel calls = new NotificationChannel(
            CHANNEL_CALLS,
            "Incoming Voice Calls",
            NotificationManager.IMPORTANCE_HIGH
        );
        calls.setDescription("Incoming voice and group call alerts");
        calls.enableVibration(true);
        calls.setLockscreenVisibility(android.app.Notification.VISIBILITY_PUBLIC);
        calls.setSound(
            RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
            new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
        );

        manager.createNotificationChannel(messages);
        manager.createNotificationChannel(mentions);
        manager.createNotificationChannel(calls);
    }
}
