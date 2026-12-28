import { createHash } from 'node:crypto';

export const fingerprint = snapshot => createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');

export function protectionReady(packet, required, candidate) {
  const { priority: ack, touch, at } = packet;
  if (!touch || ack?.schemaVersion !== 1 || ack.runId !== packet.runId ||
      ack.snapshotSha256 !== fingerprint(touch.snapshot) || ack.closeAt !== touch.snapshot.closeAt ||
      !(at < Date.parse(ack.expiresAt) && ack.expiresAt === touch.snapshot.validUntil) ||
      ack.limit !== 10 || !Number.isInteger(ack.reservedWeight) ||
      ack.reservedWeight < 0 || ack.reservedWeight > ack.limit ||
      ack.prioritySatisfied !== true || !Array.isArray(ack.protected)) return false;
  const protectedPairs = new Set(ack.protected);
  const pairs = new Set([...required,...(candidate?[candidate]:[])]);
  return ack.reservedWeight >= pairs.size && [...pairs].every(symbol =>
    protectedPairs.has(symbol) && touch.snapshot.rows.some(row => row.symbol===symbol && row.status==='AVAILABLE'));
}
