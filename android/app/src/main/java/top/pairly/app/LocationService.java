package top.pairly.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.os.Build;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

/**
 * Foreground location service.
 *
 * The whole reason this exists rather than plain Activity callbacks: a location
 * request bound to an Activity is dropped the moment the user backgrounds the
 * app or turns the screen off, which is precisely when a presence app needs
 * fixes. A foreground service with foregroundServiceType=location keeps the
 * request alive under Android 8+ background limits.
 *
 * It does three things: subscribe to fused-ish location updates, sample them
 * into a coalesced queue, and ship batches to the Pairly API.
 */
public class LocationService extends Service {

    private static final String TAG = "PairlyLocation";

    public static final String ACTION_START = "top.pairly.app.START_TRACKING";
    public static final String ACTION_STOP = "top.pairly.app.STOP_TRACKING";
    public static final String ACTION_FLUSH = "top.pairly.app.FLUSH_NOW";

    private static final String CHANNEL_ID = "pairly_tracking";
    private static final int NOTIFICATION_ID = 42;

    /** ~30 s: enough resolution for a route, few enough wakes to spare the battery. */
    private static final long INTERVAL_MS = 30_000L;
    private static final long FASTEST_MS = 10_000L;
    /** Below this the phone is treated as stationary and the fix is coalesced. */
    private static final float MIN_DISPLACEMENT_M = 15f;

    private LocationSampler sampler;
    private UploadQueue queue;
    private android.location.LocationManager locationManager;
    private android.os.PowerManager.WakeLock wakeLock;

    private final android.location.LocationListener listener = new android.location.LocationListener() {
        @Override
        public void onLocationChanged(Location location) {
            onFix(location);
        }

        @Override
        public void onProviderEnabled(String provider) {
            Log.i(TAG, "provider enabled: " + provider);
        }

        @Override
        public void onProviderDisabled(String provider) {
            Log.i(TAG, "provider disabled: " + provider);
        }

        @Override
        public void onStatusChanged(String provider, int status, android.os.Bundle extras) {
            // deprecated on modern APIs, kept for API 24-28 compatibility
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        sampler = new LocationSampler(this);
        queue = new UploadQueue(this);
        locationManager = (android.location.LocationManager) getSystemService(LOCATION_SERVICE);
        createChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? ACTION_START : intent.getAction();

        if (ACTION_STOP.equals(action)) {
            stopTracking();
            stopForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }

        startForegroundCompat();

        if (ACTION_FLUSH.equals(action)) {
            queue.flushAsync();
            return START_STICKY;
        }

        if (!hasLocationPermission()) {
            Log.w(TAG, "start requested without location permission");
            stopSelf();
            return START_NOT_STICKY;
        }

        startTracking();
        Settings.setTracking(this, true);
        return START_STICKY;
    }

    private void startTracking() {
        if (!hasLocationPermission()) return;

        acquireWakeLock();

        try {
            // GPS gives the best outdoor accuracy; the network provider keeps
            // fixes coming indoors where GPS drops out.
            locationManager.requestLocationUpdates(
                    android.location.LocationManager.GPS_PROVIDER,
                    INTERVAL_MS, MIN_DISPLACEMENT_M, listener, Looper.getMainLooper());

            locationManager.requestLocationUpdates(
                    android.location.LocationManager.NETWORK_PROVIDER,
                    INTERVAL_MS, MIN_DISPLACEMENT_M, listener, Looper.getMainLooper());

            Location last = locationManager.getLastKnownLocation(
                    android.location.LocationManager.GPS_PROVIDER);
            if (last != null) onFix(last);
        } catch (SecurityException e) {
            Log.e(TAG, "location permission revoked mid-run", e);
        }

        // Ship whatever we collected while offline, then keep draining.
        queue.start();
    }

    private void onFix(Location location) {
        if (location == null) return;
        Point p = sampler.record(location);
        if (p == null) return; // deduped or rejected as implausible
        queue.enqueue(p);
        Maybe.flushIfDue(queue);
    }

    private void stopTracking() {
        try {
            locationManager.removeUpdates(listener);
        } catch (Exception ignored) {
            // provider already gone
        }
        releaseWakeLock();
        queue.stop();
        Settings.setTracking(this, false);
    }

    // ---------------------------------------------------------------- extras

    private void acquireWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) return;
        android.os.PowerManager pm = (android.os.PowerManager) getSystemService(POWER_SERVICE);
        wakeLock = pm.newWakeLock(android.os.PowerManager.PARTIAL_WAKE_LOCK, "Pairly:location");
        wakeLock.setReferenceCounted(false);
        // A PARTIAL wake lock held forever would be abusive; refresh it and let
        // the OS doze between fixes.
        wakeLock.acquire(10 * 60 * 1000L);
    }

    private void releaseWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        wakeLock = null;
    }

    private boolean hasLocationPermission() {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED
                || ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = getSystemService(NotificationManager.class);
        NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID, getString(R.string.channel_tracking), NotificationManager.IMPORTANCE_LOW);
        ch.setDescription(getString(R.string.channel_tracking_desc));
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);
    }

    private void startForegroundCompat() {
        Notification n = buildNotification();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        } else {
            startForeground(NOTIFICATION_ID, n);
        }
    }

    private Notification buildNotification() {
        Intent open = new Intent(this, MainActivity.class);
        PendingIntent pi = PendingIntent.getActivity(
                this, 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent stop = new Intent(this, LocationService.class).setAction(ACTION_STOP);
        PendingIntent stopPi = PendingIntent.getService(
                this, 1, stop,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setContentTitle(getString(R.string.notif_tracking_title))
                .setContentText(getString(R.string.notif_tracking_body))
                .setSmallIcon(android.R.drawable.ic_menu_mylocation)
                .setOngoing(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setContentIntent(pi)
                .addAction(0, getString(R.string.notif_stop), stopPi)
                .build();
    }

    @Override
    public void onDestroy() {
        stopTracking();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
