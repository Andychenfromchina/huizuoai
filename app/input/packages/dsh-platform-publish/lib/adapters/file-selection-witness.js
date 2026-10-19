// Serialized into the exact input's execution context. This observes selection;
// it never selects a file, prevents an event, uploads, or authorizes a retry.
export function armImageSelectionWitness(node, { origin, path, expectedName, expectedSize, expectedSha256, allowPostEventDetach=false }) {
  const here = () => location.origin === origin && location.pathname === path;
  const valid = () => here() && node.isConnected === true && node.tagName === 'INPUT' &&
    node.type === 'file' && !node.disabled;
  if (!valid() || node.files?.length !== 0 || !Number.isSafeInteger(expectedSize) ||
      expectedSize < 1 || expectedSize > 8388608 || !/^[a-f0-9]{64}$/.test(expectedSha256) ||
      typeof expectedName !== 'string' || !expectedName) throw Error('IMAGE_WITNESS_PRECONDITION');
  let dispatched = false, disposed = false, reason = null, file = null, hash = null;
  const events = new Set();
  const cleanup = () => {
    window.removeEventListener('input', observe, true);
    window.removeEventListener('change', observe, true);
  };
  const observe = event => {
    if (event.target !== node) return;
    if (!dispatched || !valid() || event.isTrusted !== true || events.has(event.type)) {
      reason = 'IMAGE_WITNESS_EVENT_INVALID'; return;
    }
    events.add(event.type);
    const current = node.files?.length === 1 ? node.files[0] : null;
    // Some SPAs clear FileList in their input handler before change. The first
    // trusted event retains the immutable File; an empty later event is not a
    // second selection. A different non-empty File is never accepted.
    if (!current && file && event.type === 'change') return;
    if (!current || (file && current !== file) || current.name !== expectedName ||
        current.size !== expectedSize || !/^image\//.test(current.type || '')) {
      reason = 'IMAGE_WITNESS_FILE_MISMATCH'; return;
    }
    if (!file) {
      file = current;
      hash = file.arrayBuffer().then(bytes => crypto.subtle.digest('SHA-256', bytes))
        .then(bytes => Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join(''))
        .catch(() => { reason = 'IMAGE_WITNESS_HASH_FAILED'; return null; });
    }
  };
  window.addEventListener('input', observe, true);
  window.addEventListener('change', observe, true);
  const expiry = setTimeout(() => { reason = 'IMAGE_WITNESS_EXPIRED'; cleanup(); }, 30000);
  return {
    isBoundTo(candidate) { return !disposed && !reason && valid() && candidate === node && node.files?.length === 0; },
    beforeDispatch() {
      if (disposed || reason || dispatched || !valid() || node.files?.length !== 0) throw Error('IMAGE_WITNESS_DRIFT');
      dispatched = true;
    },
    async read() {
      let timer;
      const digest = await Promise.race([hash || Promise.resolve(null), new Promise(resolve => {
        timer = setTimeout(() => { reason = 'IMAGE_WITNESS_HASH_TIMEOUT'; resolve(null); }, 5000);
      })]);
      clearTimeout(timer);
      // The trusted event captured the exact immutable File while the node was
      // connected. A SPA may replace that node after handling the event; this
      // optional mode preserves the event proof, not the new node's identity.
      if (disposed || (!valid() && !(allowPostEventDetach && here() && dispatched && events.size>0 && file && node.isConnected===false))) reason = 'IMAGE_WITNESS_DRIFT';
      if (node.files?.length > 1 || (node.files?.length === 1 && node.files[0] !== file)) reason = 'IMAGE_WITNESS_FILE_DRIFT';
      const verified = !reason && dispatched && events.size > 0 && !!file && digest === expectedSha256;
      return { schema_version: 'image-selection-witness.v1', proof_scope: 'EXACT_NODE_TRUSTED_SELECTION_EVENT',
        verified, reason: reason || (verified ? null : 'IMAGE_WITNESS_MISSING_OR_SHA_MISMATCH'),
        event_count: events.size, post_selected_count: node.files?.length ?? null, post_node_connected:node.isConnected===true,
        observed_sha256: digest, publication_or_retry_permission: false };
    },
    dispose() { disposed = true; cleanup(); clearTimeout(expiry); file = null; hash = null; }
  };
}

// Required for new selections only. Cannot reconstruct historical selection
// evidence after FileList has already been cleared or after a Host restart.
export async function selectSealedImageWithWitness(session, page, locator, asset, { origin, path, onBeforeMutation, allowPostEventDetach=false }) {
  const expectedName = asset.path.split(/[\\/]/).at(-1);
  const witness = await locator.evaluateHandle(armImageSelectionWitness, {
    origin, path, expectedName, expectedSize: Number(asset.byteSize), expectedSha256: asset.sha256,allowPostEventDetach
  });
  try {
    await session.setFileInput(page, locator, asset.path, {
      requireUnique: true, requireEmpty: true,
      onBeforeMutation: async () => {
        if (!await locator.evaluate((node, state) => state.isBoundTo(node), witness)) throw Error('IMAGE_WITNESS_DRIFT');
        await witness.evaluate(state => state.beforeDispatch());
        await onBeforeMutation?.();
      }
    });
    return await witness.evaluate(state => state.read());
  } finally {
    await witness.evaluate(state => state.dispose()).catch(() => {});
    await witness.dispose().catch(() => {});
  }
}
