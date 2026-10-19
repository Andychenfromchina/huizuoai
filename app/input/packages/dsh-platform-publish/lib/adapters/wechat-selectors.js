// Round 3 (PB-02): WeChat Channels lookups compiled from selectors/wechat_channels.v1.json.
// The WeChat adapter runs most page code as expression strings in the
// creator frame, so the compiled CSS is spliced into those strings. A value is
// spliced only inside single-quoted JS strings, so it must not contain a
// single quote, a backslash, a backtick or "${".
import { selectorRuntimeFor } from './selector-map.js';

export const WECHAT_SELECTORS = selectorRuntimeFor('wechat_channels');

function lookup(step, target, options = {}) {
  const compiled = WECHAT_SELECTORS.compiled(step, target, options);
  if (/['`\\]|\$\{/.test(compiled.css)) throw new Error(`wechat selector ${step}.${target} cannot be spliced into page code`);
  return compiled;
}
function singleClass(compiled) {
  const match = /^\.([A-Za-z_][\w-]*)$/.exec(compiled.css);
  if (!match) throw new Error(`wechat selector ${compiled.step}.${compiled.target} must be one class selector`);
  return match[1];
}

export const WX_DIALOG = lookup('cover_editor', 'dialog');
export const WX_LIST_BODY = lookup('management', 'list_body');
export const WX_ROW = lookup('management', 'row', { indexes: [1] });
export const WX_PUBLISH_CANDIDATES = lookup('compose', 'publish_button_candidates');
export const WX_DIALOG_BUTTONS = lookup('compose', 'dialog_button_candidates');
// Round 5 (B5): the remaining WeChat lookups.
export const WX_DESCRIPTION_FIELD = lookup('compose', 'description_field');
export const WX_COVER_EDIT_BUTTON = lookup('compose', 'cover_edit_button');
export const WX_COVER_EDIT_BUTTON_WRAP = lookup('compose', 'cover_edit_button_wrap');
export const WX_COVER_PREVIEW_SOURCES = lookup('compose', 'cover_preview_sources');
export const WX_VERTICAL_COVER_WRAP = lookup('compose', 'vertical_cover_wrap');
export const WX_VERTICAL_COVER_IMAGE = lookup('compose', 'cover_preview_image', { indexes: [0] });
export const WX_VERTICAL_CROP_PREVIEW = lookup('compose', 'cover_preview_image', { indexes: [1] });
export const WX_UPLOAD_REGIONS = lookup('compose', 'upload_regions');
export const WX_AIGC_CONTROLS = lookup('compose', 'aigc_controls');
export const WX_MARK_TAG_DISPLAY = lookup('compose', 'mark_tag_display');
export const WX_MARK_TAG_PLACEHOLDER = lookup('compose', 'mark_tag_placeholder');
export const WX_FINISH_IMAGE = lookup('cover_editor', 'finish_image');
export const WX_PREVIEW_CARDS = lookup('cover_editor', 'preview_cards');
export const WX_SELECTABLE_TILE = lookup('cover_editor', 'selectable_tile');
export const WX_LIST_WRAPPER = lookup('management', 'list_wrapper');
export const WX_ROW_EXCLUSION = lookup('management', 'row_exclusion');
export const WX_LEGACY_ROWS = lookup('management', 'legacy_rows');
export const WX_LIST_CONTAINERS = lookup('management', 'list_containers');
export const WX_EMPTY_CANDIDATES = lookup('management', 'empty_candidates');
export const WX_ROW_VISIBILITY_CONTROL = lookup('management', 'row_visibility_control');
export const WX_ROW_ACTION = lookup('management', 'row_visibility_action', { kinds: ['partial_class'] });
export const WX_POPOVER_TARGET = lookup('management', 'popover_target');
export const WX_PERMISSION_POPUPS = lookup('management', 'permission_popups');
export const WX_QR_MARKERS = lookup('management', 'qr_markers');
export const WX_PUBLISH_ENTRY_CANDIDATES = lookup('management', 'publish_entry_candidates');
export const WX_DIALOG_DEFAULT_CONTROLS = lookup('compose', 'dialog_default_controls');
// Round 6 (B2): the 视频标注 (wechat-mark-tag.js) and 定时发表 (wechat-schedule.js) lookups.
export const WX_MARK_TAG_SELECT = lookup('compose', 'mark_tag_select');
export const WX_MARK_TAG_SELECT_DISPLAY = lookup('compose', 'mark_tag_select_display');
export const WX_MARK_TAG_OPTION = lookup('compose', 'mark_tag_option');
export const WX_MARK_TAG_OPTION_MAIN = lookup('compose', 'mark_tag_option_main');
export const WX_SCHEDULE_WRAP = lookup('compose', 'schedule_wrap');
export const WX_SCHEDULE_PANEL_LABELS = lookup('compose', 'schedule_panel_labels');
export const WX_SCHEDULE_PANEL_HEADER_BUTTONS = lookup('compose', 'schedule_panel_header_buttons');
export const WX_SCHEDULE_FIELD_LABEL = lookup('compose', 'schedule_field_label');

// Round 5 (B5): a target's CSS exactly as written in the map (lists keep their
// own separators), for page code and fake documents that compare selector text.
function verbatim(compiled) {
  const css = WECHAT_SELECTORS.verbatim(compiled.step, compiled.target);
  if (/['`\\]|\$\{/.test(css)) throw new Error(`wechat selector ${compiled.step}.${compiled.target} cannot be spliced into page code`);
  return css;
}

/** CSS strings and class names, for splicing into page code. */
export const WX = Object.freeze({
  dialog: WX_DIALOG.css,
  dialogParts: WX_DIALOG.parts,
  listBody: WX_LIST_BODY.css,
  listBodyClass: singleClass(WX_LIST_BODY),
  row: WX_ROW.css,
  rowClass: singleClass(WX_ROW),
  publishCandidates: WX_PUBLISH_CANDIDATES.parts,
  publishCandidatesCss: WX_PUBLISH_CANDIDATES.css,
  dialogButtons: WX_DIALOG_BUTTONS.parts,
  // Round 5 (B5)
  descriptionField: WX_DESCRIPTION_FIELD.css,
  coverEditButton: WX_COVER_EDIT_BUTTON.css,
  coverEditButtonWrap: WX_COVER_EDIT_BUTTON_WRAP.css,
  coverPreviewSources: verbatim(WX_COVER_PREVIEW_SOURCES),
  verticalCoverWrap: WX_VERTICAL_COVER_WRAP.css,
  verticalCoverImage: WX_VERTICAL_COVER_IMAGE.css,
  verticalCropPreview: WX_VERTICAL_CROP_PREVIEW.css,
  uploadRegions: verbatim(WX_UPLOAD_REGIONS),
  aigcControls: verbatim(WX_AIGC_CONTROLS),
  aigcControlParts: WX_AIGC_CONTROLS.parts,
  markTagDisplay: WX_MARK_TAG_DISPLAY.css,
  markTagPlaceholder: WX_MARK_TAG_PLACEHOLDER.css,
  finishImage: WX_FINISH_IMAGE.css,
  previewCards: verbatim(WX_PREVIEW_CARDS),
  selectableTile: verbatim(WX_SELECTABLE_TILE),
  listWrapper: WX_LIST_WRAPPER.css,
  listWrapperClass: singleClass(WX_LIST_WRAPPER),
  rowExclusion: verbatim(WX_ROW_EXCLUSION),
  legacyRows: verbatim(WX_LEGACY_ROWS),
  listContainers: verbatim(WX_LIST_CONTAINERS),
  emptyCandidates: verbatim(WX_EMPTY_CANDIDATES),
  rowVisibilityControl: WX_ROW_VISIBILITY_CONTROL.css,
  rowAction: WX_ROW_ACTION.css,
  popoverTarget: WX_POPOVER_TARGET.css,
  permissionPopups: verbatim(WX_PERMISSION_POPUPS),
  qrMarkers: verbatim(WX_QR_MARKERS),
  publishEntryCandidates: WX_PUBLISH_ENTRY_CANDIDATES.parts,
  dialogDefaultControls: WX_DIALOG_DEFAULT_CONTROLS.parts,
  // Round 6 (B2): one selector each, spliced into WECHAT_MARK_TAG_EXPRESSION / WECHAT_SCHEDULE_EXPRESSION.
  markTagSelect: WX_MARK_TAG_SELECT.css,
  markTagSelectDisplay: WX_MARK_TAG_SELECT_DISPLAY.css,
  markTagOption: WX_MARK_TAG_OPTION.css,
  markTagOptionMain: WX_MARK_TAG_OPTION_MAIN.css,
  scheduleWrap: WX_SCHEDULE_WRAP.css,
  schedulePanelLabels: WX_SCHEDULE_PANEL_LABELS.css,
  schedulePanelHeaderButtons: WX_SCHEDULE_PANEL_HEADER_BUTTONS.css,
  scheduleFieldLabel: WX_SCHEDULE_FIELD_LABEL.css,
});

/** Record a compiled lookup in the selector evidence. */
export function noteWechat(compiled, count = null) {
  WECHAT_SELECTORS.note(compiled.step, compiled.target, compiled, count);
}
