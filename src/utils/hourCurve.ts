/** A curve over the day, `[solar hour, value]` in order, read at `hour`; 0 before its first and after its last point. */
export function hourCurve(curve: ReadonlyArray<readonly number[]>, hour: number): number {
  for (let i = 1; i < curve.length; i++) {
    const [h0, v0] = curve[i - 1];
    const [h1, v1] = curve[i];
    if (hour >= h0 && hour < h1) return v0 + ((hour - h0) / (h1 - h0)) * (v1 - v0);
  }
  return 0;
}
