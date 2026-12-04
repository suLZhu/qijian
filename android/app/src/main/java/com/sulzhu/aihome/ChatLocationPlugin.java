package com.sulzhu.aihome;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Context;
import android.content.pm.PackageManager;
import android.location.Address;
import android.location.Geocoder;
import android.location.Location;
import android.location.LocationManager;
import android.os.Build;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;

import androidx.core.content.ContextCompat;
import androidx.core.location.LocationManagerCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;

@CapacitorPlugin(name = "QijianChatLocation", permissions = {
    @Permission(alias = "location", strings = {Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION})
})
public class ChatLocationPlugin extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private Location latest;
    private long capturedAt;

    private boolean granted(String permission) {
        return ContextCompat.checkSelfPermission(getContext(), permission) == PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod
    public void locate(PluginCall call) {
        if (granted(Manifest.permission.ACCESS_COARSE_LOCATION) || granted(Manifest.permission.ACCESS_FINE_LOCATION)) {
            main.post(() -> readFix(call));
        } else {
            requestPermissionForAlias("location", call, "locationPermission");
        }
    }

    @PermissionCallback
    private void locationPermission(PluginCall call) {
        if (call == null) return;
        if (granted(Manifest.permission.ACCESS_COARSE_LOCATION) || granted(Manifest.permission.ACCESS_FINE_LOCATION)) {
            main.post(() -> readFix(call));
        } else {
            call.reject("没有定位权限，可在系统设置中开启。");
        }
    }

    @SuppressLint("MissingPermission")
    private void readFix(PluginCall call) {
        latest = null;
        LocationManager manager = (LocationManager) getContext().getSystemService(Context.LOCATION_SERVICE);
        if (manager == null || !LocationManagerCompat.isLocationEnabled(manager)) {
            call.reject("系统定位未开启。");
            return;
        }
        String provider = null;
        for (String candidate : new String[]{"fused", LocationManager.NETWORK_PROVIDER, LocationManager.GPS_PROVIDER}) {
            if (candidate.equals(LocationManager.GPS_PROVIDER) && !granted(Manifest.permission.ACCESS_FINE_LOCATION)) continue;
            if (manager.getAllProviders().contains(candidate) && manager.isProviderEnabled(candidate)) {
                provider = candidate;
                break;
            }
        }
        if (provider == null) {
            call.reject("没有可用的定位服务，请检查位置权限。");
            return;
        }
        CancellationSignal signal = new CancellationSignal();
        AtomicBoolean settled = new AtomicBoolean(false);
        Runnable timeout = () -> {
            if (!settled.compareAndSet(false, true)) return;
            signal.cancel();
            call.reject("定位超时，请重试。");
        };
        main.postDelayed(timeout, 13000);
        try {
            LocationManagerCompat.getCurrentLocation(manager, provider, signal, ContextCompat.getMainExecutor(getContext()), fix -> {
                if (!settled.compareAndSet(false, true)) return;
                main.removeCallbacks(timeout);
                if (fix == null || !fix.hasAccuracy()) {
                    call.reject("没有取得有效位置，请重试。");
                    return;
                }
                latest = fix;
                capturedAt = SystemClock.elapsedRealtime();
                call.resolve(new JSObject().put("latitude",fix.getLatitude()).put("longitude",fix.getLongitude()).put("accuracy",fix.getAccuracy()));
            });
        } catch (RuntimeException error) {
            if (!settled.compareAndSet(false, true)) return;
            main.removeCallbacks(timeout);
            call.reject("定位服务暂不可用。");
        }
    }

    @PluginMethod
    public void address(PluginCall call) {
        main.post(() -> readAddress(call));
    }

    @SuppressWarnings("deprecation")
    private void readAddress(PluginCall call) {
        Location fix = latest;
        Double latitude=call.getDouble("latitude"), longitude=call.getDouble("longitude");
        if (fix == null || latitude == null || longitude == null || fix.getLatitude() != latitude || fix.getLongitude() != longitude ||
            SystemClock.elapsedRealtime() - capturedAt > 180000 ||
            (!granted(Manifest.permission.ACCESS_COARSE_LOCATION) && !granted(Manifest.permission.ACCESS_FINE_LOCATION))) {
            call.reject("请先重新读取当前位置。");
            return;
        }
        if (!Geocoder.isPresent()) {
            call.resolve(new JSObject());
            return;
        }
        AtomicBoolean settled = new AtomicBoolean(false);
        Consumer<List<Address>> finish = addresses -> {
            if (!settled.compareAndSet(false, true)) return;
            JSObject value = new JSObject();
            if (addresses != null && !addresses.isEmpty() && addresses.get(0).getMaxAddressLineIndex() >= 0) {
                value.put("address", addresses.get(0).getAddressLine(0));
            }
            call.resolve(value);
        };
        main.postDelayed(() -> finish.accept(null), 4500);
        Geocoder geocoder = new Geocoder(getContext());
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                geocoder.getFromLocation(fix.getLatitude(),fix.getLongitude(),1,new Geocoder.GeocodeListener() {
                    @Override public void onGeocode(List<Address> addresses) { finish.accept(addresses); }
                    @Override public void onError(String errorMessage) { finish.accept(null); }
                });
            } else {
                execute(() -> {
                    try { finish.accept(geocoder.getFromLocation(fix.getLatitude(),fix.getLongitude(),1)); }
                    catch (Exception error) { finish.accept(null); }
                });
            }
        } catch (RuntimeException error) { finish.accept(null); }
    }
}
