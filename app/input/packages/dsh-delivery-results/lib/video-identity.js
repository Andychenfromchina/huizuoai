/** A display identifier, not a global deduplication key or publication proof. */
export function validVideoIdentity(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const current = Object.hasOwn(value, "video_sha256") || Object.hasOwn(value, "sequence");
  const keys = ["id", "source_sha256", "date", "duration_seconds", ...(current ? ["video_sha256", "sequence"] : [])];
  if (Object.keys(value).length !== keys.length || !keys.every((key) => Object.hasOwn(value, key))) return false;
  if (typeof value.source_sha256 !== "string" || value.source_sha256.length !== 64 || !/^[0-9a-f]{64}$/u.test(value.source_sha256)) return false;
  if (typeof value.date !== "string" || value.date.length !== 8 || !/^\d{8}$/u.test(value.date)) return false;
  if (!Number.isSafeInteger(value.duration_seconds) || value.duration_seconds < 1 || value.duration_seconds > 604800) return false;
  if (current && (
    typeof value.video_sha256 !== "string" || value.video_sha256.length !== 64 || !/^[0-9a-f]{64}$/u.test(value.video_sha256)
    || !Number.isSafeInteger(value.sequence) || value.sequence < 1 || value.sequence > 999999
  )) return false;
  const year = Number(value.date.slice(0, 4));
  const month = Number(value.date.slice(4, 6));
  const day = Number(value.date.slice(6, 8));
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1]
    && value.id === `${value.date}-${value.duration_seconds}${current && value.sequence > 1 ? `-${value.sequence}` : ""}`;
}
