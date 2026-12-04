package local.omori.port;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.AssetManager;
import android.system.ErrnoException;
import android.system.Os;
import android.util.Base64;
import android.util.Log;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;
import org.json.JSONException;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.attribute.BasicFileAttributes;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.Consumer;

/** Index of bundled game assets and the game's private, writable save directory. */
public final class GameFiles {
    private static final String ENGLISH_ASSETS = "locale/en/";
    private final AssetManager assets;
    private final SharedPreferences preferences;
    private volatile String language;
    private final File saveDir;
    private final Runnable finish;
    private final Consumer<String> exportLetter;
    private final Consumer<Boolean> recoverGame;
    private final NameEditor nameEditor;
    private final Set<String> files = new HashSet<>();
    private final Map<String, String> foldedFiles = new HashMap<>();
    private final Map<String, Set<String>> children = new HashMap<>();
    private final Map<File, SaveFingerprint> saveFingerprints = new HashMap<>();

    interface NameEditor {
        void show(long request, String name, int maxLength);
    }

    private static final class SaveFingerprint {
        private final BasicFileAttributes attributes;
        private final String digest;

        SaveFingerprint(BasicFileAttributes attributes, String digest) {
            this.attributes = attributes;
            this.digest = digest;
        }

        boolean matches(BasicFileAttributes other) {
            Object fileKey = attributes.fileKey();
            return fileKey != null && fileKey.equals(other.fileKey()) && attributes.size() == other.size()
                    && attributes.lastModifiedTime().equals(other.lastModifiedTime());
        }
    }

    GameFiles(Context context, Runnable finish, Consumer<String> exportLetter,
            Consumer<Boolean> recoverGame, NameEditor nameEditor) throws IOException, JSONException {
        this.assets = context.getAssets();
        this.preferences = context.getSharedPreferences("omori", Context.MODE_PRIVATE);
        beginPage();
        this.finish = finish;
        this.exportLetter = exportLetter;
        this.recoverGame = recoverGame;
        this.nameEditor = nameEditor;
        this.saveDir = new File(context.getFilesDir(), "save").getCanonicalFile();
        if (!saveDir.isDirectory() && !saveDir.mkdirs()) {
            throw new IOException("Cannot create the game save directory");
        }
        JSONArray paths;
        try (InputStream stream = assets.open("paths.json")) {
            paths = new JSONArray(utf8(stream));
        }
        for (int i = 0; i < paths.length(); i++) {
            String file = paths.getString(i);
            if (file.isEmpty() || !file.equals(normalize(file))) {
                throw new IOException("Invalid entry in asset index: " + file);
            }
            files.add(file);
            foldedFiles.putIfAbsent(fold(file), file);
            String name = file;
            while (!name.isEmpty()) {
                int slash = name.lastIndexOf('/');
                String parent = slash < 0 ? "" : name.substring(0, slash);
                boolean added = children.computeIfAbsent(fold(parent), ignored -> new TreeSet<>())
                        .add(name.substring(slash + 1));
                if (!added) break;
                name = parent;
            }
        }
        children.computeIfAbsent("", ignored -> new TreeSet<>()).add("save");
    }

    private static String utf8(InputStream input) throws IOException {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int count;
        while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
        return new String(output.toByteArray(), StandardCharsets.UTF_8);
    }

    private static String fold(String path) {
        return path.toLowerCase(Locale.ROOT);
    }

    static String normalize(String input) {
        if (input == null || input.indexOf('\0') >= 0) return null;
        StringBuilder path = new StringBuilder();
        for (String part : input.replace('\\', '/').split("/")) {
            if (part.isEmpty() || part.equals(".")) continue;
            if (part.equals("..")) return null;
            if (path.length() > 0) path.append('/');
            path.append(part);
        }
        return path.toString();
    }

    // One locale per document, including CSS and movie requests issued before game scripts run.
    void beginPage() {
        language = "en".equals(preferences.getString("language", "sc")) ? "en" : "sc";
    }

    @JavascriptInterface
    public String gameLanguage() { return language; }

    @JavascriptInterface
    public boolean saveGameLanguage(String code) {
        if (!"sc".equals(code) && !"en".equals(code)) return false;
        return preferences.edit().putString("language", code).commit();
    }

    @JavascriptInterface
    public boolean requestNameInput(long request, String name, int maxLength) {
        if (name == null || maxLength < 1 || maxLength > 99) return false;
        nameEditor.show(request, name, maxLength);
        return true;
    }

    private String indexedFile(String path) {
        return files.contains(path) ? path : foldedFiles.get(fold(path));
    }

    boolean hasEnglishVariant(String path) {
        String normalized = normalize(path);
        return normalized != null && indexedFile(ENGLISH_ASSETS + normalized) != null;
    }

    String findAsset(String path) {
        String normalized = normalize(path);
        if (normalized == null || isSavePath(normalized)) return null;
        if ("en".equals(language)) {
            String variant = indexedFile(ENGLISH_ASSETS + normalized);
            if (variant != null) return variant;
        }
        return indexedFile(normalized);
    }

    private boolean isSavePath(String path) {
        return path.equals("save") || path.startsWith("save/");
    }

    private File saveFile(String path) throws IOException {
        if (path == null || !isSavePath(path)) return null;
        if (path.equals("save")) return saveDir;
        File file = new File(saveDir, path.substring(5)).getCanonicalFile();
        return file.getPath().startsWith(saveDir.getPath() + File.separator) ? file : null;
    }

    File endingLetter(String name) throws IOException {
        if (name == null || !name.startsWith("___for_") || !name.endsWith("___.txt")
                || name.indexOf('/') >= 0 || name.indexOf('\\') >= 0) return null;
        File file = saveFile(normalize("save/" + name));
        return file != null && file.isFile() && file.getName().equals(name) ? file : null;
    }

    @JavascriptInterface
    public boolean exportEndingLetter(String name) {
        try {
            if (endingLetter(name) == null) return false;
            exportLetter.accept(name);
            return true;
        } catch (IOException error) {
            Log.e("OmoriGame", "Could not read the ending letter", error);
            return false;
        }
    }

    @JavascriptInterface
    public synchronized String readText(String path) {
        String normalized = normalize(path);
        if (normalized == null) return null;
        try {
            if (isSavePath(normalized)) {
                File file = saveFile(normalized);
                if (file == null || !file.isFile()) return null;
                try (InputStream stream = new FileInputStream(file)) {
                    return utf8(stream);
                }
            }
            String asset = findAsset(normalized);
            if (asset == null) return null;
            try (InputStream stream = assets.open("game/" + asset)) {
                return utf8(stream);
            }
        } catch (IOException error) {
            Log.e("OmoriGame", "Read failed: " + normalized, error);
            return null;
        }
    }

    @JavascriptInterface
    public synchronized String list(String path) {
        String normalized = normalize(path);
        if (normalized == null) return null;
        if (isSavePath(normalized)) {
            try {
                File file = saveFile(normalized);
                String[] names = file == null ? null : file.list();
                if (names == null) return null;
                Arrays.sort(names);
                return new JSONArray(Arrays.asList(names)).toString();
            } catch (IOException error) {
                return null;
            }
        }
        String key = fold(normalized);
        Set<String> names = children.get(key);
        if ("en".equals(language)) {
            Set<String> extra = children.get(normalized.isEmpty() ? "locale/en" : ENGLISH_ASSETS + key);
            if (extra != null) {
                Set<String> merged = new TreeSet<>(String.CASE_INSENSITIVE_ORDER);
                merged.addAll(extra);
                if (names != null) merged.addAll(names);
                names = merged;
            }
        }
        return names == null ? null : new JSONArray(names).toString();
    }

    @JavascriptInterface
    public synchronized boolean exists(String path) {
        String normalized = normalize(path);
        if (normalized == null) return false;
        if (!isSavePath(normalized)) {
            String key = fold(normalized);
            return children.containsKey(key) || findAsset(normalized) != null
                    || ("en".equals(language) && children.containsKey(ENGLISH_ASSETS + key));
        }
        try {
            File file = saveFile(normalized);
            return file != null && file.exists();
        } catch (IOException error) {
            return false;
        }
    }

    @JavascriptInterface
    public synchronized long saveModified(String path) {
        try {
            File file = saveFile(normalize(path));
            return file != null && file.isFile() ? file.lastModified() : 0;
        } catch (IOException error) {
            return 0;
        }
    }

    @JavascriptInterface
    public synchronized String saveFingerprint(String path) {
        try {
            File file = saveFile(normalize(path));
            if (file == null) return null;
            BasicFileAttributes attributes = Files.readAttributes(file.toPath(), BasicFileAttributes.class);
            if (!attributes.isRegularFile()) return null;
            SaveFingerprint previous = saveFingerprints.get(file);
            // Save previews are queried repeatedly while the menu initializes.
            if (previous != null && previous.matches(attributes)) return previous.digest;
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            try (InputStream stream = new FileInputStream(file)) {
                byte[] buffer = new byte[8192];
                int length;
                while ((length = stream.read(buffer)) != -1) digest.update(buffer, 0, length);
            }
            String fingerprint = Base64.encodeToString(digest.digest(), Base64.NO_WRAP);
            saveFingerprints.put(file, new SaveFingerprint(attributes, fingerprint));
            return fingerprint;
        } catch (NoSuchFileException missing) {
            return null;
        } catch (IOException | NoSuchAlgorithmException error) {
            Log.w("OmoriGame", "Could not identify save " + path, error);
            return null;
        }
    }

    @JavascriptInterface
    public synchronized boolean makeSaveDir(String path) {
        try {
            File file = saveFile(normalize(path));
            return file != null && (file.isDirectory() || file.mkdirs());
        } catch (IOException error) {
            return false;
        }
    }

    @JavascriptInterface
    public synchronized boolean writeSave(String path, String text) {
        try {
            File file = saveFile(normalize(path));
            if (file == null || file.equals(saveDir) || text == null) return false;
            writeSaveAtomically(file, text.getBytes(StandardCharsets.UTF_8), -1);
            return true;
        } catch (IOException | ErrnoException error) {
            Log.e("OmoriGame", "Could not save " + path, error);
            return false;
        }
    }

    @JavascriptInterface
    public synchronized boolean backupSave(String path) {
        try {
            String normalized = normalize(path);
            File file = saveFile(normalized);
            if (file == null || !file.isFile()) return false;
            File backup = saveFile(normalized + ".bak");
            if (backup == null) return false;
            // Continue uses the modification time to repair legacy save previews after a restart.
            writeSaveAtomically(backup, Files.readAllBytes(file.toPath()), file.lastModified());
            return true;
        } catch (IOException | ErrnoException error) {
            Log.e("OmoriGame", "Could not back up " + path, error);
            return false;
        }
    }

    private void writeSaveAtomically(File file, byte[] data, long modified) throws IOException, ErrnoException {
        File temp = null;
        try {
            temp = File.createTempFile("omori-", ".tmp", file.getParentFile());
            try (FileOutputStream stream = new FileOutputStream(temp)) {
                stream.write(data);
                if (modified >= 0 && !temp.setLastModified(modified)) {
                    throw new IOException("Cannot preserve modification time for " + file);
                }
                stream.getFD().sync();
            }
            Os.rename(temp.getPath(), file.getPath());
            saveFingerprints.remove(file);
            temp = null;
        } finally {
            if (temp != null) temp.delete();
        }
    }

    @JavascriptInterface
    public synchronized boolean removeSave(String path) {
        try {
            File file = saveFile(normalize(path));
            if (file == null || !file.isFile() || !file.delete()) return false;
            saveFingerprints.remove(file);
            return true;
        } catch (IOException error) {
            return false;
        }
    }

    @JavascriptInterface
    public synchronized boolean renameSave(String from, String to) {
        try {
            File source = saveFile(normalize(from));
            File target = saveFile(normalize(to));
            if (source == null || target == null || !source.isFile() || target.isDirectory()) return false;
            Os.rename(source.getPath(), target.getPath());
            saveFingerprints.remove(source);
            saveFingerprints.remove(target);
            return true;
        } catch (IOException | ErrnoException error) {
            return false;
        }
    }

    @JavascriptInterface
    public void finishGame() {
        finish.run();
    }

    @JavascriptInterface
    public void reportFatalError(String detail) {
        Log.e("OmoriGame", "Game stopped: " + detail);
        recoverGame.accept("en".equals(language));
    }
}
