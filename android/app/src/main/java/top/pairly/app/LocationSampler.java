package top.pairly.app;

import android.location.Location;

/**
 * Turns raw Location callbacks into sanitised points.
 *
 * Two jobs:
 *  - reject fixes that are obviously bogus (accuracy in the hundreds of metres,
 *    jumps that imply walking faster than a plane)
 *  - coalesce a stationary phone so a parked car does not post 120 identical
 *    points an hour
 *
 * The decision logic lives in {@link Sampler} and takes primitive arguments, so
 * it can be exercised on a plain JVM without an Android runtime. This class only
 * adapts a {@link Location} to that logic.
 */
public class LocationSampler {

    /** Anything worse than this is noise and would poison the route. */
    static final float MAX_ACCURACY_M = 200f;
    /** Faster than this between two fixes means one of them is wrong. */
    static final float MAX_PLAUSIBLE_SPEED_MPS = 90f;
    /** Inside this radius, keep at most one point per interval. */
    static final float STATIONARY_RADIUS_M = 25f;
    /** While stationary, still emit one point this often so the phone reads alive. */
    static final long STATIONARY_HEARTBEAT_MS = 5 * 60_000L;

    private final Sampler sampler;

    public LocationSampler() { this(null); }

    /** Kept for the service, which constructs the sampler once at startup. */
    public LocationSampler(android.content.Context ignored) {
        this.sampler = new Sampler();
    }

    /** @return a point worth sending, or null when the fix should be dropped. */
    public Point record(Location location) {
        if (location == null) return null;
        long ts = location.getTime() > 0 ? location.getTime() : System.currentTimeMillis();
        float accuracy = location.hasAccuracy() ? location.getAccuracy() : 999f;
        float speed = location.hasSpeed() ? location.getSpeed() : -1f;

        Sampler.Decision d = sampler.decide(
                location.getLatitude(), location.getLongitude(), accuracy, ts);

        if (!d.accept) return null;

        Point p = new Point();
        p.lat = location.getLatitude();
        p.lng = location.getLongitude();
        p.accuracy = accuracy;
        p.speed = speed;
        p.ts = ts;
        p.provider = location.getProvider();
        p.stationary = d.stationary;
        return p;
    }

    public void reset() { sampler.reset(); }

    static double distanceMeters(double lat1, double lon1, double lat2, double lon2) {
        return Sampler.distanceMeters(lat1, lon1, lat2, lon2);
    }
}
