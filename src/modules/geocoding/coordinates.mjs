export function hasCoordinates(point) {
  return (
    Number.isFinite(point?.lat) &&
    Math.abs(point.lat) <= 90 &&
    Number.isFinite(point.lon) &&
    Math.abs(point.lon) <= 180
  );
}
