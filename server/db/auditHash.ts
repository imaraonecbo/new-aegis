import crypto from 'crypto';

export interface AuditHashFields {
  prev_hash: string;
  event_uuid: string;
  event_type: string;
  user_id: string | null;
  user_role: string;
  action: string;
  ip_address: string;
  details_json: Record<string, any>;
  created_at: string;
}

function canonicalize(value: any): any {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalize(value[key])]));
  }
  return value;
}

export function createAuditHash(fields: AuditHashFields): string {
  const payload = JSON.stringify({
    prevHash: fields.prev_hash,
    eventUuid: fields.event_uuid,
    eventType: fields.event_type,
    userId: fields.user_id,
    userRole: fields.user_role,
    action: fields.action,
    ipAddress: fields.ip_address,
    details: canonicalize(fields.details_json),
    createdAt: fields.created_at
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}
