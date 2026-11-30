// SamplerTest.java - runs on a plain JVM, no Android required.
// Compile:  javac -d out app/src/main/java/top/pairly/app/Sampler.java \
//                          app/src/main/java/top/pairly/app/Point.java \
//                          test/SamplerTest.java
// Run:      java -cp out top.pairly.app.SamplerTest
package top.pairly.app;

public class SamplerTest {

    static int passed = 0;
    static int failed = 0;

    public static void main(String[] args) {
        testFirstFixAccepted();
        testAccuracyNoiseRejected();
        testImpossibleJumpKeepsNewest();
        testStationaryIsCoalesced();
        testStationaryHeartbeat();
        testRealWalkingAccepted();
        testDistanceShortRange();
        testPointJsonShape();
        testReset();

        System.out.println();
        System.out.println(passed + "/" + (passed + failed) + " sampler checks passed");
        if (failed > 0) System.exit(1);
    }

    // ---------------------------------------------------------------- cases

    static void testFirstFixAccepted() {
        Sampler s = new Sampler();
        Sampler.Decision d = s.decide(31.2304, 121.4737, 8f, 1_000_000L);
        check("first fix accepted", d.accept && !d.stationary);
    }

    static void testAccuracyNoiseRejected() {
        Sampler s = new Sampler();
        s.decide(31.2304, 121.4737, 8f, 1_000_000L);
        Sampler.Decision bad = s.decide(31.2305, 121.4738, 350f, 1_030_000L);
        check("accuracy >200m dropped", !bad.accept);

        Sampler s2 = new Sampler();
        Sampler.Decision edge = s2.decide(31.2304, 121.4737, 200f, 1_000_000L);
        check("exactly 200m accepted", edge.accept);
    }

    static void testImpossibleJumpKeepsNewest() {
        Sampler s = new Sampler();
        s.decide(31.2304, 121.4737, 8f, 1_000_000L);
        // ~11 km in 1 second => ~11000 m/s, physically impossible
        Sampler.Decision teleport = s.decide(31.3304, 121.4737, 8f, 1_001_000L);
        check("teleport still accepted (newer fix)", teleport.accept);

        // and the sampler must have adopted it as the new reference point:
        // a small move from there is ordinary movement, not another teleport
        Sampler.Decision after = s.decide(31.3314, 121.4737, 8f, 1_061_000L);
        check("reference point follows teleport", after.accept && !after.stationary);
    }

    static void testStationaryIsCoalesced() {
        Sampler s = new Sampler();
        s.decide(31.2304, 121.4737, 8f, 1_000_000L);
        // 3 metres away, 30 s later: parked
        Sampler.Decision d1 = s.decide(31.23043, 121.47373, 8f, 1_030_000L);
        check("stationary fix within heartbeat dropped", !d1.accept);

        Sampler.Decision d2 = s.decide(31.23044, 121.47374, 8f, 1_120_000L);
        check("still within heartbeat window dropped", !d2.accept);
    }

    static void testStationaryHeartbeat() {
        Sampler s = new Sampler();
        s.decide(31.2304, 121.4737, 8f, 1_000_000L);
        s.decide(31.23041, 121.47371, 8f, 1_060_000L); // dropped (still)
        // past the 5-minute heartbeat
        Sampler.Decision beat = s.decide(31.23042, 121.47372, 8f, 1_301_000L);
        check("heartbeat point emitted while stationary", beat.accept && beat.stationary);
    }

    static void testRealWalkingAccepted() {
        Sampler s = new Sampler();
        s.decide(31.2304, 121.4737, 8f, 1_000_000L);
        // ~40 m in 30 s => 1.33 m/s, ordinary walking
        Sampler.Decision walk = s.decide(31.23076, 121.4737, 8f, 1_030_000L);
        check("walking accepted as movement", walk.accept && !walk.stationary);

        // ~360 m in 30 s => 12 m/s, driving
        Sampler.Decision drive = s.decide(31.23364, 121.4737, 8f, 1_060_000L);
        check("driving accepted as movement", drive.accept && !drive.stationary);
    }

    static void testDistanceShortRange() {
        // 0.001 degrees of latitude is ~111 m
        double d = Sampler.distanceMeters(31.2300, 121.4700, 31.2310, 121.4700);
        check("111m per 0.001 deg lat (got " + Math.round(d) + ")", d > 105 && d < 118);

        double same = Sampler.distanceMeters(31.23, 121.47, 31.23, 121.47);
        check("zero distance for identical points", same == 0.0);
    }

    static void testPointJsonShape() {
        Point p = new Point();
        p.lat = 31.230412345;
        p.lng = 121.473798765;
        p.accuracy = 8.3f;
        p.speed = 1.4f;
        p.ts = 1_700_000_000_000L;
        String json = p.toJson();
        check("json has lat", json.contains("\"lat\":31.230412"));
        check("json has lng", json.contains("\"lng\":121.473799"));
        check("json has ts", json.contains("\"ts\":1700000000000"));
        check("json omits negative speed", !json.contains("\"speed\":-1"));
        check("json is single object", json.startsWith("{") && json.endsWith("}"));
    }

    static void testReset() {
        Sampler s = new Sampler();
        s.decide(31.2304, 121.4737, 8f, 1_000_000L);
        s.reset();
        Sampler.Decision d = s.decide(35.0, 139.0, 8f, 1_000_100L);
        check("reset clears the previous point (no teleport path)", d.accept);
    }

    // ---------------------------------------------------------------- util

    static void check(String name, boolean ok) {
        if (ok) { passed++; System.out.println("OK   " + name); }
        else { failed++; System.out.println("FAIL " + name); }
    }
}
