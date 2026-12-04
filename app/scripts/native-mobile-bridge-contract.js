const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { integrateNativeShellServerSource } = require('../ui/native-shell-server-integration');

const marker = 'app.get("/index.html", (req, res) => {';
const source = `const app = { use() {}, get() {} };\n${marker}\n  return true;\n});\n`;
const integrated = integrateNativeShellServerSource(source);

assert(integrated.includes('native-mobile-bridge.js'), 'native bridge script must be injected');
assert(integrated.includes('req.path !== "/"'), 'homepage route must be intercepted');
assert(integrated.includes('req.path !== "/index.html"'), 'index route must be intercepted');
assert(integrated.includes('Cache-Control'), 'native homepage response must control caching');
assert(
  integrated.includes('injectInterruptedStreamRecovery'),
  'homepage runtime must apply interrupted-stream recovery before serving the page'
);
assert.strictEqual(
  integrateNativeShellServerSource(integrated),
  integrated,
  'native shell integration must be idempotent'
);

assert.throws(
  () => integrateNativeShellServerSource('const app = {};'),
  (error) => error && error.code === 'NATIVE_SHELL_INDEX_MARKER_INVALID'
);

const bridgePath = path.join(__dirname, '..', 'native-mobile-bridge.js');
const bridgeSource = fs.readFileSync(bridgePath, 'utf8');
assert.doesNotThrow(() => new Function(bridgeSource), 'native mobile bridge must parse as JavaScript');
assert(bridgeSource.includes("plugins.App.addListener('appUrlOpen'"), 'native bridge must listen for app URL opens');
assert(bridgeSource.includes("url.protocol === 'https:'"), 'native bridge must explicitly require HTTPS for web links');
assert(bridgeSource.includes("url.protocol === 'unbound:'"), 'native bridge must support the controlled UNBOUND custom scheme');
assert(bridgeSource.includes("url.username || url.password || url.port"), 'native bridge must reject credential-bearing or custom-port links');
assert(bridgeSource.includes("const LOCAL_PROTOCOL = String(location.protocol || '')"), 'native bridge must capture the actual local scheme');
assert(bridgeSource.includes("const LOCAL_HOST = String(location.host || '')"), 'native bridge must capture the actual local host');
assert(bridgeSource.includes('parsed.protocol !== LOCAL_PROTOCOL || parsed.host !== LOCAL_HOST'), 'native bridge must compare local scheme and host instead of URL.origin');
assert(bridgeSource.includes('return `${LOCAL_BASE}${route}${url.search}${url.hash}`'), 'native navigation must build destinations from the custom-scheme-safe local base');
assert(!bridgeSource.includes('parsed.origin !== location.origin'), 'native bridge must not rely on URL.origin for custom Capacitor schemes');
assert(bridgeSource.includes("parsed.pathname !== raw"), 'native bridge must reject normalized traversal-style paths');
assert(bridgeSource.includes("input.length > 2048"), 'native bridge must bound incoming deep-link length');
assert(bridgeSource.includes("url.search.length > 1024 || url.hash.length > 1024"), 'native bridge must bound query and fragment length');
assert(bridgeSource.includes("unbound:deep-link-blocked"), 'blocked native links should emit a local diagnostic event without navigating');
assert(bridgeSource.includes("destination !== location.href"), 'native deep links should avoid pointless same-page reloads');

const iosCustomRoute = new URL('/privacy.html', 'capacitor://localhost');
assert.strictEqual(iosCustomRoute.origin, 'null', 'standard URL.origin is opaque for the Capacitor iOS custom scheme');
assert.strictEqual(iosCustomRoute.protocol, 'capacitor:');
assert.strictEqual(iosCustomRoute.host, 'localhost');

const routeMatch = bridgeSource.match(/const APP_LINK_ROUTES = new Set\(\[([\s\S]*?)\]\);/);
assert(routeMatch, 'native bridge must define an explicit deep-link route allowlist');
const routeBlock = routeMatch[1];
for (const route of ['/', '/index.html', '/terms.html', '/privacy.html', '/advertisers.html', '/connected-apps.html']) {
  assert(routeBlock.includes(`'${route}'`), `native deep-link allowlist should include ${route}`);
}
for (const blocked of ['/api/', '/admin.html', '/advertising-admin.html']) {
  assert(!routeBlock.includes(blocked), `native deep-link allowlist must not expose ${blocked}`);
}

assert(bridgeSource.includes("['home', '/']"), 'custom UNBOUND deep links should support a home alias');
assert(bridgeSource.includes("['terms', '/terms.html']"), 'custom UNBOUND deep links should support Terms');
assert(bridgeSource.includes("['privacy', '/privacy.html']"), 'custom UNBOUND deep links should support Privacy');
assert(bridgeSource.includes("['apps', '/connected-apps.html']"), 'custom UNBOUND deep links should support connected apps');

// Warm and cold native launches must share exactly the same allowlist and navigation path.
assert(bridgeSource.includes('const navigateAppUrl = (value)'), 'native bridge should centralize safe deep-link navigation');
assert(bridgeSource.includes("plugins.App.addListener('appUrlOpen', ({ url }) => {\n      navigateAppUrl(url);"), 'warm app URL events must use the shared safe navigator');
assert(bridgeSource.includes("typeof plugins.App.getLaunchUrl === 'function'"), 'native bridge should support Capacitor cold-start launch URLs');
assert(bridgeSource.includes('const launch = await plugins.App.getLaunchUrl()'), 'cold-start URL should be read through Capacitor App.getLaunchUrl');
assert(bridgeSource.includes('if (launch?.url) navigateAppUrl(launch.url)'), 'cold-start URLs must pass through the same safe navigator');
assert(!bridgeSource.includes('location.assign(launch.url)'), 'cold-start URLs must never bypass normalization');

// Native session resync must react to real account changes without turning transient outages into logouts.
assert(bridgeSource.includes('let accountSnapshot = null'), 'native bridge should keep a baseline account snapshot');
assert(bridgeSource.includes('let nativeReloadPending = false'), 'native bridge should prevent duplicate resume reloads');
assert(bridgeSource.includes('const buildAccountSnapshot = (state)'), 'native bridge should normalize UI-relevant account state before comparing it');
assert(bridgeSource.includes("auth?.status === 401"), 'a verified 401 should become a stable signed-out snapshot');
assert(bridgeSource.includes('if (!auth?.ok || !auth?.body?.user) return null'), 'transient or malformed auth failures must not look like signed-out state');
assert(bridgeSource.includes('if (!access?.ok || !access?.body?.access) return null'), 'signed-in access outages must not force UI resync');
assert(bridgeSource.includes('.sort((left, right) => left.key.localeCompare(right.key))'), 'capabilities should be ordered before snapshot comparison');
assert(bridgeSource.includes('synchronizeUi = false'), 'native state refresh should be non-disruptive by default');
assert(bridgeSource.includes('previousSnapshot !== null'), 'initial native state discovery must only establish a baseline');
assert(bridgeSource.includes('nextSnapshot !== null'), 'unknown/transient state must not trigger navigation');
assert(bridgeSource.includes('previousSnapshot !== nextSnapshot'), 'native UI resync should happen only after a meaningful account-state change');
assert(bridgeSource.includes('unbound:native-session-changed'), 'native bridge should emit a local session-change diagnostic before resync');
assert(bridgeSource.includes("{ reason: 'account-state-changed' }"), 'session-change event should not expose account/session data');
assert(bridgeSource.includes('window.setTimeout(() => location.reload(), 0)'), 'native account changes should reload once so the existing web bootstrap resyncs all UI state');
assert(
  bridgeSource.includes("if (isActive) refreshNativeState({ synchronizeUi: true }).catch(() => {});"),
  'native app resume should perform guarded UI synchronization'
);
assert(
  bridgeSource.includes('installAppLinkHandler(),\n    refreshNativeState()'),
  'initial native startup should establish the account baseline without forcing a reload'
);

console.log('Unbound Intelligence native deep-link registration, custom-scheme routing, cold-start routing, and session-resync checks passed.');
