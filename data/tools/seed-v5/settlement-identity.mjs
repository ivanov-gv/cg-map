import {Buffer} from 'node:buffer';
import {createHash} from 'node:crypto';

const settlementNamespaceUuid = '1c6b7b3a-8d0f-5e4d-a9b2-37654c10df82';
const settlementNamespaceBytes = Buffer.from(settlementNamespaceUuid.replaceAll('-', ''), 'hex');

export function localSettlementEntityId(areaEntityId) {
  const digest = createHash('sha1').update(settlementNamespaceBytes).update(areaEntityId).digest();
  const bytes = Buffer.from(digest.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `local:${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}