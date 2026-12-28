export interface Coordinates {
  lat: number;
  lon: number;
}

export function hasCoordinates<T extends Partial<Coordinates>>(
  point: T | null | undefined,
): point is T & Coordinates {
  return (
    Number.isFinite(point?.lat) &&
    Math.abs(point!.lat!) <= 90 &&
    Number.isFinite(point!.lon) &&
    Math.abs(point!.lon!) <= 180
  );
}
