package com.sulzhu.aihome;

import java.nio.file.Files;
import java.io.File;

public class ChatThumbnailStoreSmoke {
    private static void check(boolean condition) {
        if (!condition) throw new AssertionError();
    }
    public static void main(String[] args) throws Exception {
        final String a = String.format("%064x", 1), b = String.format("%064x", 2);
        final String img = "data:image/webp;base64,AAAA";
        final long now = System.currentTimeMillis();
        final File root = Files.createTempDirectory("qijian-thumb-test-").toFile();
        try {
            final File cache = new File(root, "chat-thumbnails");
            final File original = new File(root, "original.webp");
            Files.writeString(original.toPath(), "immutable");
            ChatThumbnailStore storage = new ChatThumbnailStore(cache);
            storage.write(a, img, now);
            check(new ChatThumbnailStore(cache).read(a, now + 1000).equals(img));
            check(storage.read(b, now).isEmpty());
            check(storage.read(a, now + ChatThumbnailStore.MAX_AGE_MS).isEmpty());
            check(!new File(cache, a + ".thumb").exists());
            for (int i = 1; i <= 83; i++) storage.write(String.format("%064x", i), img, now + i);
            check(cache.list().length == ChatThumbnailStore.MAX_ENTRIES);
            check(storage.read(a, now + 90).isEmpty());
            check(storage.read(String.format("%064x", 83), now + 90).equals(img));
            try { storage.read("../original.webp", now); throw new AssertionError(); }
            catch (IllegalArgumentException expected) {}
            storage.prune(now + ChatThumbnailStore.MAX_AGE_MS + 90);
            check(cache.list().length == 0 && Files.readString(original.toPath()).equals("immutable"));
            System.out.println("PASS native thumbnail retention and isolation");
        } finally {
            try (var paths = Files.walk(root.toPath())) {
                for (var path : paths.sorted(java.util.Comparator.reverseOrder()).toList()) Files.deleteIfExists(path);
            }
        }
    }
}
