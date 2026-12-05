package com.sulzhu.aihome;

import java.nio.charset.StandardCharsets;

public class PhoneTextFilesSmoke {
    private static void check(boolean result) {
        if (!result) throw new AssertionError();
    }
    private static void rejects(Runnable work) {
        try { work.run(); } catch (IllegalArgumentException expected) { return; }
        throw new AssertionError("expected invalid operation to fail");
    }
    public static void main(String[] args) throws Exception {
        check(PhoneTextFiles.fileName("备忘-2026.md").equals("备忘-2026.md"));
        for (String bad : new String[]{"../a.txt","子目录/a.txt","a.html","%2e.txt","a.txt\n","_qijian_recovery_a.txt"}) {
            rejects(() -> PhoneTextFiles.fileName(bad));
        }
        check(!PhoneTextFiles.folder("助手甲").equals(PhoneTextFiles.folder("助手乙")));
        check(!PhoneTextFiles.folder("assistant-a").equals(PhoneTextFiles.folder("../assistant-a")));
        check(new String(PhoneTextFiles.replace("老内容：甲","甲","乙"),StandardCharsets.UTF_8).equals("老内容：乙"));
        rejects(() -> PhoneTextFiles.replace("甲甲","甲","乙"));
        rejects(() -> PhoneTextFiles.replace("甲","不存在","乙"));
        rejects(() -> PhoneTextFiles.textBytes("字".repeat(22000)));
        System.out.println("PhoneTextFiles native rules passed");
    }
}
