/** Native Stream Deck addressing: row-major, left to right, top to bottom, 1-based. */
export function keyNumber(coordinates: { column: number; row: number }, columns: number): number {
  return coordinates.row * columns + coordinates.column + 1;
}
