import { createCdpSession, CDP_ENDPOINT, waitForBrowserRead } from "./cdp-session.js";
import { PLATFORMS, getPlatformRegistration } from "../platform-registry.js";
import { assertPublicationModeImplemented } from "../publication-mode.js";
import { captureFailureBundle, writeBundleIndex } from "./failure-bundle.js";
import { PLATFORM_ORIGINS } from "../platform-registry.js";
import { PREFLIGHT_PAGES } from "./preflight.js";
import { createSelectorRuntime, selectorRuntimeFor } from "./selector-map.js";
import { loadBundledDriver, currentAdapterVersions, bundleProblemCode } from "./adapter-bundle.js";

const PLATFORM_NAMES = PLATFORMS;

function adapterError(code, message) {
  const error = new Error(message);
  error.code = code;
  error.outcome = "DEFINITIVE_NOT_APPLIED";
  return error;
}

// PB-05: with an adapter bundle root, a verified signed bundle (current, else
// previous) supplies the driver; otherwise the shipped driver. A bundle that
// fails to load falls back to the shipped driver; the reason is kept.
async function loadDriver(platform, options, bundleRoot, bundleProblems) {
  if (bundleRoot) {
    try {
      const loaded = await loadBundledDriver({ root: bundleRoot, platform,
        options: { ...options, clock: typeof options.clock === "function" ? options.clock : undefined } });
      if (loaded.problems?.length) bundleProblems.set(platform, loaded.problems);
      if (loaded.driver) return loaded.driver;
    } catch (error) {
      bundleProblems.set(platform, [error?.problem ?? { slot: "load", code: bundleProblemCode(error, "ADAPTER_BUNDLE_LOAD_FAILED") }]);
    }
  }
  return getPlatformRegistration(platform).loadDriver(options);
}

async function driverFor(drivers, input, operation, options, requireOpen) {
  if (!input || typeof input !== "object" || !getPlatformRegistration(input.platform)) {
    throw adapterError("PLATFORM_ADAPTER_INVALID", `${operation}缺少已接入的平台标识`);
  }
  if (!drivers.has(input.platform)) {
    drivers.set(input.platform, loadDriver(input.platform, options, options.adapterBundleRoot ?? null, options.bundleProblems ?? new Map()));
  }
  const driver = await drivers.get(input.platform);
  requireOpen();
  if (!driver || typeof driver[operation] !== "function") {
    throw adapterError("PLATFORM_ADAPTER_UNAVAILABLE", `${input.platform}.${operation}未装配`);
  }
  return driver;
}

export function createCdpPlatformAdapter({ endpoint = CDP_ENDPOINT, managedProfileDirectory = null, evidenceRoot = undefined, session = null, clock = undefined, identityOwnerSignal = null, failureBundleRoot = null, adapterBundleRoot = null } = {}) {
  const sharedSession = session ?? createCdpSession({
    endpoint,
    managedProfileDirectory,
    screenshotEvidenceDirectory: evidenceRoot,
    identityOwnerSignal,
  });
  const drivers = new Map();
  const bundleProblems = new Map();
  const driverOptions = { session: sharedSession, clock };
  Object.defineProperties(driverOptions, { adapterBundleRoot: { value: adapterBundleRoot }, bundleProblems: { value: bundleProblems } });
  let closed = false;

  function requireOpen() {
    if (closed) throw adapterError("PLATFORM_ADAPTER_CLOSED", "平台CDP适配器已关闭");
  }

  // PB-03: every driver failure leaves a bundle; the original error is rethrown unchanged.
  // Round 3 (selector evidence): chat A's per-operation marks (dev-r3a), plus,
  // from chat B, the in-page matches of the operation's page and the evidence
  // on errors (as `selector_strategy`, not enumerable) for failure bundles and
  // canary alerts.
  async function collectInPage(platform) {
    try {
      const page = typeof sharedSession.failurePage === "function" ? sharedSession.failurePage({ origin: PLATFORM_ORIGINS[platform] }) : null;
      if (page) await selectorRuntimeFor(platform).collect(page);
    } catch { /* evidence is optional */ }
  }
  async function guarded(operation, input) {
    const stepStartedAt = new Date().toISOString();
    let driver = null;
    let since = null;
    try {
      driver = await driverFor(drivers, input, operation, driverOptions, requireOpen);
      // Only this operation's matches go into its receipt, never an earlier publish's.
      since = typeof driver.selectorMark === "function" ? driver.selectorMark() : null;
      const result = await driver[operation](input);
      // Round 3 (chat A): the strategies the selector maps matched, for the publish receipt.
      if (["upload", "resumeCompose", "completeBoundCompose", "preflightSubmit", "submit"].includes(operation) &&
          typeof driver.selectorEvidence === "function" && result && typeof result === "object" && !Object.isFrozen(result) &&
          !Object.hasOwn(result, "selectorStrategies")) {
        await collectInPage(input.platform);
        try { result.selectorStrategies = driver.selectorEvidence(since); } catch { /* evidence is optional */ }
      }
      return result;
    } catch (error) {
      if (driver && since !== null && typeof driver.selectorEvidence === "function" && error && typeof error === "object" && error.selector_strategy == null && !Object.isFrozen(error)) {
        await collectInPage(input.platform);
        try { Object.defineProperty(error, "selector_strategy", { value: driver.selectorEvidence(since), enumerable: false, configurable: true }); } catch { /* evidence is optional */ }
      }
      if (failureBundleRoot && error && typeof error === "object" && !error.failure_bundle) {
        const step = [operation, ...[error.step, error.phase, error.stage].filter(v => typeof v === "string" && /^[A-Za-z0-9_.:-]{1,80}$/u.test(v))].join(":");
        const bundle = await captureFailureBundle({
          page: typeof sharedSession.failurePage === "function" ? sharedSession.failurePage({ origin: PLATFORM_ORIGINS[input?.platform] }) : null,
          // Only a page closed during this step (not an older one on the same origin).
          closedPage: (() => { const closed = typeof sharedSession.failureClosedPage === "function" ? sharedSession.failureClosedPage({ origin: PLATFORM_ORIGINS[input?.platform] }) : null;
            return closed && closed.closed_at >= stepStartedAt ? closed : null; })(),
          signal: input?.signal ?? null,
          hostStateRoot: failureBundleRoot, platform: input?.platform, step, error, stepStartedAt,
          selectorStrategy: error.selector_strategy ?? error.selectorStrategy ?? null,
        }).catch(() => null);
        if (bundle) {
          try { Object.defineProperty(error, "failure_bundle", { value: Object.freeze(bundle), enumerable: true, configurable: true }); } catch { /* frozen error */ }
          await writeBundleIndex(failureBundleRoot, { ...bundle, platform: input?.platform ?? null, error_code: error.code ?? null });
        }
      }
      throw error;
    }
  }

  // Integration (round 2 merge): the login page openLoginPage left open for the
  // user, per platform. While the Host waits for that login it re-checks every few
  // seconds; reading the page the user is scanning (instead of opening and closing
  // a new tab each time) keeps it in front and never interrupts the scan.
  const loginPages = new Map();
  const loginOpenings = new Map();

  function onLoginRoute(tab, config) {
    return tab && !tab.isClosed?.() && [config.loginUrl, config.url].includes(tab.url());
  }

  // PB-08: read-only preflight on a Host-owned inspection page of the platform's
  // home. Opens one tab, waits for the preflight landmarks (login form or
  // account header), reads, closes the tab. Never clicks or types.
  async function preflight(input) {
    requireOpen();
    const platform = input?.platform;
    const page = PREFLIGHT_PAGES[platform];
    if (!page || !getPlatformRegistration(platform)) throw adapterError("PLATFORM_ADAPTER_INVALID", "preflight缺少已接入的平台标识");
    if (input.origin !== undefined && input.origin !== page.origin) throw adapterError("PLATFORM_ORIGIN_MISMATCH", `${platform} preflight origin不匹配`);
    input.signal?.throwIfAborted?.();
    const wait = promise => waitForBrowserRead(promise, input.setReadWindow ? input.signal : undefined);
    const driver = await wait(driverFor(drivers, input, "preflight", driverOptions, requireOpen));
    const held = loginPages.get(platform);
    if (onLoginRoute(held, page)) {
      try {
        await wait(createSelectorRuntime({ platform }).checkLandmarks(held, "preflight", { timeoutMs: 5_000, signal: input.signal ?? null, setReadWindow: input.setReadWindow }));
        input.setReadWindow?.(10_000);
        const result = await wait(driver.preflight(held, { signal: input.setReadWindow ? input.signal : undefined }));
        // Keep reading this tab while the other platforms await their scans.
        if (result.loggedIn || platform !== 'douyin' || !sharedSession.pagesForOrigin) return result;
        const homes = await sharedSession.pagesForOrigin({ origin: page.origin, pathPrefixes: [new URL(page.url).pathname] });
        const other = homes.find(candidate => candidate !== held && candidate.url() === page.url);
        return other ? await wait(driver.preflight(other, { signal: input.signal })) : result;
      } catch (error) {
        if (input.signal?.aborted || !held.isClosed?.()) throw error;
        loginPages.delete(platform);
      }
    } else if (held) loginPages.delete(platform);
    input.setReadWindow?.(30_000);
    const opened = await sharedSession.newInspectionPage({ origin: page.origin, url: page.url, purpose: `${platform.replace(/_/g, "-")}-preflight`, timeoutMs: 30_000, signal: input.signal, setReadWindow: input.setReadWindow });
    try {
      const runtime = createSelectorRuntime({ platform });
      await wait(runtime.checkLandmarks(opened.page, "preflight", { timeoutMs: 20_000, signal: input.signal ?? null, setReadWindow: input.setReadWindow }));
      // The account header can render after the other landmarks: re-read
      // (read-only) until a single name or a login prompt shows, up to 10 s.
      const deadline = Date.now() + 10_000;
      for (;;) {
        input.signal?.throwIfAborted?.();
        input.setReadWindow?.(10_000);
        const result = await wait(driver.preflight(opened.page, { signal: input.setReadWindow ? input.signal : undefined }));
        input.setReadWindow?.(0);
        if (input.keepLoginPage && result.loggedIn === false && onLoginRoute(opened.page, page) &&
            !loginOpenings.has(platform) && !onLoginRoute(loginPages.get(platform), page)) {
          loginPages.set(platform, opened.page);
        }
        if (!result.loggedIn || result.accountName !== null || Date.now() >= deadline) return result;
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    } finally {
      input.setReadWindow?.(30_000);
      if (loginPages.get(platform) !== opened.page) await wait(sharedSession.closeInspectionPage(opened.page)).catch(() => {});
    }
  }

  // PB-08: open the platform's login page in the controlled Chrome and leave it
  // open for the user to scan. No other action.
  async function openLoginPage(input) {
    input?.setReadWindow?.(30_000);
    const check = () => { input?.signal?.throwIfAborted(); requireOpen(); };
    check();
    const page = PREFLIGHT_PAGES[input?.platform];
    if (!page) throw adapterError("PLATFORM_ADAPTER_INVALID", "openLoginPage缺少已接入的平台标识");
    if (input.origin !== undefined && input.origin !== page.origin) throw adapterError("PLATFORM_ORIGIN_MISMATCH", "openLoginPage origin不匹配");
    const held = loginPages.get(input.platform);
    if (onLoginRoute(held, page)) {
      return { opened: true, reused: true, url: page.loginUrl, external_writes_performed: false };
    }
    if (held) loginPages.delete(input.platform);
    const opening = loginOpenings.get(input.platform);
    if (opening) {
      const result = await waitForBrowserRead(opening.promise.catch(error => {
        check();
        if (!opening.signal?.aborted || error !== opening.signal.reason) throw error;
        return openLoginPage(input);
      }), input.signal);
      check();
      return result;
    }
    const promise = sharedSession.newInspectionPage({ origin: page.origin, url: page.loginUrl, purpose: `${input.platform.replace(/_/g, "-")}-login`, timeoutMs: 30_000, signal: input.signal, setReadWindow: input.setReadWindow })
      .then(async opened => {
        try {
          check();
          await waitForBrowserRead(opened.page.bringToFront?.(), input.setReadWindow ? input.signal : undefined).catch(() => {});
          check();
          loginPages.set(input.platform, opened.page);
          return { opened: true, url: page.loginUrl, external_writes_performed: false };
        } catch (error) {
          await sharedSession.closeInspectionPage(opened.page).catch(() => {});
          throw error;
        }
      }).finally(() => loginOpenings.delete(input.platform));
    loginOpenings.set(input.platform, {promise, signal:input.signal});
    return waitForBrowserRead(promise, input.signal);
  }

  return Object.freeze({
    platforms: PLATFORM_NAMES,
    endpoint,
    managedBrowserConnected: () => sharedSession.managedBrowserConnected(),
    openManagedBrowser: (input) => sharedSession.openManagedBrowser(input),
    // PB-05: which adapter each platform runs (shipped or a signed bundle), and why a bundle was skipped.
    adapterVersions: () => ({ versions: currentAdapterVersions(), bundle_problems: Object.fromEntries(bundleProblems) }),
    // Round 9 (interface v2.3): whether this platform's driver reports PB-09 steps. It loads
    // the driver first (no browser action), so the answer is right even before the
    // platform's first operation, when adapterVersions() still shows the shipped default.
    // Async, so it also works through a Host wrapper that makes every method async.
    async stepHookFor(input) {
      requireOpen();
      const platform = input?.platform;
      if (!getPlatformRegistration(platform)) throw adapterError("PLATFORM_ADAPTER_INVALID", "stepHookFor缺少已接入的平台标识");
      if (!drivers.has(platform)) drivers.set(platform, loadDriver(platform, driverOptions, adapterBundleRoot ?? null, bundleProblems));
      await drivers.get(platform);
      requireOpen();
      return currentAdapterVersions()[platform]?.step_hook ?? null;
    },
    preflight,
    openLoginPage,
    async verifyPageTarget(input) {
      requireOpen();
      const binding = await sharedSession.verifyPageTarget(input);
      requireOpen();
      return binding;
    },
    checkPublicationMode(input) {
      requireOpen();
      assertPublicationModeImplemented(input?.platform, input?.plan);
      return { supported: true, external_writes_performed: false };
    },
    async readAccountIdentity(input) {
      requireOpen();
      return guarded("readAccountIdentity", input);
    },
    // Read-only census of one account's management list. A driver without it (another platform, or an adapter bundle
    // built before this read existed) is reported as lacking the capability, never as an empty list.
    async readAccountManagement(input) {
      requireOpen();
      return guarded("readAccountManagement", input);
    },
    async readCreator(input) {
      requireOpen();
      return guarded("readCreator", input);
    },
    async inspectUploadReadiness(input) {
      requireOpen();
      return guarded("inspectUploadReadiness", input);
    },
    async openOriginalWechatDraft(composePageBinding, sourceVideo, check) {
      requireOpen();
      await check();
      const platform = 'wechat_channels', origin = PLATFORM_ORIGINS[platform];
      if (composePageBinding.origin !== origin) throw adapterError("PLATFORM_ORIGIN_MISMATCH", "视频号原页归属不符");
      try {
        const inspected = await guarded("inspectBoundCompose", { platform, origin, composePageBinding, sourceVideo });
        if (!inspected.bound_page_verified || !(inspected.video_sha256_matched || inspected.preview_sha256_matched)) return 'UNVERIFIED';
        const { page } = await sharedSession.readBoundActionPage(composePageBinding);
        await check();
        await page.bringToFront();
        return 'OPENED';
      } catch (error) {
        if (error.code === 'ACTION_PAGE_BINDING_NOT_FOUND' || error.code === 'ACTION_PAGE_BINDING_DRIFT') return 'PAGE_LOST';
        throw error;
      }
    },
    async inspectBoundCompose(input) {
      requireOpen();
      return guarded("inspectBoundCompose", input);
    },
    async abandonResumeCollision(input) {
      requireOpen();
      return guarded("abandonResumeCollision", input);
    },
    async retireFailedUpload(input) {
      requireOpen();
      return guarded("retireFailedUpload", input);
    },
    async openCoverUploadChooser(input) {
      requireOpen();
      return guarded("openCoverUploadChooser", input);
    },
    async inspectUncertainUpload(input) {
      requireOpen();
      return guarded("inspectUncertainUpload", input);
    },
    async upload(input) {
      requireOpen();
      return guarded("upload", input);
    },
    async resumeCompose(input) {
      requireOpen();
      return guarded("resumeCompose", input);
    },
    async completeBoundCompose(input) {
      requireOpen();
      return guarded("completeBoundCompose", input);
    },
    async inspectOrphanCompose(input) {
      requireOpen();
      return guarded("inspectOrphanCompose", input);
    },
    async preflightSubmit(input) {
      requireOpen();
      return guarded("preflightSubmit", input);
    },
    async submit(input) {
      requireOpen();
      return guarded("submit", input);
    },
    async close() {
      if (closed) return;
      closed = true;
      await sharedSession.close();
      await Promise.allSettled(Array.from(loginOpenings.values(), opening => opening.promise));
      loginPages.clear();
    }
  });
}

export const PLATFORM_ADAPTERS = PLATFORM_NAMES;
