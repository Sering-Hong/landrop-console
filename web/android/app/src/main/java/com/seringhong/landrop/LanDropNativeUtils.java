package com.seringhong.landrop;

import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * Pure-Java utility helpers for Android native storage and LAN networking.
 * Kept free of Android framework dependencies so it can be unit-tested on the JVM.
 */
public final class LanDropNativeUtils {

    public static final String DEFAULT_FILE_NAME = "file";
    private static final int MAX_FILE_NAME_LENGTH = 200;

    private static final String[] COMPOUND_EXTENSIONS = new String[] {
        ".tar.gz",
        ".tar.bz2",
        ".tar.xz",
        ".tar.zst",
        ".tar.lz",
        ".tar.lzma",
        ".tar.7z",
    };

    private LanDropNativeUtils() {}

    /** Backoff before the n-th (1-based) reconnect: 1s, 2s, 4s, 8s, 8s... about 23s for five tries. */
    public static long retryDelayMs(int attempt) {
        int shift = Math.min(Math.max(attempt, 1) - 1, 3);
        return 1000L << shift;
    }

    public static boolean isRetryableHttpStatus(int status) {
        return status == 408 || status == 429 || status >= 500;
    }

    /**
     * Sanitizes an untrusted filename for safe storage across SAF, MediaStore, and FAT/exFAT.
     * Strips path separators, ASCII control characters, leading dots, and trailing dots/spaces,
     * replaces reserved filesystem characters, and falls back to {@value #DEFAULT_FILE_NAME}.
     */
    public static String sanitizeFileName(String name) {
        if (name == null) {
            return DEFAULT_FILE_NAME;
        }

        StringBuilder sb = new StringBuilder(name.length());
        for (int i = 0; i < name.length(); i++) {
            char c = name.charAt(i);
            // Strip ASCII control characters and path separators
            if (c < 0x20 || c == 0x7F || c == '/' || c == '\\') {
                continue;
            }
            // Replace characters forbidden on FAT/exFAT/SAF external storage
            if (c == ':' || c == '*' || c == '?' || c == '"' || c == '<' || c == '>' || c == '|') {
                sb.append('_');
            } else {
                sb.append(c);
            }
        }

        String cleaned = sb.toString().trim();

        // Strip leading dots and whitespace
        int start = 0;
        while (start < cleaned.length() && (cleaned.charAt(start) == '.' || Character.isWhitespace(cleaned.charAt(start)))) {
            start++;
        }
        cleaned = cleaned.substring(start);

        // Strip trailing dots and whitespace
        int end = cleaned.length();
        while (end > 0 && (cleaned.charAt(end - 1) == '.' || Character.isWhitespace(cleaned.charAt(end - 1)))) {
            end--;
        }
        cleaned = cleaned.substring(0, end);

        if (cleaned.isEmpty()) {
            return DEFAULT_FILE_NAME;
        }

        if (cleaned.length() > MAX_FILE_NAME_LENGTH) {
            String[] parts = splitFileName(cleaned);
            String base = parts[0];
            String ext = parts[1];
            if (ext.length() < MAX_FILE_NAME_LENGTH - 1) {
                int maxBase = MAX_FILE_NAME_LENGTH - ext.length();
                cleaned = base.substring(0, Math.min(base.length(), maxBase)).trim() + ext;
            } else {
                cleaned = cleaned.substring(0, MAX_FILE_NAME_LENGTH);
            }
            if (cleaned.isEmpty() || cleaned.equals(ext)) {
                return DEFAULT_FILE_NAME + ext;
            }
        }

        return cleaned;
    }

    /**
     * Splits a filename into {@code [baseName, extension]} where {@code extension} includes
     * the leading dot (e.g. {@code ".jpg"} or {@code ".tar.gz"}), or {@code ""} if none.
     */
    public static String[] splitFileName(String name) {
        if (name == null || name.isEmpty()) {
            return new String[] { "", "" };
        }

        String lower = name.toLowerCase(Locale.ROOT);
        for (String compound : COMPOUND_EXTENSIONS) {
            if (lower.endsWith(compound) && name.length() > compound.length()) {
                int splitIdx = name.length() - compound.length();
                return new String[] { name.substring(0, splitIdx), name.substring(splitIdx) };
            }
        }

        int lastDot = name.lastIndexOf('.');
        if (lastDot > 0 && lastDot < name.length() - 1) {
            return new String[] { name.substring(0, lastDot), name.substring(lastDot) };
        }

        return new String[] { name, "" };
    }

    /**
     * Produces a unique filename against {@code existingNames} (case-insensitive for FAT/SAF)
     * by appending {@code " (1)"}, {@code " (2)"}, etc. before the file extension.
     */
    public static String dedupeFileName(String desiredName, Set<String> existingNames) {
        String safeName = sanitizeFileName(desiredName);
        if (existingNames == null || existingNames.isEmpty()) {
            return safeName;
        }

        Set<String> lowerExisting = new HashSet<>(existingNames.size());
        for (String existing : existingNames) {
            if (existing != null) {
                lowerExisting.add(existing.toLowerCase(Locale.ROOT));
            }
        }

        if (!lowerExisting.contains(safeName.toLowerCase(Locale.ROOT))) {
            return safeName;
        }

        String[] parts = splitFileName(safeName);
        String base = parts[0];
        String ext = parts[1];

        for (int index = 1; ; index++) {
            String candidate = base + " (" + index + ")" + ext;
            if (!lowerExisting.contains(candidate.toLowerCase(Locale.ROOT))) {
                return candidate;
            }
        }
    }

    /**
     * Formats an Android SAF tree document ID into a user-friendly Chinese path label.
     * Examples:
     * - {@code "primary:Download/LanDrop"} -> {@code "内部存储/Download/LanDrop"}
     * - {@code "1A2B-3C4D:Movies"} -> {@code "SD卡/Movies"}
     * - {@code "primary:"} -> {@code "内部存储根目录"}
     */
    public static String formatTreeUriDisplayPath(String treeDocId) {
        if (treeDocId == null || treeDocId.trim().isEmpty()) {
            return "已选目录";
        }

        String trimmed = treeDocId.trim();
        int colonIdx = trimmed.indexOf(':');
        if (colonIdx < 0) {
            return trimmed;
        }

        String volume = trimmed.substring(0, colonIdx).trim();
        String relative = trimSlashes(trimmed.substring(colonIdx + 1));

        if ("primary".equalsIgnoreCase(volume)) {
            return relative.isEmpty() ? "内部存储根目录" : "内部存储/" + relative;
        }
        if ("home".equalsIgnoreCase(volume)) {
            return relative.isEmpty() ? "内部存储/Documents" : "内部存储/Documents/" + relative;
        }
        return relative.isEmpty() ? "SD卡根目录" : "SD卡/" + relative;
    }

    /**
     * Returns {@code true} iff {@code ip} is a valid RFC1918 private LAN IPv4 address:
     * {@code 10.0.0.0/8}, {@code 172.16.0.0/12}, or {@code 192.168.0.0/16}.
     * Rejects loopback ({@code 127.x}), link-local ({@code 169.254.x}),
     * benchmark/VPN ({@code 198.18-19.x}), public, multicast, and malformed addresses.
     */
    public static boolean isPrivateLanIpv4(String ip) {
        int[] octets = parseIpv4Octets(ip);
        if (octets == null) {
            return false;
        }
        int a = octets[0];
        int b = octets[1];

        if (a == 10) {
            return true;
        }
        if (a == 172 && b >= 16 && b <= 31) {
            return true;
        }
        return a == 192 && b == 168;
    }

    /**
     * Extracts the {@code "a.b.c."} /24 subnet prefix from a valid IPv4 address,
     * or returns {@code null} if {@code ip} is not a valid IPv4 address.
     */
    public static String computeSubnetPrefix(String ip) {
        int[] octets = parseIpv4Octets(ip);
        if (octets == null) {
            return null;
        }
        return octets[0] + "." + octets[1] + "." + octets[2] + ".";
    }

    private static int[] parseIpv4Octets(String ip) {
        if (ip == null || ip.isEmpty()) {
            return null;
        }
        String[] parts = ip.split("\\.", -1);
        if (parts.length != 4) {
            return null;
        }
        int[] octets = new int[4];
        for (int i = 0; i < 4; i++) {
            String part = parts[i];
            if (part.isEmpty() || part.length() > 3) {
                return null;
            }
            int value = 0;
            for (int j = 0; j < part.length(); j++) {
                char c = part.charAt(j);
                if (c < '0' || c > '9') {
                    return null;
                }
                value = value * 10 + (c - '0');
            }
            if (value > 255) {
                return null;
            }
            octets[i] = value;
        }
        return octets;
    }

    private static String trimSlashes(String value) {
        int start = 0;
        int end = value.length();
        while (start < end && value.charAt(start) == '/') {
            start++;
        }
        while (end > start && value.charAt(end - 1) == '/') {
            end--;
        }
        return value.substring(start, end);
    }
}
