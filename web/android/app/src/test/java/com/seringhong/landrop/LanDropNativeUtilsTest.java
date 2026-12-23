package com.seringhong.landrop;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import org.junit.Test;

public class LanDropNativeUtilsTest {

    @Test
    public void retryPolicy_backsOffAndSkipsPermanentErrors() {
        assertEquals(1000L, LanDropNativeUtils.retryDelayMs(1));
        assertEquals(4000L, LanDropNativeUtils.retryDelayMs(3));
        assertEquals(8000L, LanDropNativeUtils.retryDelayMs(4));
        assertEquals(8000L, LanDropNativeUtils.retryDelayMs(50));
        assertTrue(LanDropNativeUtils.isRetryableHttpStatus(503));
        assertTrue(LanDropNativeUtils.isRetryableHttpStatus(429));
        assertFalse(LanDropNativeUtils.isRetryableHttpStatus(401));
        assertFalse(LanDropNativeUtils.isRetryableHttpStatus(404));
    }

    @Test
    public void sanitizeFileName_handlesNormalAndUnsafeInputs() {
        assertEquals("report.pdf", LanDropNativeUtils.sanitizeFileName("report.pdf"));
        assertEquals("中文测试 (1).png", LanDropNativeUtils.sanitizeFileName("中文测试 (1).png"));
        assertEquals("etcpasswd", LanDropNativeUtils.sanitizeFileName("../../etc/passwd"));
        assertEquals("dirfile.txt", LanDropNativeUtils.sanitizeFileName("dir\\file.txt"));
        assertEquals("helloworld.txt", LanDropNativeUtils.sanitizeFileName("hello\u0000\n\r\t\u001F\u007Fworld.txt"));
        assertEquals("a_b_c_d_e_f_g.jpg", LanDropNativeUtils.sanitizeFileName("a:b*c?d\"e<f>g.jpg"));
        assertEquals("hidden", LanDropNativeUtils.sanitizeFileName("...hidden"));
        assertEquals("trimmed", LanDropNativeUtils.sanitizeFileName("  ..trimmed..  "));
        assertEquals("file", LanDropNativeUtils.sanitizeFileName(null));
        assertEquals("file", LanDropNativeUtils.sanitizeFileName(""));
        assertEquals("file", LanDropNativeUtils.sanitizeFileName("   "));
        assertEquals("file", LanDropNativeUtils.sanitizeFileName("..."));
        assertEquals("file", LanDropNativeUtils.sanitizeFileName("///\\\\\\"));
    }

    @Test
    public void sanitizeFileName_truncatesOverlongNamesKeepingExtension() {
        StringBuilder longBase = new StringBuilder();
        for (int i = 0; i < 250; i++) {
            longBase.append('a');
        }
        String sanitized = LanDropNativeUtils.sanitizeFileName(longBase + ".tar.gz");
        assertTrue(sanitized.length() <= 200);
        assertTrue(sanitized.endsWith(".tar.gz"));
    }

    @Test
    public void splitFileName_handlesSimpleCompoundAndNoExtension() {
        assertArrayEquals(new String[] { "photo", ".jpg" }, LanDropNativeUtils.splitFileName("photo.jpg"));
        assertArrayEquals(new String[] { "backup", ".tar.gz" }, LanDropNativeUtils.splitFileName("backup.tar.gz"));
        assertArrayEquals(new String[] { "archive", ".TAR.XZ" }, LanDropNativeUtils.splitFileName("archive.TAR.XZ"));
        assertArrayEquals(new String[] { "my.doc.v2", ".pdf" }, LanDropNativeUtils.splitFileName("my.doc.v2.pdf"));
        assertArrayEquals(new String[] { "README", "" }, LanDropNativeUtils.splitFileName("README"));
        assertArrayEquals(new String[] { ".env", "" }, LanDropNativeUtils.splitFileName(".env"));
        assertArrayEquals(new String[] { "", "" }, LanDropNativeUtils.splitFileName(null));
        assertArrayEquals(new String[] { "", "" }, LanDropNativeUtils.splitFileName(""));
    }

    @Test
    public void dedupeFileName_appendsCounterAndIsCaseInsensitive() {
        assertEquals("photo.jpg", LanDropNativeUtils.dedupeFileName("photo.jpg", Collections.emptySet()));
        assertEquals("photo.jpg", LanDropNativeUtils.dedupeFileName("photo.jpg", null));

        Set<String> existing = new HashSet<>(Arrays.asList("photo.jpg", "photo (1).jpg"));
        assertEquals("photo (2).jpg", LanDropNativeUtils.dedupeFileName("photo.jpg", existing));
        assertEquals("Photo (2).JPG", LanDropNativeUtils.dedupeFileName("Photo.JPG", existing));

        Set<String> archiveSet = new HashSet<>(Collections.singletonList("backup.tar.gz"));
        assertEquals("backup (1).tar.gz", LanDropNativeUtils.dedupeFileName("backup.tar.gz", archiveSet));

        Set<String> noExtSet = new HashSet<>(Collections.singletonList("README"));
        assertEquals("README (1)", LanDropNativeUtils.dedupeFileName("README", noExtSet));
    }

    @Test
    public void formatTreeUriDisplayPath_formatsPrimarySdAndHomeVolumes() {
        assertEquals("内部存储/Download/LanDrop", LanDropNativeUtils.formatTreeUriDisplayPath("primary:Download/LanDrop"));
        assertEquals("内部存储根目录", LanDropNativeUtils.formatTreeUriDisplayPath("primary:"));
        assertEquals("SD卡/Movies", LanDropNativeUtils.formatTreeUriDisplayPath("1A2B-3C4D:Movies"));
        assertEquals("SD卡根目录", LanDropNativeUtils.formatTreeUriDisplayPath("1A2B-3C4D:"));
        assertEquals("内部存储/Documents/Work", LanDropNativeUtils.formatTreeUriDisplayPath("home:Work"));
        assertEquals("内部存储/Documents", LanDropNativeUtils.formatTreeUriDisplayPath("home:"));
        assertEquals("已选目录", LanDropNativeUtils.formatTreeUriDisplayPath(null));
        assertEquals("已选目录", LanDropNativeUtils.formatTreeUriDisplayPath("   "));
    }

    @Test
    public void isPrivateLanIpv4_matchesOnlyRfc1918Ranges() {
        assertTrue(LanDropNativeUtils.isPrivateLanIpv4("192.168.0.1"));
        assertTrue(LanDropNativeUtils.isPrivateLanIpv4("192.168.31.120"));
        assertTrue(LanDropNativeUtils.isPrivateLanIpv4("10.0.0.1"));
        assertTrue(LanDropNativeUtils.isPrivateLanIpv4("10.255.255.254"));
        assertTrue(LanDropNativeUtils.isPrivateLanIpv4("172.16.0.1"));
        assertTrue(LanDropNativeUtils.isPrivateLanIpv4("172.31.255.254"));

        assertFalse(LanDropNativeUtils.isPrivateLanIpv4("127.0.0.1"));
        assertFalse(LanDropNativeUtils.isPrivateLanIpv4("169.254.12.34"));
        assertFalse(LanDropNativeUtils.isPrivateLanIpv4("198.18.0.1"));
        assertFalse(LanDropNativeUtils.isPrivateLanIpv4("198.19.255.1"));
        assertFalse(LanDropNativeUtils.isPrivateLanIpv4("172.15.255.255"));
        assertFalse(LanDropNativeUtils.isPrivateLanIpv4("172.32.0.1"));
        assertFalse(LanDropNativeUtils.isPrivateLanIpv4("8.8.8.8"));
        assertFalse(LanDropNativeUtils.isPrivateLanIpv4("224.0.0.167"));
        assertFalse(LanDropNativeUtils.isPrivateLanIpv4("0.0.0.0"));
        assertFalse(LanDropNativeUtils.isPrivateLanIpv4("192.168.1.256"));
        assertFalse(LanDropNativeUtils.isPrivateLanIpv4("fe80::1"));
        assertFalse(LanDropNativeUtils.isPrivateLanIpv4(""));
        assertFalse(LanDropNativeUtils.isPrivateLanIpv4(null));
    }

    @Test
    public void computeSubnetPrefix_extractsSlash24Prefix() {
        assertEquals("192.168.1.", LanDropNativeUtils.computeSubnetPrefix("192.168.1.42"));
        assertEquals("10.0.5.", LanDropNativeUtils.computeSubnetPrefix("10.0.5.12"));
        assertEquals("172.16.8.", LanDropNativeUtils.computeSubnetPrefix("172.16.8.1"));
        assertNull(LanDropNativeUtils.computeSubnetPrefix("192.168.1"));
        assertNull(LanDropNativeUtils.computeSubnetPrefix("192.168.1.999"));
        assertNull(LanDropNativeUtils.computeSubnetPrefix("not-an-ip"));
        assertNull(LanDropNativeUtils.computeSubnetPrefix(null));
    }
}
