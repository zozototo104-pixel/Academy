/** Scene proximity identifies where the visitor is, not which halls they can open. */
export function nearbyCampusHall<T extends { id: string }>(
  hallId: string | null,
  halls: readonly T[],
  hiddenHallIds: readonly string[],
): T | undefined {
  if (hallId === null || hiddenHallIds.includes(hallId)) return undefined;
  return halls.find(hall => hall.id === hallId);
}
