package com.sulzhu.aihome;

import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Comparator;
import java.util.regex.Pattern;

/** Private, expendable preview copies only. This store has no reference to original attachments. */
final class ChatThumbnailStore {
    static final long MAX_AGE_MS = 7L * 24 * 60 * 60 * 1000;
    static final int MAX_BYTES = 180 * 1024;
    static final int MAX_ENTRIES = 80;
    private static final long MAX_TOTAL = 12L * 1024 * 1024;
    private static final String SUFFIX = ".thumb";
    private static final Pattern KEY = Pattern.compile("[0-9a-f]{64}");
    private static final Pattern NAME = Pattern.compile("[0-9a-f]{64}\\.thumb");
    private static final Pattern IMAGE = Pattern.compile("data:image/(?:webp|jpeg|png);base64,[A-Za-z0-9+/]+={0,2}");
    private final File folder;

    ChatThumbnailStore(File folder) { this.folder = folder; }

    private File file(String key) {
        if (key == null || !KEY.matcher(key).matches()) throw new IllegalArgumentException("Invalid thumbnail key");
        return new File(folder, key + SUFFIX);
    }

    private static boolean fresh(File f, long now) {
        long time = f.lastModified();
        return f.isFile() && time > 0 && time <= now && now - time < MAX_AGE_MS && f.length() > 0 && f.length() <= MAX_BYTES;
    }

    synchronized String read(String key, long now) throws IOException {
        File f = file(key);
        if (!fresh(f, now)) { f.delete(); return ""; }
        try (RandomAccessFile input = new RandomAccessFile(f, "r")) {
            long bytes = input.length();
            if (bytes < 1 || bytes > MAX_BYTES) return "";
            byte[] content = new byte[(int) bytes];
            input.readFully(content);
            String value = new String(content, StandardCharsets.US_ASCII);
            return IMAGE.matcher(value).matches() ? value : "";
        }
    }

    synchronized void write(String key, String image, long now) throws IOException {
        File out = file(key);
        if (image == null || image.length() > MAX_BYTES || !IMAGE.matcher(image).matches()) throw new IllegalArgumentException("Invalid thumbnail");
        if (!folder.isDirectory() && !folder.mkdirs()) throw new IOException("Cannot create thumbnail cache");
        // Preview writes can be interrupted safely: readers reject incomplete data at the next read.
        try (RandomAccessFile output = new RandomAccessFile(out, "rw")) {
            output.setLength(0);
            output.write(image.getBytes(StandardCharsets.US_ASCII));
        }
        out.setLastModified(now);
        prune(now);
    }

    synchronized void prune(long now) {
        File[] entries = folder.listFiles((parent, name) -> NAME.matcher(name).matches());
        if (entries == null) return;
        Arrays.sort(entries, Comparator.comparingLong(File::lastModified).reversed());
        long total = 0;
        int count = 0;
        for (File entry : entries) {
            long size = entry.length();
            if (!fresh(entry, now) || count >= MAX_ENTRIES || total + size > MAX_TOTAL) {
                entry.delete();
            } else {
                count++;
                total += size;
            }
        }
    }
}
