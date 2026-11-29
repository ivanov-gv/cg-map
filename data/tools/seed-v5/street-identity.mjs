// The one identity rule for a street seeded from today's connected, same-named road ways. The roads and buildings
// seeders both convert the group's lowest way ID with it, so their street link and street object name one object.
// The roads seeder lives on an unmerged branch at this point; it should import this module instead of keeping a copy.
import {Buffer} from 'node:buffer';
import {createHash} from 'node:crypto';

const streetNamespaceUuid = 'd5f3a1c2-7b4e-4f6a-9c8d-0e1b2a3c4d5e';
const streetNamespaceBytes = Buffer.from(streetNamespaceUuid.replaceAll('-', ''), 'hex');

export function localStreetEntityId(lowestWayId) {
  const digest = createHash('sha1').update(streetNamespaceBytes).update(lowestWayId).digest();
  const bytes = Buffer.from(digest.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `local:${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
