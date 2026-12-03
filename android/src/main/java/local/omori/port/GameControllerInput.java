package local.omori.port;

import android.hardware.input.InputManager;
import android.util.SparseArray;
import android.view.InputDevice;
import android.view.InputEvent;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.webkit.WebView;

import org.json.JSONObject;

import java.util.Locale;

/** Translates Android game controller events before WebView's keyboard fallback. */
final class GameControllerInput implements InputManager.InputDeviceListener {
    private final WebView game;
    private final InputManager manager;
    private final SparseArray<Pad> pads = new SparseArray<>();

    private static final class Pad {
        final int id;
        final String quotedName;
        int keys, motion, x, y;

        Pad(InputEvent event) {
            id = event.getDeviceId();
            InputDevice device = event.getDevice();
            String name = device == null ? "Android gamepad" : String.format(Locale.ROOT,
                    "%s (Vendor: %04x Product: %04x)", device.getName(), device.getVendorId(), device.getProductId());
            quotedName = JSONObject.quote(name);
        }
    }

    GameControllerInput(WebView game) {
        this.game = game;
        manager = game.getContext().getSystemService(InputManager.class);
        manager.registerInputDeviceListener(this, null);
    }

    private static boolean isController(InputDevice device) {
        return device != null && (device.supportsSource(InputDevice.SOURCE_GAMEPAD)
                || device.supportsSource(InputDevice.SOURCE_JOYSTICK)
                || device.getMotionRange(MotionEvent.AXIS_X, InputDevice.SOURCE_JOYSTICK) != null);
    }

    private Pad pad(InputEvent event) {
        Pad current = pads.get(event.getDeviceId());
        if (current == null) {
            current = new Pad(event);
            pads.put(current.id, current);
        }
        return current;
    }

    private void send(Pad pad) {
        game.evaluateJavascript("window.OmoriGamepad && OmoriGamepad.updateNativePad(" + pad.id + ","
                + pad.quotedName + "," + (pad.keys | pad.motion) + "," + pad.x + "," + pad.y + ")", null);
    }

    boolean key(KeyEvent event) {
        int code = event.getKeyCode();
        // Some Android implementations omit GAMEPAD from InputDevice.getSources()
        // even though they explicitly mark the delivered event as a gamepad event.
        if (!event.isFromSource(InputDevice.SOURCE_GAMEPAD) && !event.isFromSource(InputDevice.SOURCE_JOYSTICK)
                && !KeyEvent.isGamepadButton(code)) {
            if (!event.isFromSource(InputDevice.SOURCE_DPAD) || !isController(event.getDevice())) return false;
        }
        int button = buttonIndex(code);
        if (button < 0) return false;
        if (event.getRepeatCount() != 0 || event.getAction() == KeyEvent.ACTION_MULTIPLE) return true;
        Pad current = pad(event);
        int previous = current.keys | current.motion;
        int bit = 1 << button;
        if (event.getAction() == KeyEvent.ACTION_DOWN) current.keys |= bit;
        else current.keys &= ~bit;
        if (previous != (current.keys | current.motion)) send(current);
        return true;
    }

    private static int buttonIndex(int code) {
        switch (code) {
            case KeyEvent.KEYCODE_DPAD_CENTER:
            case KeyEvent.KEYCODE_BUTTON_A: return 0;
            case KeyEvent.KEYCODE_BACK:
            case KeyEvent.KEYCODE_BUTTON_B: return 1;
            case KeyEvent.KEYCODE_BUTTON_X: return 2;
            case KeyEvent.KEYCODE_BUTTON_Y: return 3;
            case KeyEvent.KEYCODE_BUTTON_L1: return 4;
            case KeyEvent.KEYCODE_BUTTON_R1: return 5;
            case KeyEvent.KEYCODE_BUTTON_L2: return 6;
            case KeyEvent.KEYCODE_BUTTON_R2: return 7;
            case KeyEvent.KEYCODE_BUTTON_SELECT: return 8;
            case KeyEvent.KEYCODE_BUTTON_START: return 9;
            case KeyEvent.KEYCODE_BUTTON_THUMBL: return 10;
            case KeyEvent.KEYCODE_BUTTON_THUMBR: return 11;
            case KeyEvent.KEYCODE_DPAD_UP: return 12;
            case KeyEvent.KEYCODE_DPAD_DOWN: return 13;
            case KeyEvent.KEYCODE_DPAD_LEFT: return 14;
            case KeyEvent.KEYCODE_DPAD_RIGHT: return 15;
            case KeyEvent.KEYCODE_BUTTON_MODE: return 16;
            default: return -1;
        }
    }

    // OMORI uses a half-travel threshold for movement. Report transitions at
    // that threshold so analog noise does not queue work on the WebView thread.
    private static int direction(float value) {
        return value > 0.5f ? 1 : value < -0.5f ? -1 : 0;
    }

    private static float axis(MotionEvent event, int axis, int history) {
        return history == event.getHistorySize() ? event.getAxisValue(axis)
                : event.getHistoricalAxisValue(axis, history);
    }

    boolean motion(MotionEvent event) {
        if (!event.isFromSource(InputDevice.SOURCE_JOYSTICK)) return false;
        if (event.getActionMasked() == MotionEvent.ACTION_CANCEL) {
            onInputDeviceRemoved(event.getDeviceId());
            return true;
        }
        if (event.getActionMasked() != MotionEvent.ACTION_MOVE) return false;
        Pad current = pad(event);
        for (int h = 0; h <= event.getHistorySize(); h++) {
            int x = direction(axis(event, MotionEvent.AXIS_X, h));
            int y = direction(axis(event, MotionEvent.AXIS_Y, h));
            int hatX = direction(axis(event, MotionEvent.AXIS_HAT_X, h));
            int hatY = direction(axis(event, MotionEvent.AXIS_HAT_Y, h));
            int motion = 0;
            if (hatY < 0) motion |= 1 << 12;
            if (hatY > 0) motion |= 1 << 13;
            if (hatX < 0) motion |= 1 << 14;
            if (hatX > 0) motion |= 1 << 15;
            if (Math.max(axis(event, MotionEvent.AXIS_LTRIGGER, h), axis(event, MotionEvent.AXIS_BRAKE, h)) > 0.5f)
                motion |= 1 << 6;
            if (Math.max(axis(event, MotionEvent.AXIS_RTRIGGER, h), axis(event, MotionEvent.AXIS_GAS, h)) > 0.5f)
                motion |= 1 << 7;
            boolean changed = (current.keys | current.motion) != (current.keys | motion)
                    || current.x != x || current.y != y;
            current.motion = motion;
            current.x = x;
            current.y = y;
            if (changed) send(current);
        }
        return true;
    }

    void resend() {
        for (int i = 0; i < pads.size(); i++) send(pads.valueAt(i));
    }

    void clear() {
        if (pads.size() == 0) return;
        pads.clear();
        game.evaluateJavascript("window.OmoriGamepad && OmoriGamepad.clearNativePads()", null);
    }

    void close() {
        manager.unregisterInputDeviceListener(this);
    }

    @Override
    public void onInputDeviceAdded(int id) { /* The first controller event creates its state. */ }

    @Override
    public void onInputDeviceChanged(int id) {
        if (!isController(manager.getInputDevice(id))) onInputDeviceRemoved(id);
    }

    @Override
    public void onInputDeviceRemoved(int id) {
        if (pads.get(id) == null) return;
        pads.remove(id);
        game.evaluateJavascript("window.OmoriGamepad && OmoriGamepad.removeNativePad(" + id + ")", null);
    }
}
