/** Display aliases only: Host font identities, availability and glyph evidence stay intact. */
import type { FontInfo } from '@deepseek-ai/dsh-video-settings/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { VideoSettingsKey } from './locales.ts'

const families: Readonly<Record<string, VideoSettingsKey>> = {
  pingfangsc: 'fontPingFangSC', pingfangtc: 'fontPingFangTC', pingfanghk: 'fontPingFangHK',
  heitisc: 'fontHeitiSC', heititc: 'fontHeitiTC', stheiti: 'fontSTHeiti',
  songtisc: 'fontSongtiSC', songtitc: 'fontSongtiTC', stsong: 'fontSTSong',
  kaitisc: 'fontKaitiSC', kaititc: 'fontKaitiTC', stkaiti: 'fontSTKaiti',
  stfangsong: 'fontSTFangsong', baolisc: 'fontBaoliSC', baolitc: 'fontBaoliTC',
  hanzipensc: 'fontHanziPenSC', hanzipentc: 'fontHanziPenTC',
  hiraginosansgb: 'fontHiraginoSansGB',
  microsoftyahei: 'fontYaHei', microsoftyaheiui: 'fontYaHeiUI',
  microsoftjhenghei: 'fontJhengHei', simhei: 'fontSimHei', simsun: 'fontSimSun', nsimsun: 'fontNSimSun',
  fangsong: 'fontFangSong', kaiti: 'fontKaiTi', dengxian: 'fontDengXian',
  notosanscjksc: 'fontNotoSansSC', notosanscjktc: 'fontNotoSansTC',
  notoserifcjksc: 'fontNotoSerifSC', notoserifcjktc: 'fontNotoSerifTC',
  sourcehansanssc: 'fontSourceHanSansSC', sourcehansanstc: 'fontSourceHanSansTC',
  sourcehanserifsc: 'fontSourceHanSerifSC', sourcehanseriftc: 'fontSourceHanSerifTC',
  arial: 'fontArial', arialnarrow: 'fontArialNarrow', arialblack: 'fontArialBlack',
  helvetica: 'fontHelvetica', helveticaneue: 'fontHelveticaNeue',
  times: 'fontTimes', timesnewroman: 'fontTimesNewRoman',
  courier: 'fontCourier', couriernew: 'fontCourierNew',
  georgia: 'fontGeorgia', verdana: 'fontVerdana', tahoma: 'fontTahoma',
  trebuchetms: 'fontTrebuchet', systemfont: 'fontSystem', symbol: 'fontSymbol',
}
const styles: Readonly<Record<string, VideoSettingsKey>> = {
  regular: 'fontRegular', normal: 'fontRegular', roman: 'fontRegular', book: 'fontBook',
  thin: 'fontThin', ultralight: 'fontExtraLight', extralight: 'fontExtraLight', light: 'fontLight',
  medium: 'fontMedium', semibold: 'fontSemibold', demibold: 'fontSemibold',
  bold: 'fontBold', extrabold: 'fontExtraBold', ultrabold: 'fontExtraBold',
  heavy: 'fontHeavy', black: 'fontHeavy', italic: 'fontItalic', oblique: 'fontOblique',
  bolditalic: 'fontBoldItalic', boldoblique: 'fontBoldOblique',
  lightitalic: 'fontLightItalic', semibolditalic: 'fontSemiboldItalic',
  condensed: 'fontCondensed', condensedbold: 'fontCondensedBold',
}
function normalizedName(value: string): string { return value.replace(/[\s_-]+/g, '').toLowerCase() }
function displayKey(names: Readonly<Record<string, VideoSettingsKey>>, value: string): VideoSettingsKey | undefined {
  const key = normalizedName(value)
  return Object.hasOwn(names, key) ? names[key] : undefined
}

/** Localize known names; preserve a supplied label for an unfamiliar font family. */
export function fontDisplay(font: FontInfo, t: PropsLocale<'settings.video'>['t']): { family: string; label: string } {
  const familyKey = displayKey(families, font.family)
  const styleKey = displayKey(styles, font.style)
  const family = familyKey === undefined ? font.family : t(familyKey)
  const style = styleKey === undefined ? font.style : t(styleKey)
  return { family, label: familyKey === undefined && font.label !== undefined ? font.label : family + ' · ' + style }
}

const commonEnglish = new Set([
  'fontArial', 'fontArialNarrow', 'fontArialBlack', 'fontHelvetica', 'fontHelveticaNeue',
  'fontTimes', 'fontTimesNewRoman', 'fontCourier', 'fontCourierNew', 'fontGeorgia',
  'fontVerdana', 'fontTahoma', 'fontTrebuchet',
])
const familyOrder = Object.keys(families)

/** Curate display choices only; a saved special face remains selectable with its original ID. */
export function fontMenuOptions(fonts: readonly FontInfo[], selectedId: string, t: PropsLocale<'settings.video'>['t']) {
  const choices = fonts.map(font => {
    const name = normalizedName(font.family)
    const internal = font.family.trim().startsWith('.')
      || /symbol|dingbats|wingdings|webdings|emoji|^stix|^pua|privateuse|lastresort|^systemfont/.test(name)
    const key = displayKey(families, font.family)
    const group = internal ? 3 : !font.available || key === undefined ? 2 : commonEnglish.has(key) ? 1 : 0
    return { font, name, internal, group }
  }).filter(item => !item.internal || item.font.fontId === selectedId)
  choices.sort((a, b) => a.group - b.group
    || (a.group < 2 ? familyOrder.indexOf(a.name) - familyOrder.indexOf(b.name) : a.font.family.localeCompare(b.font.family))
    || a.font.style.localeCompare(b.font.style))
  const groups: VideoSettingsKey[] = ['commonChineseFonts', 'commonEnglishFonts', 'otherFonts', 'savedFont']
  return choices.map(({ font, group }) => ({
    value: font.fontId, label: fontDisplay(font, t).label, disabled: !font.available, group: t(groups[group]!),
  }))
}
