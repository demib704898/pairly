package top.pairly.app;

/**
 * Platform-free sampling logic.
 *
 * Deliberately has no android.* imports so it can be compiled and unit-tested
 * with a plain JVM (`javac Sampler.java Point.java`). Background location bugs
 * are almost always in *this* logic — teleports, accuracy spikes, stationary
 * floods — not in the Android plumbing around it.
 */
public class Sampler {

    static final float MAX_ACCURACY_M = 200f;
    static final float MAX_PLAUSIBLE_SPEED_MPS = 90f;
    static final float STATIONARY_RADIUS_M = 25f;
    static final long STATIONARY_HEARTBEAT_MS = 5 * 60_000L;

    private static final double EARTH_R = 6371000.0;

    public static final class Decision {
        public final boolean accept;
        public final boolean stationary;

        Decision(boolean accept, boolean stationary) {
            this.accept = accept;
            this.stationary = stationary;
        }
    }

    private static final Decision DROP = new Decision(false, false);
    private static final Decision KEEP_MOVING = new Decision(true, false);
    private static final Decision KEEP_STILL = new Decision(true, true);

    private boolean hasLast;
    private double lastLat;
    private double lastLng;
    private long lastTs;
    private long lastStationaryTs;

    /**
     * @param lat      latitude in degrees
     * @param lng      longitude in degrees
     * @param accuracy reported accuracy in metres
     * @param ts       fix timestamp, epoch ms
     */
    public Decision decide(double lat, double lng, float accuracy, long ts) {
        // 1. Reject noise outright.
        if (accuracy > MAX_ACCURACY_M) return DROP;
        if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return DROP;

        if (!hasLast) {
            hasLast = true;
            lastLat = lat;
            lastLng = lng;
            lastTs = ts;
            lastStationaryTs = ts;
            return KEEP_MOVING;
        }

        double dist = distanceMeters(lastLat, lastLng, lat, lng);
        double dt = Math.max(1L, ts - lastTs) / 1000.0;
        double implied = dist / dt;

        // 2. A teleport between two fixes: keep the newer one (network->GPS
        //    handoff) but do not treat the gap as travelled distance.
        if (implied > MAX_PLAUSIBLE_SPEED_MPS) {
            lastLat = lat;
            lastLng = lng;
            lastTs = ts;
            lastStationaryTs = ts;
            return KEEP_MOVING;
        }

        // 3. Stationary: coalesce to one heartbeat point.
        if (dist < STATIONARY_RADIUS_M) {
            lastLat = lat;
            lastLng = lng;
            lastTs = ts;
            if (ts - lastStationaryTs < STATIONARY_HEARTBEAT_MS) return DROP;
            lastStationaryTs = ts;
            return KEEP_STILL;
        }

        lastLat = lat;
        lastLng = lng;
        lastTs = ts;
        lastStationaryTs = ts;
        return KEEP_MOVING;
    }

    public void reset() {
        hasLast = false;
        lastStationaryTs = 0;
    }

    static double distanceMeters(double lat1, double lon1, double lat2, double lon2) {
        double dLat = Math.toRadians(lat2 - lat1);
        double dLon = Math.toRadians(lon2 - lon1);
        double a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
                + Math.cos(Math.toRadians(lat1)) * Math.cos(Math.toRadians(lat2))
                * Math.sin(dLon / 2) * Math.sin(dLon / 2);
        return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(a)));
    }
}
