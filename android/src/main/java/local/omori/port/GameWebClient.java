package local.omori.port;

import android.content.Context;
import android.content.res.AssetManager;
import android.net.Uri;
import android.util.Log;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.Closeable;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.function.Consumer;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

final class GameWebClient extends WebViewClient implements Closeable {
    static final String ENTRY = "https://game.local/index.html";
    private final GameFiles files;
    private final AssetManager assets;
    private final ZipFile apk;
    private final Runnable onGameLoaded;
    private final Consumer<WebView> onGameClosed;

    GameWebClient(Context context, GameFiles files, Runnable onGameLoaded,
            Consumer<WebView> onGameClosed) throws IOException {
        this.files = files;
        this.assets = context.getAssets();
        this.apk = new ZipFile(context.getApplicationInfo().sourceDir);
        this.onGameLoaded = onGameLoaded;
        this.onGameClosed = onGameClosed;
    }

    @Override
    public void onPageFinished(WebView view, String url) {
        if (ENTRY.equals(url)) onGameLoaded.run();
    }

    @Override
    public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
        Log.w("OmoriGame", detail.didCrash() ? "Game renderer crashed" : "System released game renderer");
        onGameClosed.accept(view);
        return true;
    }

    static String javascriptString(String value) {
        // Older WebViews reject raw Unicode separators inside JavaScript strings.
        return value == null ? "null" : JSONObject.quote(value)
                .replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
    }

    private static boolean local(Uri uri) {
        return "https".equalsIgnoreCase(uri.getScheme())
                && "game.local".equalsIgnoreCase(uri.getEncodedAuthority());
    }

    @Override
    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        Uri uri = request.getUrl();
        return !request.isForMainFrame() || !local(uri) || !"/index.html".equals(uri.getPath());
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        Uri uri = request.getUrl();
        String scheme = uri.getScheme();
        if ("blob".equals(scheme) || "data".equals(scheme)) return null;
        if (!local(uri)) return empty(403, "Forbidden");
        String method = request.getMethod();
        if (!"GET".equals(method) && !"HEAD".equals(method)) return empty(405, "Method Not Allowed");
        if (request.isForMainFrame() && "/index.html".equals(uri.getPath())) files.beginPage();
        String file = files.findAsset(uri.getPath());
        if (file == null) {
            Log.w("OmoriGame", "Missing asset: " + uri.getPath());
            return empty(404, "Not Found");
        }
        InputStream stream = null;
        try {
            String entryName = "game/" + file;
            ZipEntry entry = apk.getEntry("assets/" + entryName);
            if (entry == null) return empty(404, "Not Found");
            long length = entry.getSize();
            Map<String, String> headers = new LinkedHashMap<>();
            headers.put("Accept-Ranges", "bytes");
            String mime = mimeType(file);
            if ("text/html".equals(mime) || files.hasEnglishVariant(uri.getPath())) {
                headers.put("Cache-Control", "no-store");
            }
            if ("text/html".equals(mime)) {
                // RPG Maker evaluates event scripts and creates inline styles and blob image URLs.
                headers.put("Content-Security-Policy", "default-src 'self'; "
                        + "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; "
                        + "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
                        + "connect-src 'self' blob: data:; media-src 'self' blob: data:; "
                        + "font-src 'self' data:; worker-src 'self' blob:; frame-src 'none'; "
                        + "object-src 'none'; base-uri 'none'; form-action 'none'");
            }
            String range = null;
            for (Map.Entry<String, String> h : request.getRequestHeaders().entrySet()) {
                if ("Range".equalsIgnoreCase(h.getKey())) range = h.getValue();
            }
            long start = 0;
            long size = length;
            int status = 200;
            if (range != null) {
                long[] span = byteRange(range, length);
                if (span == null) {
                    headers.put("Content-Range", "bytes */" + length);
                    return new WebResourceResponse(mime, null, 416, "Range Not Satisfiable", headers, null);
                }
                start = span[0];
                size = span[1] - start + 1;
                status = 206;
                headers.put("Content-Range", "bytes " + start + "-" + span[1] + "/" + length);
            }
            if ("HEAD".equals(method)) {
                // Chromium builds Content-Length from available()/Range even for HEAD.
                // Report the asset length without opening or reading the media itself.
                stream = new HeadStream(length);
            } else {
                stream = assets.open(entryName, AssetManager.ACCESS_RANDOM);
                // WebView seeks to the Range start on the supplied stream. Limit the end
                // only, so the start offset is applied once and a read stops at the last byte.
                if (status == 206) stream = new SliceStream(stream, start + size);
            }
            String charset = mime.startsWith("text/") || file.endsWith(".json") ? "UTF-8" : null;
            return new WebResourceResponse(mime, charset, status, status == 206 ? "Partial Content" : "OK", headers, stream);
        } catch (IOException | IllegalStateException error) {
            if (stream != null) {
                try { stream.close(); } catch (IOException ignored) { }
            }
            Log.e("OmoriGame", "Asset read failed: " + file, error);
            return empty(500, "Read Error");
        }
    }

    static long[] byteRange(String header, long length) {
        if (length <= 0 || !header.startsWith("bytes=")) return null;
        String range = header.substring(6).trim();
        int dash = range.indexOf('-');
        if (dash < 0 || range.indexOf('-', dash + 1) >= 0) return null;
        try {
            if (dash == 0) {
                long suffix = Long.parseLong(range.substring(1));
                if (suffix <= 0) return null;
                return new long[]{Math.max(0, length - suffix), length - 1};
            }
            long start = Long.parseLong(range.substring(0, dash));
            long end = dash + 1 == range.length() ? length - 1
                    : Math.min(length - 1, Long.parseLong(range.substring(dash + 1)));
            return start >= 0 && start <= end ? new long[]{start, end} : null;
        } catch (NumberFormatException error) {
            return null;
        }
    }

    private static String mimeType(String file) {
        String ext = file.substring(file.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        switch (ext) {
            case "js": return "text/javascript";
            case "json": return "application/json";
            case "html": return "text/html";
            case "css": return "text/css";
            case "png": return "image/png";
            case "jpg": case "jpeg": return "image/jpeg";
            case "webp": return "image/webp";
            case "ogg": return "audio/ogg";
            case "wav": return "audio/wav";
            case "mp3": return "audio/mpeg";
            case "m4a": return "audio/mp4";
            case "webm": return "video/webm";
            case "mp4": return "video/mp4";
            case "ttf": return "font/ttf";
            case "otf": return "font/otf";
            case "woff": return "font/woff";
            case "woff2": return "font/woff2";
            case "yaml": case "txt": return "text/plain";
            default: return "application/octet-stream";
        }
    }

    private static WebResourceResponse empty(int status, String message) {
        return new WebResourceResponse("text/plain", "UTF-8", status, message,
                null, new ByteArrayInputStream(new byte[0]));
    }

    @Override
    public void close() throws IOException { apk.close(); }

    private static final class HeadStream extends InputStream {
        private long remaining;
        HeadStream(long length) { remaining = length; }
        @Override public int available() { return (int) Math.min(Integer.MAX_VALUE, remaining); }
        @Override public long skip(long count) {
            long skipped = Math.min(remaining, Math.max(0, count));
            remaining -= skipped;
            return skipped;
        }
        @Override public int read() { return -1; }
    }

    private static final class SliceStream extends FilterInputStream {
        private long remaining;
        SliceStream(InputStream source, long length) {
            super(source);
            remaining = length;
        }
        @Override public int read() throws IOException {
            if (remaining == 0) return -1;
            int next = in.read();
            if (next != -1) remaining--;
            return next;
        }
        @Override public int read(byte[] bytes, int offset, int count) throws IOException {
            if (count == 0) return 0;
            if (remaining == 0) return -1;
            int read = in.read(bytes, offset, (int) Math.min(remaining, count));
            if (read > 0) remaining -= read;
            return read;
        }
        @Override public long skip(long count) throws IOException {
            long skipped = in.skip(Math.min(remaining, count));
            remaining -= skipped;
            return skipped;
        }
        @Override public int available() throws IOException {
            return (int) Math.min(remaining, in.available());
        }
    }
}
