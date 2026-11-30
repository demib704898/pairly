package top.pairly.app;

/** One breadcrumb. Plain data so it can be serialised without reflection. */
public class Point {
    public double lat;
    public double lng;
    public float accuracy;
    public float speed = -1f;
    public long ts;
    public String provider;
    public boolean stationary;

    public String toJson() {
        StringBuilder sb = new StringBuilder(160);
        sb.append('{')
          .append("\"lat\":").append(round(lat, 6)).append(',')
          .append("\"lng\":").append(round(lng, 6)).append(',')
          .append("\"accuracy\":").append(round(accuracy, 1)).append(',');
        if (speed >= 0) sb.append("\"speed\":").append(round(speed, 2)).append(',');
        sb.append("\"ts\":").append(ts);
        sb.append('}');
        return sb.toString();
    }

    private static double round(double v, int places) {
        double f = Math.pow(10, places);
        return Math.round(v * f) / f;
    }
}
