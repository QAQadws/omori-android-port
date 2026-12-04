package local.omori.port;

import android.hardware.input.InputManager;
import android.util.SparseArray;
import android.util.SparseIntArray;
import android.view.InputDevice;
import android.view.InputEvent;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.webkit.WebView;

import org.json.JSONObject;

import java.util.Locale;
import java.util.Objects;

/** Translates Android game controller events before WebView's keyboard fallback. */
final class GameControllerInput implements InputManager.InputDeviceListener {
    private final WebView game;
    private final InputManager manager;
    private final SparseArray<Pad> pads = new SparseArray<>();
    private final SparseArray<Pad> suspendedPads = new SparseArray<>();
    private boolean windowActive;

    private static final class Pad {
        final int id;
        final String quotedName;
        final String descriptor;
        final SparseIntArray heldKeys = new SparseIntArray();
        int keys, motion, x, y;
        int suppressedMotion, suppressedX, suppressedY;

        Pad(InputEvent event) {
            id = event.getDeviceId();
            InputDevice device = event.getDevice();
            descriptor = device == null ? null : device.getDescriptor();
            String name = device == null ? "Android gamepad" : String.format(Locale.ROOT,
                    "%s (Vendor: %04x Product: %04x)", device.getName(), device.getVendorId(), device.getProductId());
            quotedName = JSONObject.quote(name);
        }

        void suspendMotion() {
            suppressedMotion |= motion;
            if (x != 0) suppressedX = x;
            if (y != 0) suppressedY = y;
            motion = x = y = 0;
        }

        int buttonMask() {
            int mask = keys | motion;
            if (x < 0) mask |= 1 << 14;
            if (x > 0) mask |= 1 << 15;
            if (y < 0) mask |= 1 << 12;
            if (y > 0) mask |= 1 << 13;
            return mask;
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
            Pad suspended = takeSuspendedPad(current);
            if (suspended != null) {
                current.suppressedMotion = suspended.suppressedMotion;
                current.suppressedX = suspended.suppressedX;
                current.suppressedY = suspended.suppressedY;
            }
            pads.put(current.id, current);
        }
        return current;
    }

    private Pad takeSuspendedPad(Pad current) {
        Pad previous = suspendedPads.get(current.id);
        if (previous != null) {
            suspendedPads.remove(current.id);
            if (Objects.equals(previous.descriptor, current.descriptor)) return previous;
        }
        if (current.descriptor == null) return null;

        // Identical controllers can share a descriptor. Only recover a pad that
        // lost its Android ID when there is one unambiguous match.
        Pad match = null;
        for (int i = 0; i < suspendedPads.size(); i++) {
            Pad candidate = suspendedPads.valueAt(i);
            if (!current.descriptor.equals(candidate.descriptor) || manager.getInputDevice(candidate.id) != null) continue;
            if (match != null) return null;
            match = candidate;
        }
        if (match != null) suspendedPads.remove(match.id);
        return match;
    }

    private void send(Pad pad, int previousButtons) {
        game.evaluateJavascript("window.OmoriGamepad && OmoriGamepad.updateNativePad(" + pad.id + ","
                + pad.quotedName + "," + (pad.keys | pad.motion) + "," + pad.x + "," + pad.y
                + "," + previousButtons + ")", null);
    }

    boolean key(KeyEvent event) {
        int code = event.getKeyCode();
        // Composite USB/Bluetooth devices can deliver Back and D-pad keys as keyboard events.
        int bits = buttonBits(code);
        if (bits == 0) return false;
        if (!event.isFromSource(InputDevice.SOURCE_GAMEPAD) && !event.isFromSource(InputDevice.SOURCE_JOYSTICK)
                && !KeyEvent.isGamepadButton(code) && !isController(event.getDevice())) return false;
        if (!windowActive) return true;
        if (event.getAction() == KeyEvent.ACTION_MULTIPLE ||
                (event.getAction() == KeyEvent.ACTION_DOWN && event.getRepeatCount() != 0)) return true;
        Pad current = pad(event);
        int previous = current.buttonMask();
        if (event.getAction() == KeyEvent.ACTION_DOWN) {
            current.heldKeys.put(code, bits);
            current.keys |= bits;
        } else {
            current.heldKeys.delete(code);
            current.keys = 0;
            for (int i = 0; i < current.heldKeys.size(); i++) current.keys |= current.heldKeys.valueAt(i);
        }
        if (previous != current.buttonMask()) send(current, previous);
        return true;
    }

    private static int buttonBits(int code) {
        // Generic HID key layouts can expose numbered buttons instead of named controls.
        // Preserve their ordinal positions so they can be rebound in the game's options.
        if (code >= KeyEvent.KEYCODE_BUTTON_1 && code <= KeyEvent.KEYCODE_BUTTON_16)
            return 1 << (code - KeyEvent.KEYCODE_BUTTON_1);
        switch (code) {
            case KeyEvent.KEYCODE_DPAD_CENTER:
            case KeyEvent.KEYCODE_BUTTON_A: return 1;
            case KeyEvent.KEYCODE_BACK:
            case KeyEvent.KEYCODE_BUTTON_B: return 1 << 1;
            case KeyEvent.KEYCODE_BUTTON_X: return 1 << 2;
            case KeyEvent.KEYCODE_BUTTON_Y: return 1 << 3;
            case KeyEvent.KEYCODE_BUTTON_L1: return 1 << 4;
            case KeyEvent.KEYCODE_BUTTON_R1: return 1 << 5;
            case KeyEvent.KEYCODE_BUTTON_L2: return 1 << 6;
            case KeyEvent.KEYCODE_BUTTON_R2: return 1 << 7;
            case KeyEvent.KEYCODE_BUTTON_SELECT: return 1 << 8;
            case KeyEvent.KEYCODE_BUTTON_START: return 1 << 9;
            case KeyEvent.KEYCODE_BUTTON_THUMBL: return 1 << 10;
            case KeyEvent.KEYCODE_BUTTON_THUMBR: return 1 << 11;
            case KeyEvent.KEYCODE_DPAD_UP: return 1 << 12;
            case KeyEvent.KEYCODE_DPAD_DOWN: return 1 << 13;
            case KeyEvent.KEYCODE_DPAD_LEFT: return 1 << 14;
            case KeyEvent.KEYCODE_DPAD_RIGHT: return 1 << 15;
            case KeyEvent.KEYCODE_DPAD_UP_LEFT: return (1 << 12) | (1 << 14);
            case KeyEvent.KEYCODE_DPAD_UP_RIGHT: return (1 << 12) | (1 << 15);
            case KeyEvent.KEYCODE_DPAD_DOWN_LEFT: return (1 << 13) | (1 << 14);
            case KeyEvent.KEYCODE_DPAD_DOWN_RIGHT: return (1 << 13) | (1 << 15);
            case KeyEvent.KEYCODE_BUTTON_MODE: return 1 << 16;
            // Keep named C/Z distinct from the standard and numbered HID slots.
            case KeyEvent.KEYCODE_BUTTON_C: return 1 << 17;
            case KeyEvent.KEYCODE_BUTTON_Z: return 1 << 18;
            default: return 0;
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
        if (!event.isFromSource(InputDevice.SOURCE_JOYSTICK) && !event.isFromSource(InputDevice.SOURCE_GAMEPAD)) return false;
        if (!windowActive) return true;
        if (event.getActionMasked() == MotionEvent.ACTION_CANCEL) {
            Pad current = pads.get(event.getDeviceId());
            if (current != null) {
                int previous = current.buttonMask();
                current.suspendMotion();
                send(current, previous);
            }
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
            // Android reports all axes even when only an unused stick changed.
            // Ignore motion held across focus loss until it is released or reversed.
            current.suppressedMotion &= motion;
            motion &= ~current.suppressedMotion;
            if (x == current.suppressedX) x = 0;
            else current.suppressedX = 0;
            if (y == current.suppressedY) y = 0;
            else current.suppressedY = 0;
            boolean changed = (current.keys | current.motion) != (current.keys | motion)
                    || current.x != x || current.y != y;
            int previous = current.buttonMask();
            current.motion = motion;
            current.x = x;
            current.y = y;
            if (changed) send(current, previous);
        }
        return true;
    }

    void resend() {
        if (!windowActive) return;
        for (int i = 0; i < pads.size(); i++) {
            Pad pad = pads.valueAt(i);
            send(pad, pad.buttonMask());
        }
    }

    void setWindowActive(boolean active) {
        if (windowActive == active) return;
        windowActive = active;
        if (active) return;
        // Another focus loss can occur before a suspended controller reports back.
        // Keep each pad's held motion until that controller is read again.
        for (int i = 0; i < pads.size(); i++) {
            Pad pad = pads.valueAt(i);
            pad.suspendMotion();
            if (pad.suppressedMotion != 0 || pad.suppressedX != 0 || pad.suppressedY != 0) {
                suspendedPads.put(pad.id, pad);
            }
        }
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
