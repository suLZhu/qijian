package com.sulzhu.aihome;

import android.app.AppOpsManager;
import android.app.KeyguardManager;
import android.app.usage.UsageEvents;
import android.app.usage.UsageStatsManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.os.PowerManager;
import android.os.Process;
import android.os.SystemClock;
import android.provider.Settings;
import android.telecom.TelecomManager;
import java.util.Calendar;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/** Local opt-in rules. Foreground observations are ephemeral and contain no window contents. */
final class AutonomousAppLock {
    static final long MIN_FOREGROUND = 20_000L; // 切应用重锁不被 60 秒门槛稀释
    private static final long COOLDOWN = 30 * 60_000L;
    private static final long DAY = 24 * 60 * 60_000L;
    private static final String KEYS = "aihome.applock.autonomy";
    private static String foreground = "", session = "";
    private static long foregroundElapsed, foregroundWall;

    private AutonomousAppLock() {}

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences(KEYS, Context.MODE_PRIVATE); }
    static boolean enabled(Context c) { return !owners(c).isEmpty(); }
    // 双人名单分开存：packages.<owner> 各自勾选，owners 是已开启的人，
    // assistant 是主执法者（能锁的开启者优先）。旧版共享 packages/assistant
    // 只作迁移来源：首次读到时归到旧 assistant 名下，不再双人共用覆盖。
    static java.util.Set<String> owners(Context c) {
        java.util.Set<String> out = new HashSet<>(prefs(c).getStringSet("owners", Collections.emptySet()));
        // 迁移：没有 owners 键的旧状态，enabled+assistant 就是开启者。
        if (out.isEmpty() && !prefs(c).contains("owners") && prefs(c).getBoolean("enabled", false)) {
            String legacy = prefs(c).getString("assistant", "");
            if (!legacy.isEmpty()) out.add(legacy);
        }
        return out;
    }
    static boolean isOwner(Context c,String owner){ return owner!=null && owners(c).contains(owner); }
    static String assistant(Context c) {
        java.util.Set<String> on=owners(c);
        for (String id : on) if (canLock(id)) return id;
        if (!on.isEmpty()) return on.iterator().next();
        return prefs(c).getString("assistant", "");
    }
    static java.util.Set<String> selectedOwners(Context c) {
        java.util.Set<String> out=new HashSet<>();
        for (String key : prefs(c).getAll().keySet())
            if (key.startsWith("packages.")) out.add(key.substring("packages.".length()));
        String legacy=prefs(c).getString("assistant", "");
        if (out.isEmpty() && !legacy.isEmpty() && !prefs(c).getStringSet("packages", Collections.emptySet()).isEmpty()) out.add(legacy);
        return out;
    }
    static java.util.Set<String> packagesFor(Context c, String owner) {
        if (owner == null || owner.isEmpty()) return Collections.emptySet();
        if (prefs(c).contains("packages." + owner))
            return new HashSet<>(prefs(c).getStringSet("packages." + owner, Collections.emptySet()));
        // 迁移：旧共享名单只归旧 assistant 一人。
        if (owner.equals(prefs(c).getString("assistant", "")) && selectedOwners(c).size() <= 1)
            return new HashSet<>(prefs(c).getStringSet("packages", Collections.emptySet()));
        return Collections.emptySet();
    }
    static String lockMessage(Context c){ return prefs(c).getString("lockMessage",""); }
    static String lockOwner(Context c){ return prefs(c).getString("lockOwner",""); }
    static String lockEmotion(Context c){ return prefs(c).getString("lockEmotion",""); }
    static String lockReason(Context c){ return prefs(c).getString("lockReason",""); }
    static int playClicks(Context c){ return prefs(c).getInt("playClicks",0); }
    static boolean playEnabled(Context c){ return prefs(c).getBoolean("playEnabled",false); }
    // 分助手权限：晏未晞可锁定，言朔仅解锁（原生层硬闸，精确 ID 不用子串，
    // 免得 "x-yanweixi-y" 之类仿冒 ID 拿到锁权）。
    static boolean canLock(String owner){ return "assistant-yanweixi".equals(owner); }
    static boolean canUnlock(String owner){ return canLock(owner) || "assistant-yanshuo".equals(owner); }
    static synchronized void setPlayProfile(Context c,String id,String name,String avatar,String face,String emotion){
        prefs(c).edit().putString("profile."+id+".name",clean(name,24)).putString("profile."+id+".avatar",avatar==null?"":avatar)
            .putString("profile."+id+".face",clean(face,8)).putString("profile."+id+".emotion",clean(emotion,16)).apply();
    }
    // 称呼走身份卡同步下来；没给就不带称呼，绝不写死昵称。
    static synchronized void setCallName(Context c,String callName){ prefs(c).edit().putString("callName",clean(callName,20)).apply(); }
    static String callName(Context c){ return prefs(c).getString("callName",""); }
    static String profile(Context c,String id,String field){ return prefs(c).getString("profile."+id+"."+field,""); }
    static synchronized void setPlayEnabled(Context c,boolean on){ prefs(c).edit().putBoolean("playEnabled",on).apply(); }
    static synchronized int bumpPlayClicks(Context c){ int n=playClicks(c)+1; prefs(c).edit().putInt("playClicks",n).apply(); return n; }
    static String clean(String v,int max){ if(v==null)return ""; String t=v.replaceAll("[\\u0000-\\u001f\\u007f]"," ").trim(); return t.length()>max?t.substring(0,max):t; }
    static synchronized void audit(Context c,String action,String owner,String pkg,boolean ok){ audit(c,action,owner,pkg,ok,""); }
    static synchronized void audit(Context c,String action,String owner,String pkg,boolean ok,String by){
        try{ org.json.JSONArray rows=new org.json.JSONArray(prefs(c).getString("audit","[]"));
            rows.put(new org.json.JSONObject().put("id","audit-"+System.currentTimeMillis()+"-"+UUID.randomUUID().toString().substring(0,8)).put("at",System.currentTimeMillis()).put("action",action).put("assistantId",owner==null?"":owner).put("app",label(c,pkg)).put("ok",ok).put("by",by==null?"":by));
            while(rows.length()>100)rows.remove(0);
            prefs(c).edit().putString("audit",rows.toString()).apply();
        }catch(Exception ignored){}
    }
    static String auditJson(Context c){ return prefs(c).getString("audit","[]"); }
    static synchronized void stashLockEvent(Context c,String json){ prefs(c).edit().putString("pendingLockEvent",json).apply(); }
    static synchronized String consumeLockEvent(Context c){ String v=prefs(c).getString("pendingLockEvent",""); if(!v.isEmpty())prefs(c).edit().remove("pendingLockEvent").apply(); return v; }
    /** 已开启者的名单并集（前台观察/eligible 用）；执法再按本人名单核。 */
    static Set<String> packages(Context c) {
        Set<String> out=new HashSet<>();
        for (String owner : owners(c)) out.addAll(packagesFor(c, owner));
        return out;
    }

    private static int boot(Context c) {
        try { return Settings.Global.getInt(c.getContentResolver(), Settings.Global.BOOT_COUNT, -1); }
        catch (RuntimeException e) { return -1; }
    }

    static boolean interactive(Context c) {
        PowerManager power = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
        KeyguardManager keyguard = (KeyguardManager) c.getSystemService(Context.KEYGUARD_SERVICE);
        return power != null && power.isInteractive() && keyguard != null && !keyguard.isKeyguardLocked();
    }

    static boolean usageAccess(Context c) {
        try {
            AppOpsManager ops = (AppOpsManager) c.getSystemService(Context.APP_OPS_SERVICE);
            return ops != null && ops.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), c.getPackageName()) == AppOpsManager.MODE_ALLOWED;
        } catch (RuntimeException e) { return false; }
    }

    static boolean allowed(Context c, String pkg) {
        if (pkg == null || pkg.isEmpty() || c.getPackageName().equals(pkg) || AppLockStore.excluded(c).contains(pkg)) return false;
        try {
            PackageManager pm = c.getPackageManager();
            ApplicationInfo ai = pm.getApplicationInfo(pkg, 0);
            if ((ai.flags & (ApplicationInfo.FLAG_SYSTEM | ApplicationInfo.FLAG_UPDATED_SYSTEM_APP)) != 0
                || pm.getLaunchIntentForPackage(pkg) == null) return false;
            Intent home = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME);
            for (ResolveInfo item : pm.queryIntentActivities(home, 0)) {
                if (item.activityInfo != null && pkg.equals(item.activityInfo.packageName)) return false;
            }
            return pm.resolveActivity(home.setPackage(pkg), 0) == null && !isDialer(c, pkg);
        } catch (Exception e) { return false; }
    }

    private static boolean isDialer(Context c, String pkg) {
        TelecomManager telecom = (TelecomManager) c.getSystemService(Context.TELECOM_SERVICE);
        if (telecom == null || pkg.equals(telecom.getDefaultDialerPackage())) return true;
        return c.getPackageManager().resolveActivity(new Intent(Intent.ACTION_DIAL).setPackage(pkg), 0) != null;
    }

    static String label(Context c, String pkg) {
        try {
            PackageManager pm = c.getPackageManager();
            return pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString();
        } catch (Exception e) { return pkg; }
    }

    static synchronized boolean configure(Context c, String owner, Set<String> selected, boolean on) {
        // 语义：保存本人勾选 + 设置本人开关。关着保存勾选就是真保存
        // （不再假成功/清名单），关开关只关自己，不动另一人的名单与锁。
        if (owner == null || owner.trim().isEmpty() || owner.length() > 128 || selected == null) return false;
        boolean unchangedSelection = packagesFor(c, owner).equals(selected);
        // 名单超 64 上限（legacy 合并可超）：新勾选超限拒绝，但
        // 原样关开关/保存存量不许被上限锁死关不掉。
        if (selected.size() > 64 && !unchangedSelection && on) return false;
        if (on && (selected.isEmpty() || !AppLockStore.hasPin(c) || !AppLockStore.accessibilityEnabled(c) || !usageAccess(c) || boot(c) < 0)) return false;
        boolean ownerWasOn = owners(c).contains(owner);
        // 新勾选必须都可选；原样关开关时不因应用已卸载/变系统应用而关不掉。
        if (!unchangedSelection) for (String pkg : selected) if (!allowed(c, pkg)) return false;
        String active = lockedPackage(c);
        String activeOwner = lockOwner(c);
        java.util.Set<String> nextOwners = owners(c);
        if (on) nextOwners.add(owner); else nextOwners.remove(owner);
        SharedPreferences.Editor edit = prefs(c).edit();
        // 先把旧共享名单落到旧 assistant 名下，再删旧键，另一人先保存也不吞名单。
        String legacyOwner = prefs(c).getString("assistant", "");
        java.util.Set<String> legacyPackages =
            prefs(c).getStringSet("packages", Collections.emptySet());
        // legacy 名单超限（P2）：迁移/合并都封顶 64，溢出部分
        // 留在旧 "packages" 键不删，等名单腾出空位再并入，不吞。
        java.util.Set<String> legacyOverflow = new HashSet<>();
        if (!legacyOwner.isEmpty() && !prefs(c).contains("packages." + legacyOwner)) {
            java.util.Set<String> migrated = new HashSet<>();
            for (String pkg : legacyPackages) {
                if (migrated.size() < 64) migrated.add(pkg); else legacyOverflow.add(pkg);
            }
            edit.putStringSet("packages." + legacyOwner, migrated);
        }
        java.util.Set<String> storedSelection = new HashSet<>(selected);
        // 旧共享名单无 owner 时不删（残留 P1）：并入本次保存者名下保留，
        // 不因迁移信息缺失把名单吞掉。
        // 空名单保存=清除意图，不并入旧名单复活；并入项也须过可选校验。
        boolean mergedLegacy = false;
        if (legacyOwner.isEmpty() && !legacyPackages.isEmpty() && !selected.isEmpty()) {
            for (String pkg : legacyPackages) {
                if (!allowed(c, pkg)) continue;
                if (storedSelection.size() < 64) storedSelection.add(pkg);
                else legacyOverflow.add(pkg);
            }
            mergedLegacy = legacyOverflow.isEmpty();
        }
        edit.putStringSet("packages." + owner, storedSelection)
            .putStringSet("owners", nextOwners)
            .putBoolean("enabled", !nextOwners.isEmpty());
        // 旧名单未被任何人认领（空保存/全不可选）时保留旧键不删，
        // 等有人保存非空名单再并入；已认领或本有 owner 才删。
        if (!legacyOverflow.isEmpty()) edit.putStringSet("packages", legacyOverflow);
        else if (!legacyOwner.isEmpty() || legacyPackages.isEmpty() || mergedLegacy)
            edit.remove("packages");
        // 本人关开关或把正锁的应用移出本人名单，才解这把锁；另一人改名单不连带。
        if (!active.isEmpty() && owner.equals(activeOwner) && (!on || !selected.contains(active))) {
            unbindLock(edit);
            setCooldown(c, edit, active);
        }
        edit.apply();
        // 主执法者随开启集合变，assistant 旧键只留迁移/兜底。
        String primary = assistant(c);
        if (!primary.isEmpty()) prefs(c).edit().putString("assistant", primary).apply();
        // 只在本人名单/开关真变化时清观察（残留 P1）：另一人保存配置
        // 不重置正在执法者的前台计时/session。
        if (!unchangedSelection || on != ownerWasOn
                || !packages(c).contains(foreground)) clearObservation();
        return true;
    }

    static synchronized void clearObservation() {
        foreground = "";
        session = "";
        foregroundElapsed = 0L;
        foregroundWall = 0L;
    }

    static synchronized void observe(Context c, String pkg) {
        if (!interactive(c) || !enabled(c) || !packages(c).contains(pkg)) {
            clearObservation();
            return;
        }
        if (pkg.equals(foreground)) return;
        foreground = pkg;
        foregroundElapsed = SystemClock.elapsedRealtime();
        foregroundWall = System.currentTimeMillis();
        session = UUID.randomUUID().toString();
    }

    static synchronized String observedPackage() { return foreground; }
    static synchronized String session() { return session; }
    static synchronized long foregroundSince() { return foregroundWall; }

    static synchronized long remaining(Context c, String pkg) {
        if (pkg == null || pkg.isEmpty() || !enabled(c) || !AppLockStore.hasPin(c)
            || !AppLockStore.accessibilityEnabled(c) || AppLockStore.excluded(c).contains(pkg)) return 0L;
        SharedPreferences p = prefs(c);
        int currentBoot = boot(c);
        if (!pkg.equals(p.getString("lockedPkg", "")) || currentBoot < 0 || p.getInt("lockBoot", -1) != currentBoot) return 0L;
        long left = p.getLong("lockEnd", 0L) - SystemClock.elapsedRealtime();
        return left > 0L && left <= 30 * 60_000L ? left : 0L;
    }

    static synchronized String lockedPackage(Context c) {
        String pkg = prefs(c).getString("lockedPkg", "");
        return remaining(c, pkg) > 0L ? pkg : "";
    }

    static long lockedUntil(Context c, String pkg) {
        long left = remaining(c, pkg);
        return left > 0L ? System.currentTimeMillis() + left : 0L;
    }

    static synchronized boolean eligible(Context c, String pkg) {
        if (pkg == null || pkg.isEmpty() || !pkg.equals(foreground) || session.isEmpty()
            || SystemClock.elapsedRealtime() - foregroundElapsed < MIN_FOREGROUND || !enabled(c)
            || !AppLockStore.hasPin(c) || !AppLockStore.accessibilityEnabled(c) || !usageAccess(c) || !interactive(c)
            || !packages(c).contains(pkg) || !allowed(c, pkg) || !lockedPackage(c).isEmpty()
            || AppLockStore.unlockedUntil(c, pkg) > System.currentTimeMillis()) return false;
        return !cooling(c, pkg);
    }

    static synchronized boolean apply(Context c, String owner, String pkg, String token, int minutes) {
        boolean ok = (minutes == 10 || minutes == 20 || minutes == 30) && canLock(owner) && isOwner(c,owner)
            && packagesFor(c, owner).contains(pkg) && session.equals(token) && eligible(c, pkg) && storeLock(c, pkg, minutes);
        if (ok) prefs(c).edit().putString("lockOwner",owner).putInt("playClicks",0).apply();
        audit(c,"lock",owner,pkg,ok,"sentinel");
        return ok;
    }

    /** An authorized chat tool schedules one temporary lock for the next launch.
     * The background path still requires the active foreground observation. */
    static synchronized boolean applyFromChat(Context c, String owner, String app, int minutes) {
        if ((minutes != 10 && minutes != 20 && minutes != 30) || owner.isEmpty() || !canLock(owner) || !isOwner(c,owner)
            || app.trim().isEmpty() || app.length() > 40 || !enabled(c) || !AppLockService.connected()
            || !AppLockStore.hasPin(c) || !AppLockStore.accessibilityEnabled(c) || !usageAccess(c) || !interactive(c)
            || !lockedPackage(c).isEmpty()) { audit(c,"lock",owner,app,false,"chat"); return false; }
        String target = "";
        for (String pkg : packagesFor(c, owner)) {
            if (!app.equalsIgnoreCase(pkg) && !app.equalsIgnoreCase(label(c, pkg).trim())) continue;
            if (!target.isEmpty()) return false; // Never guess between identical app labels.
            target = pkg;
        }
        boolean ok = allowed(c, target) && !AppLockStore.isLocked(c, target)
            && AppLockStore.unlockedUntil(c, target) <= System.currentTimeMillis() && !cooling(c, target)
            && storeLock(c, target, minutes);
        if (ok) prefs(c).edit().putString("lockOwner",owner).putInt("playClicks",0).apply();
        audit(c,"lock",owner,target.isEmpty()?app:target,ok,"chat");
        return ok;
    }

    static synchronized boolean storeLockMessage(Context c,String message){ return storeLockMessage(c,message,"",""); }
    static synchronized boolean storeLockMessage(Context c,String message,String emotion,String reason){
        prefs(c).edit().putString("lockMessage",clean(message,120)).putString("lockEmotion",clean(emotion,16)).putString("lockReason",clean(reason,60)).apply(); return true;
    }
    private static boolean storeLock(Context c, String pkg, int minutes) {
        int currentBoot = boot(c);
        if (currentBoot < 0) return false;
        long end = SystemClock.elapsedRealtime() + minutes * 60_000L;
        SharedPreferences.Editor edit = prefs(c).edit().putString("lockedPkg", pkg)
            .putLong("lockEnd", end).putInt("lockBoot", currentBoot);
        edit.putLong("cooldown." + pkg, end + COOLDOWN).putInt("coolBoot." + pkg, currentBoot).apply();
        clearObservation();
        return true;
    }

    static synchronized boolean release(Context c, String owner, String pkg) {
        String locker = lockOwner(c);
        boolean ok=canUnlock(owner) && releaseAfterPin(c, pkg);
        audit(c,"unlock",owner,pkg,ok,!locker.isEmpty() && !locker.equals(owner) ? "cross" : "self");
        return ok;
    }

    /** Called only after native PIN verification or a matched owner release. */
    static synchronized boolean releaseAfterPin(Context c, String pkg) {
        if (remaining(c, pkg) <= 0L) return false;
        SharedPreferences.Editor edit = prefs(c).edit();
        unbindLock(edit);
        setCooldown(c, edit, pkg);
        edit.apply();
        clearObservation();
        return true;
    }

    private static void unbindLock(SharedPreferences.Editor edit) { edit.remove("lockedPkg").remove("lockEnd").remove("lockBoot").remove("lockMessage").remove("lockOwner").remove("lockEmotion").remove("lockReason").remove("playClicks"); }

    private static void setCooldown(Context c, SharedPreferences.Editor edit, String pkg) {
        edit.putInt("coolBoot." + pkg, boot(c)).putLong("cooldown." + pkg, SystemClock.elapsedRealtime() + COOLDOWN);
    }

    private static boolean cooling(Context c, String pkg) {
        SharedPreferences p = prefs(c);
        int currentBoot = boot(c);
        return currentBoot < 0 || (currentBoot == p.getInt("coolBoot." + pkg, -1)
            && SystemClock.elapsedRealtime() < p.getLong("cooldown." + pkg, 0L));
    }

    /** Daily launcher-app foreground time. Raw system events never leave this method. */
    static Map<String, Long> todayUsage(Context c, Set<String> wanted) {
        Map<String, Long> totals = new HashMap<>();
        if (wanted.isEmpty() || !usageAccess(c)) return totals;
        for (String pkg : wanted) totals.put(pkg, 0L);
        try {
            UsageStatsManager manager = (UsageStatsManager) c.getSystemService(Context.USAGE_STATS_SERVICE);
            if (manager == null) return Collections.emptyMap();
            Calendar date = Calendar.getInstance();
            date.set(Calendar.HOUR_OF_DAY, 0);
            date.set(Calendar.MINUTE, 0);
            date.set(Calendar.SECOND, 0);
            date.set(Calendar.MILLISECOND, 0);
            long midnight = date.getTimeInMillis(), now = System.currentTimeMillis();
            UsageEvents history = manager.queryEvents(midnight - DAY, now);
            if (history == null) return Collections.emptyMap();
            // Multiple activities of one package may overlap. Merge their intervals by instance/class, then count once.
            Map<String, Set<String>> open = new HashMap<>();
            Map<String, Long> started = new HashMap<>();
            UsageEvents.Event event = new UsageEvents.Event();
            boolean screenOn = true, keyguardShown = false;
            while (history.hasNextEvent()) {
                history.getNextEvent(event);
                String pkg = event.getPackageName();
                int type = event.getEventType();
                long timestamp = event.getTimeStamp();
                if (type == UsageEvents.Event.DEVICE_SHUTDOWN || type == UsageEvents.Event.DEVICE_STARTUP) {
                    if (type == UsageEvents.Event.DEVICE_SHUTDOWN) {
                        for (Map.Entry<String, Long> e : started.entrySet()) add(totals, e.getKey(), e.getValue(), timestamp, midnight);
                    }
                    open.clear();
                    started.clear();
                    continue;
                }
                if (type == UsageEvents.Event.SCREEN_NON_INTERACTIVE || type == UsageEvents.Event.SCREEN_INTERACTIVE
                    || type == UsageEvents.Event.KEYGUARD_SHOWN || type == UsageEvents.Event.KEYGUARD_HIDDEN) {
                    if (type == UsageEvents.Event.SCREEN_NON_INTERACTIVE) screenOn = false;
                    if (type == UsageEvents.Event.SCREEN_INTERACTIVE) screenOn = true;
                    if (type == UsageEvents.Event.KEYGUARD_SHOWN) keyguardShown = true;
                    if (type == UsageEvents.Event.KEYGUARD_HIDDEN) keyguardShown = false;
                    if (!screenOn || keyguardShown) {
                        for (Map.Entry<String, Long> e : started.entrySet()) add(totals, e.getKey(), e.getValue(), timestamp, midnight);
                        started.clear();
                    } else {
                        for (Map.Entry<String, Set<String>> e : open.entrySet()) {
                            if (!e.getValue().isEmpty()) started.putIfAbsent(e.getKey(), timestamp);
                        }
                    }
                    continue;
                }
                if (!wanted.contains(pkg)) continue;
                if (type != UsageEvents.Event.ACTIVITY_RESUMED && type != UsageEvents.Event.ACTIVITY_PAUSED
                    && type != UsageEvents.Event.ACTIVITY_STOPPED) continue;
                String activity = event.getClassName() == null ? "" : event.getClassName();
                Set<String> entries = open.computeIfAbsent(pkg, ignored -> new HashSet<>());
                if (type == UsageEvents.Event.ACTIVITY_RESUMED) {
                    if (entries.isEmpty() && screenOn && !keyguardShown) started.put(pkg, timestamp);
                    entries.add(activity);
                } else if (entries.remove(activity) && entries.isEmpty()) {
                    Long begin = started.remove(pkg);
                    if (begin != null) add(totals, pkg, begin, timestamp, midnight);
                }
            }
            for (Map.Entry<String, Long> e : started.entrySet()) add(totals, e.getKey(), e.getValue(), now, midnight);
            return totals;
        } catch (Exception e) { return Collections.emptyMap(); }
    }

    private static void add(Map<String, Long> totals, String pkg, long start, long end, long midnight) {
        totals.put(pkg, totals.getOrDefault(pkg, 0L) + Math.max(0L, end - Math.max(start, midnight)));
    }
}
