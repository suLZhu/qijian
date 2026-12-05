package com.sulzhu.aihome;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.regex.Pattern;

/** File-name and edit rules shared by every native operation. Paths are never caller-controlled. */
final class PhoneTextFiles {
    static final int MAX_BYTES = 64 * 1024;
    static final int READ_CHARS = 2000;
    private static final Pattern NAME = Pattern.compile("[\\p{L}\\p{N}][\\p{L}\\p{N}\\p{M} _.-]{0,67}\\.(txt|md|json|csv)", Pattern.CASE_INSENSITIVE);

    private PhoneTextFiles() {}

    static String fileName(String name) {
        if (name == null || !NAME.matcher(name).matches() || name.contains("..") ||
            name.getBytes(StandardCharsets.UTF_8).length > 180) {
            throw new IllegalArgumentException("只能使用本助手目录内的 .txt、.md、.json 或 .csv 文件名，不可包含路径");
        }
        return name;
    }

    static String folder(String assistant) throws Exception {
        if (assistant == null || assistant.isEmpty() || assistant.length() > 128 ||
            assistant.chars().anyMatch(Character::isISOControl)) throw new IllegalArgumentException("助手标识无效");
        if (assistant.matches("[a-z0-9][a-z0-9_-]{0,63}")) return "id-" + assistant;
        byte[] hash = MessageDigest.getInstance("SHA-256").digest(assistant.getBytes(StandardCharsets.UTF_8));
        StringBuilder result = new StringBuilder("key-");
        for (int i=0; i<16; i++) result.append(String.format(Locale.ROOT,"%02x", hash[i] & 255));
        return result.toString();
    }

    static byte[] textBytes(String value) {
        if (value == null || value.length() > MAX_BYTES || value.indexOf('\0') >= 0)
            throw new IllegalArgumentException("文本无效或超过 64 KiB");
        byte[] bytes = value.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > MAX_BYTES || !new String(bytes,StandardCharsets.UTF_8).equals(value))
            throw new IllegalArgumentException("文本无效或超过 64 KiB");
        return bytes;
    }

    static byte[] replace(String current, String oldText, String newText) {
        textBytes(oldText);textBytes(newText);
        if (oldText.isEmpty()) throw new IllegalArgumentException("修改时必须提供一段不为空的准确原文");
        int at = current.indexOf(oldText);
        if (at < 0) throw new IllegalArgumentException("原文未匹配，文件未被改动");
        if (current.indexOf(oldText,at+1) >= 0) throw new IllegalArgumentException("原文出现多次，请提供更多上下文");
        return textBytes(current.substring(0,at) + newText + current.substring(at+oldText.length()));
    }
}
