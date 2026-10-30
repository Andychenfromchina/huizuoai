// Candidate client adapter. The Host, not this iframe, owns upload and work revisions.
const LOCAL_FAMILY = 'Noto Sans CJK SC';
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = code => { throw new Error(code); };
const jsonCopy = value => JSON.parse(JSON.stringify(value));
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 256;
const positive = value => Number.isSafeInteger(value) && value > 0;

export function validateBinding(value) {
  const keys = ['ownerEpoch', 'sessionId', 'taskId', 'workId', 'workVersion', 'draftId', 'draftVersion', 'sourceSha256', 'target', 'canvas'];
  if (!object(value) || Object.keys(value).sort().join() !== keys.sort().join()
      || !['ownerEpoch','sessionId','taskId','workId','draftId'].every(key => text(value[key]))
      || !positive(value.workVersion) || !positive(value.draftVersion)
      || !/^[a-f0-9]{64}$/.test(value.sourceSha256 ?? '')
      || !object(value.target) || Object.keys(value.target).sort().join() !== 'orientation,platform'
      || !text(value.target.platform) || !['vertical','horizontal'].includes(value.target.orientation)
      || !object(value.canvas) || Object.keys(value.canvas).sort().join() !== 'height,width'
      || ![value.canvas.width,value.canvas.height].every(number => positive(number) && number <= 4096)) fail('COVER_BINDING_INVALID');
  return jsonCopy(value);
}

const imageData = value => typeof value === 'string' && /^data:image\/(png|jpeg);base64,[a-zA-Z0-9+/]+={0,2}$/.test(value);

export function validateProject(input, canvas) {
  let project;
  try { project = typeof input === 'string' ? JSON.parse(input) : jsonCopy(input); }
  catch { fail('COVER_PROJECT_INVALID'); }
  if (!object(project) || !object(project.info) || project.info.version !== '4.14.3'
      || project.info.width !== canvas.width || project.info.height !== canvas.height
      || !Array.isArray(project.layers) || !project.layers.length || !Array.isArray(project.data)) fail('COVER_PROJECT_INVALID');
  if (Object.keys(project.user_fonts ?? {}).some(font => font !== LOCAL_FAMILY)) fail('COVER_FONT_REQUIRES_HOST_RESOLUTION');
  const ids = new Set();
  for (const layer of project.layers) {
    if (!object(layer) || !positive(layer.id) || ids.has(layer.id)) fail('COVER_PROJECT_INVALID');
    ids.add(layer.id);
    if (layer.render_function !== null && layer.render_function !== undefined
        && (!Array.isArray(layer.render_function) || layer.render_function.length !== 2
          || !/^[a-z_]+$/.test(layer.render_function[0]) || layer.render_function[1] !== 'render'
          || ['__proto__','constructor','prototype'].includes(layer.render_function[0]))) fail('COVER_PROJECT_INVALID');
    if (layer.type === 'image') {
      const rows = project.data.filter(row => row.id === layer.id);
      if (rows.length !== 1 || !imageData(rows[0].data) || layer.data && !imageData(layer.data)) fail('COVER_IMAGE_REQUIRES_HOST_IMPORT');
    }
  }
  if (project.data.some(row => !object(row) || !ids.has(row.id) || !imageData(row.data))) fail('COVER_IMAGE_REQUIRES_HOST_IMPORT');
  // Font references also live in individual text runs. Never fetch a project-supplied font URL.
  const systemFonts = new Set([LOCAL_FAMILY,'Arial','Courier','Impact','Helvetica','Monospace','Tahoma','Times New Roman','Verdana']);
  const visit = value => {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if ((key === 'font' || key === 'family') && typeof child === 'string' && !systemFonts.has(child)) fail('COVER_FONT_REQUIRES_HOST_RESOLUTION');
      if (child && typeof child === 'object') visit(child);
    }
  };
  for (const layer of project.layers) if (layer.type === 'text') visit(layer);
  return project;
}

export function createCoverEditor(window) {
  const {document} = window;
  let generation = 0, binding = null, loading = Promise.resolve();
  const check = token => { if (token !== generation) fail('COVER_EDITOR_STALE'); };
  const loadFont = async (weight, filename) => {
    const url = new URL(`fonts/${filename}`, import.meta.url);
    const face = new window.FontFace(LOCAL_FAMILY, `url(${JSON.stringify(url.href)})`, {weight});
    document.fonts.add(await face.load());
  };
  const ready = Promise.all([
    loadFont('400 600','NotoSansCJKsc-Medium.otf'),
    loadFont('700 900','NotoSansCJKsc-Black.otf'),
  ]).then(() => {
    if (!window.FileOpen?.load_json || !window.FileSave?.export_as_json || !window.Layers?.convert_layers_to_canvas) fail('COVER_EDITOR_UNAVAILABLE');
    if (!window.AppConfig.FONTS.includes(LOCAL_FAMILY)) window.AppConfig.FONTS.push(LOCAL_FAMILY);
    const textTool = window.AppConfig.TOOLS?.find(tool => tool.name === 'text');
    if (textTool?.attributes?.font) textTool.attributes.font.value = LOCAL_FAMILY;
  });

  function open(input) {
    const token = ++generation;
    binding = null;
    const prior = loading;
    loading = (async () => {
    await prior.catch(() => {}); check(token);
    const next = validateBinding(input.binding);
    if ((input.project === undefined) === (input.image === undefined)) fail('COVER_INPUT_REQUIRED');
    await ready; check(token);
    let project;
    if (input.project !== undefined) project = validateProject(input.project, next.canvas);
    else {
      if (!imageData(input.image)) fail('COVER_IMAGE_REQUIRES_HOST_IMPORT');
      const image = new window.Image(); image.src = input.image;
      await image.decode(); check(token);
      const width = image.naturalWidth, height = image.naturalHeight;
      if (!positive(width) || !positive(height)) fail('COVER_IMAGE_INVALID');
      const scale = Math.max(next.canvas.width / width, next.canvas.height / height);
      project = {info:{...next.canvas,version:'4.14.3',layer_active:1,guides:[]},user_fonts:{},
        layers:[{id:1,name:'原作品封面',type:'image',x:(next.canvas.width-width*scale)/2,y:(next.canvas.height-height*scale)/2,
          width:width*scale,height:height*scale,width_original:width,height_original:height,visible:true,opacity:100,
          order:1,composition:'source-over',rotate:0,filters:[],params:{},render_function:null}],
        data:[{id:1,data:input.image}]};
    }
    await window.FileOpen.load_json(project); check(token);
    binding = next;
    return {binding:jsonCopy(binding)};
    })();
    return loading;
  }

  async function exportDraft() {
    if (!binding) fail('COVER_INPUT_REQUIRED');
    const token = generation, current = jsonCopy(binding);
    await ready; check(token);
    if (window.AppConfig.WIDTH !== current.canvas.width || window.AppConfig.HEIGHT !== current.canvas.height) fail('COVER_CANVAS_CHANGED');
    const project = validateProject(window.FileSave.export_as_json(), current.canvas);
    const canvas = document.createElement('canvas');
    canvas.width = current.canvas.width; canvas.height = current.canvas.height;
    window.Layers.convert_layers_to_canvas(canvas.getContext('2d'), null, false);
    const png = await new Promise((resolve, reject) => {
      try { canvas.toBlob(value => value ? resolve(value) : reject(new Error('COVER_EXPORT_FAILED')), 'image/png'); }
      catch (error) { reject(error); }
    });
    check(token);
    if (png.type !== 'image/png' || png.size <= 0 || png.size > 8 * 1024 * 1024) fail('COVER_EXPORT_SIZE_INVALID');
    return {binding:current, image:png, project:new Blob([JSON.stringify(project)],{type:'application/json'})};
  }

  return Object.freeze({ready, open, exportDraft, dispose() { ++generation; binding = null; }});
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.addEventListener('load', () => {
    window.HuizuoCoverEditor = createCoverEditor(window);
    // Display startup failure locally; no upload, filesystem write, or automatic render is performed.
    window.HuizuoCoverEditor.ready.catch(error => {
      const status = document.getElementById('huizuo-cover-status');
      if (status) status.textContent = `封面编辑器加载失败：${error.message}`;
    });
  }, {once:true});
}
