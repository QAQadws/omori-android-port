package local.omori.port;

import android.app.Activity;
import android.content.pm.ApplicationInfo;
import android.graphics.Color;
import android.media.AudioManager;
import android.os.Bundle;
import android.util.Log;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONException;

import java.io.IOException;

public final class MainActivity extends Activity {
    private WebView game;
    private GameWebClient client;
    private GameControllerInput controllers;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setVolumeControlStream(AudioManager.STREAM_MUSIC);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        fullscreen();
        try {
            GameFiles files = new GameFiles(this, () -> runOnUiThread(this::finish));
            client = new GameWebClient(this, files, () -> {
                if (controllers != null) controllers.resend();
            }, view -> showRecovery(view, "en".equals(files.gameLanguage())));
            boolean debug = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
            WebView.setWebContentsDebuggingEnabled(debug);
            game = new WebView(this);
            controllers = new GameControllerInput(game);
            game.setBackgroundColor(Color.BLACK);
            game.setHorizontalScrollBarEnabled(false);
            game.setVerticalScrollBarEnabled(false);
            game.setOverScrollMode(View.OVER_SCROLL_NEVER);
            WebSettings settings = game.getSettings();
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setAllowFileAccess(false);
            settings.setAllowContentAccess(false);
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            settings.setSupportZoom(false);
            settings.setTextZoom(100);
            game.setWebViewClient(client);
            game.setWebChromeClient(new WebChromeClient() {
                @Override
                public boolean onConsoleMessage(ConsoleMessage message) {
                    String line = message.sourceId() + ":" + message.lineNumber() + " " + message.message();
                    if (message.messageLevel() == ConsoleMessage.MessageLevel.ERROR) Log.e("OmoriGame", line);
                    else if (message.messageLevel() == ConsoleMessage.MessageLevel.WARNING) Log.w("OmoriGame", line);
                    else if (debug) Log.d("OmoriGame", line);
                    return true;
                }
            });
            game.addJavascriptInterface(files, "OmoriHost");
            setContentView(game);
            game.requestFocus();
            game.loadUrl(GameWebClient.ENTRY);
        } catch (IOException | JSONException error) {
            Log.e("OmoriGame", "Unable to open game assets", error);
            TextView errorView = new TextView(this);
            errorView.setText("无法读取游戏资源，请重新安装完整的 OMORI APK。");
            errorView.setTextColor(Color.WHITE);
            errorView.setGravity(Gravity.CENTER);
            setContentView(errorView);
        }
    }

    private void showRecovery(WebView closed, boolean english) {
        if (closed != game) return;
        releaseGame();
        if (isFinishing() || isDestroyed()) return;
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setGravity(Gravity.CENTER);
        panel.setBackgroundColor(Color.BLACK);
        TextView message = new TextView(this);
        message.setGravity(Gravity.CENTER);
        message.setTextColor(Color.WHITE);
        message.setText(english ? "The game screen closed. You can load your last save from the title."
                : "游戏画面已关闭。回到标题后可以读取上次的存档。");
        panel.addView(message);
        Button restart = new Button(this);
        restart.setText(english ? "Return to title" : "返回标题");
        restart.setOnClickListener(view -> recreate());
        restart.setOnKeyListener((view, code, event) -> {
            if (code != KeyEvent.KEYCODE_BUTTON_A && code != KeyEvent.KEYCODE_BUTTON_1) return false;
            if (event.getAction() == KeyEvent.ACTION_UP && !event.isCanceled()) view.performClick();
            return true;
        });
        panel.addView(restart, ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        setContentView(panel);
        restart.setFocusableInTouchMode(true);
        restart.requestFocus();
    }

    private void fullscreen() {
        Window window = getWindow();
        window.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) fullscreen();
        else if (controllers != null) controllers.clear();
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (controllers != null && controllers.key(event)) return true;
        return super.dispatchKeyEvent(event);
    }

    @Override
    public boolean dispatchGenericMotionEvent(MotionEvent event) {
        if (controllers != null && controllers.motion(event)) return true;
        return super.dispatchGenericMotionEvent(event);
    }

    @Override
    public void onBackPressed() {
        if (game == null) super.onBackPressed();
        else game.evaluateJavascript("window.dispatchEvent(new Event('omori-back'))", null);
    }

    @Override
    protected void onPause() {
        if (controllers != null) controllers.clear();
        if (game != null) {
            game.evaluateJavascript("if (window.WebAudio && WebAudio._context"
                    + " && WebAudio._context.state === 'running') WebAudio._context.suspend();", null);
            game.onPause();
        }
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (game != null) game.onResume();
    }

    private void releaseGame() {
        if (controllers != null) {
            controllers.close();
            controllers = null;
        }
        if (game != null) {
            ViewGroup parent = (ViewGroup) game.getParent();
            if (parent != null) parent.removeView(game);
            game.destroy();
            game = null;
        }
    }

    @Override
    protected void onDestroy() {
        releaseGame();
        if (client != null) {
            try { client.close(); } catch (IOException error) { Log.w("OmoriGame", "Closing assets", error); }
        }
        super.onDestroy();
    }
}
