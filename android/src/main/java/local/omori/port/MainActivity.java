package local.omori.port;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.graphics.Color;
import android.graphics.Insets;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.InputFilter;
import android.text.InputType;
import android.util.Log;
import android.util.SparseIntArray;
import android.view.DisplayCutout;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.webkit.ConsoleMessage;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONException;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.OutputStream;

public final class MainActivity extends Activity {
    private static final int EXPORT_ENDING_LETTER = 1;
    private static final String PENDING_LETTER = "pendingEndingLetter";
    private WebView game;
    private GameWebClient client;
    private GameFiles gameFiles;
    private GameControllerInput controllers;
    private AlertDialog nameDialog;
    private boolean resumed;
    private String pendingEndingLetter;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (state != null) pendingEndingLetter = state.getString(PENDING_LETTER);
        setVolumeControlStream(AudioManager.STREAM_MUSIC);
        Window window = getWindow();
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false);
        }
        if (Build.VERSION.SDK_INT >= 28) {
            WindowManager.LayoutParams attributes = window.getAttributes();
            attributes.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            window.setAttributes(attributes);
        }
        fullscreen();
        try {
            GameFiles files = new GameFiles(this, () -> runOnUiThread(this::finish),
                    name -> runOnUiThread(() -> chooseLetterDestination(name)),
                    english -> runOnUiThread(() -> showRecovery(game, english)),
                    (request, name, maxLength) -> runOnUiThread(() -> showNameInput(request, name, maxLength)));
            gameFiles = files;
            client = new GameWebClient(this, files, () -> {
                if (controllers != null) controllers.resend();
                sendWindowState();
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
            setGameContent(game);
            game.requestFocus();
            game.loadUrl(GameWebClient.ENTRY);
        } catch (IOException | JSONException error) {
            Log.e("OmoriGame", "Unable to open game assets", error);
            TextView errorView = new TextView(this);
            errorView.setText("无法读取游戏资源，请重新安装完整的 OMORI APK。");
            errorView.setTextColor(Color.WHITE);
            errorView.setGravity(Gravity.CENTER);
            setGameContent(errorView);
        }
    }

    private void showNameInput(long request, String name, int maxLength) {
        WebView owner = game;
        if (owner == null || isFinishing() || isDestroyed()) return;
        if (nameDialog != null) {
            finishNameInput(owner, request, null);
            return;
        }
        boolean english = "en".equals(gameFiles.gameLanguage());
        FrameLayout field = new FrameLayout(this);
        int padding = Math.round(24 * getResources().getDisplayMetrics().density);
        field.setPadding(padding, 0, padding, 0);
        EditText input = new EditText(this);
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PERSON_NAME);
        input.setImeOptions(EditorInfo.IME_ACTION_DONE);
        input.setFilters(new InputFilter[] {nameLengthFilter(maxLength)});
        input.setText(name);
        input.setSelectAllOnFocus(true);
        field.addView(input, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        String[] result = {null};
        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle(english ? "Enter name" : "输入名字")
                .setView(field)
                .setNegativeButton(english ? "Cancel" : "取消", null)
                .setPositiveButton(english ? "Apply" : "应用", (ignored, which) -> result[0] = input.getText().toString())
                .create();
        nameDialog = dialog;
        dialog.setOnDismissListener(ignored -> {
            if (nameDialog != dialog) return;
            nameDialog = null;
            finishNameInput(owner, request, result[0]);
        });
        SparseIntArray controllerKeys = new SparseIntArray();
        dialog.setOnKeyListener((ignored, code, event) -> {
            int button;
            if (code == KeyEvent.KEYCODE_BUTTON_A || code == KeyEvent.KEYCODE_BUTTON_1) button = AlertDialog.BUTTON_POSITIVE;
            else if (code == KeyEvent.KEYCODE_BUTTON_B || code == KeyEvent.KEYCODE_BUTTON_2) button = AlertDialog.BUTTON_NEGATIVE;
            else return false;
            clickOnControllerRelease(controllerKeys, event, dialog.getButton(button));
            return true;
        });
        input.setOnEditorActionListener((view, action, event) -> {
            boolean enter = event != null && (event.getKeyCode() == KeyEvent.KEYCODE_ENTER
                    || event.getKeyCode() == KeyEvent.KEYCODE_NUMPAD_ENTER);
            if (action != EditorInfo.IME_ACTION_DONE && !enter) return false;
            if (event == null || event.getAction() == KeyEvent.ACTION_UP) {
                dialog.getButton(AlertDialog.BUTTON_POSITIVE).performClick();
            }
            return true;
        });
        dialog.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE);
        input.requestFocus();
        dialog.show();
    }

    private static InputFilter nameLengthFilter(int maxLength) {
        // The game's editor uses one cell per Unicode code point.
        return (source, start, end, dest, dstart, dend) -> {
            int existing = Character.codePointCount(dest, 0, dstart)
                    + Character.codePointCount(dest, dend, dest.length());
            int remaining = maxLength - existing;
            if (Character.codePointCount(source, start, end) <= remaining) return null;
            return remaining <= 0 ? "" : source.subSequence(start,
                    Character.offsetByCodePoints(source, start, remaining));
        };
    }

    private void finishNameInput(WebView owner, long request, String name) {
        if (game != owner) return;
        String value = GameWebClient.javascriptString(name);
        owner.evaluateJavascript("window.OmoriAndroid && OmoriAndroid.finishPlayerName(" + request + "," + value + ")", null);
    }

    private void chooseLetterDestination(String name) {
        if (pendingEndingLetter != null || isFinishing() || isDestroyed()) return;
        Intent picker = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType("text/plain")
                .putExtra(Intent.EXTRA_TITLE, name);
        try {
            pendingEndingLetter = name;
            startActivityForResult(picker, EXPORT_ENDING_LETTER);
        } catch (ActivityNotFoundException | SecurityException error) {
            pendingEndingLetter = null;
            Log.w("OmoriGame", "Could not open a destination for the ending letter", error);
            showLetterExportResult(false);
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putString(PENDING_LETTER, pendingEndingLetter);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != EXPORT_ENDING_LETTER) return;
        String name = pendingEndingLetter;
        pendingEndingLetter = null;
        if (resultCode != RESULT_OK || data == null || data.getData() == null) return;
        Uri destination = data.getData();
        if (!"content".equals(destination.getScheme())) {
            showLetterExportResult(false);
            return;
        }
        new Thread(() -> {
            boolean success = copyEndingLetter(name, destination);
            runOnUiThread(() -> showLetterExportResult(success));
        }, "Omori-letter-export").start();
    }

    private boolean copyEndingLetter(String name, Uri destination) {
        if (gameFiles == null) return false;
        try {
            File letter = gameFiles.endingLetter(name);
            if (letter == null) return false;
            try (FileInputStream input = new FileInputStream(letter);
                    OutputStream output = getContentResolver().openOutputStream(destination, "wt")) {
                if (output == null) return false;
                byte[] bytes = new byte[8192];
                int count;
                while ((count = input.read(bytes)) != -1) output.write(bytes, 0, count);
            }
            return true;
        } catch (IOException | SecurityException error) {
            Log.w("OmoriGame", "Could not export the ending letter", error);
            return false;
        }
    }

    private void showLetterExportResult(boolean success) {
        boolean english = gameFiles != null && "en".equals(gameFiles.gameLanguage());
        String message = success ? (english ? "Letter exported." : "信件已导出。")
                : (english ? "Could not export the letter." : "未能导出信件。");
        Toast.makeText(this, message, Toast.LENGTH_SHORT).show();
    }

    private void showRecovery(WebView closed, boolean english) {
        if (closed == null || closed != game) return;
        releaseGame();
        if (isFinishing() || isDestroyed()) return;
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setGravity(Gravity.CENTER);
        panel.setBackgroundColor(Color.BLACK);
        TextView message = new TextView(this);
        message.setGravity(Gravity.CENTER);
        message.setTextColor(Color.WHITE);
        message.setText(english ? "The game stopped. You can load your last save from the title."
                : "游戏已停止。回到标题后可以读取上次的存档。");
        panel.addView(message);
        Button restart = new Button(this);
        restart.setText(english ? "Return to title" : "返回标题");
        restart.setOnClickListener(view -> recreate());
        SparseIntArray confirmationKeys = new SparseIntArray();
        restart.setOnKeyListener((view, code, event) -> {
            if (code != KeyEvent.KEYCODE_BUTTON_A && code != KeyEvent.KEYCODE_BUTTON_1) return false;
            clickOnControllerRelease(confirmationKeys, event, view);
            return true;
        });
        panel.addView(restart, ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        setGameContent(panel);
        restart.setFocusableInTouchMode(true);
        restart.requestFocus();
    }

    private static void clickOnControllerRelease(SparseIntArray heldKeys, KeyEvent event, View target) {
        int device = event.getDeviceId();
        int code = event.getKeyCode();
        if (event.getAction() == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0 && !event.isCanceled()) {
            heldKeys.put(device, code);
        } else if (event.getAction() == KeyEvent.ACTION_UP && heldKeys.get(device) == code) {
            heldKeys.delete(device);
            if (!event.isCanceled()) target.performClick();
        }
    }

    private void fullscreen() {
        View decor = getWindow().getDecorView();
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = decor.getWindowInsetsController();
            if (controller != null) {
                controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                controller.hide(WindowInsets.Type.systemBars());
            }
            return;
        }
        decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
    }

    private void setGameContent(View view) {
        FrameLayout surface = new FrameLayout(this);
        surface.setBackgroundColor(Color.BLACK);
        surface.addView(view, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        // Handle cutouts even with a system WebView too old to expose CSS safe-area insets.
        surface.setOnApplyWindowInsetsListener((layout, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                int handled = WindowInsets.Type.displayCutout() | WindowInsets.Type.captionBar();
                Insets safe = insets.getInsets(handled);
                layout.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                return new WindowInsets.Builder(insets)
                        .setDisplayCutout(null).setInsets(handled, Insets.NONE).build();
            }
            if (Build.VERSION.SDK_INT >= 28) {
                DisplayCutout cutout = insets.getDisplayCutout();
                if (cutout == null) layout.setPadding(0, 0, 0, 0);
                else layout.setPadding(cutout.getSafeInsetLeft(), cutout.getSafeInsetTop(),
                        cutout.getSafeInsetRight(), cutout.getSafeInsetBottom());
                return insets.consumeDisplayCutout();
            }
            return insets;
        });
        setContentView(surface);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) fullscreen();
        sendWindowState();
    }

    private void sendWindowState() {
        if (game == null) return;
        boolean active = resumed && hasWindowFocus();
        if (controllers != null) controllers.setWindowActive(active);
        game.evaluateJavascript("window.OmoriAndroid && OmoriAndroid.setWindowActive(" + active + ")", null);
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
        resumed = false;
        sendWindowState();
        if (game != null) {
            game.onPause();
        }
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        if (game != null) game.onResume();
        sendWindowState();
    }

    private void releaseGame() {
        if (nameDialog != null) {
            nameDialog.setOnDismissListener(null);
            nameDialog.dismiss();
            nameDialog = null;
        }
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
