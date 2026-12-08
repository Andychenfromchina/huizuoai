const graphemeSegments = new Intl.Segmenter('zh', { granularity: 'grapheme' })

/** Count visible graphemes and the form's half-width ASCII slots for a Channels short title. */
export function wechatShortTitleLengths(title: string) {
  let visible = 0
  for (const { segment } of graphemeSegments.segment(title)) {
    if (/[^\p{White_Space}\p{Default_Ignorable_Code_Point}\p{M}\p{Cc}]/u.test(segment)) visible++
  }
  const form = Math.ceil(title.replace(/[^\x00-\x7f]/g, 'xx').length / 2)
  return { visible, form }
}

/** Require six visible graphemes and at most sixteen Chinese-character units of form width. */
export function wechatShortTitleLengthIssue(title: string): { kind: 'min' | 'weightedMax'; length: number; limit: number } | null {
  const { visible, form } = wechatShortTitleLengths(title.trim())
  if (form > 16) return { kind: 'weightedMax', length: form, limit: 16 }
  if (visible < 6) return { kind: 'min', length: visible, limit: 6 }
  return null
}

/** Check a local title before an explicit revision or a new platform action. */
export function wechatShortTitleIssue(title: string):
  | { kind: 'punctuation' | 'characters' }
  | NonNullable<ReturnType<typeof wechatShortTitleLengthIssue>>
  | null {
  if (/\p{P}/u.test(title)) return { kind: 'punctuation' }
  const lengthIssue = wechatShortTitleLengthIssue(title)
  if (lengthIssue) return lengthIssue
  if (/[^\u4e00-\u9fa5A-Za-z0-9\t\p{Zs}+℃]/u.test(title)) return { kind: 'characters' }
  return null
}
