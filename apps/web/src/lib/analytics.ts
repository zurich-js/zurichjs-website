/**
 * PostHog on the public pages: page views and the named clicks of @zurichjs/design/analytics, without
 * cookies, browser storage or profiles (docs/systems/web.md, Analytics). Options as documented for
 * cookieless mode: https://posthog.com/docs/privacy/data-collection
 */

/**
 * The only pages that load PostHog. Not here: anything with an account, a token in its address, or a
 * field for a person's data (contact, talk proposals, volunteering, partners, donations, feedback),
 * speaker profiles, and pages search engines are told to skip. A new page is off until it is added.
 */
const PAGES = new Set([
  '/',
  '/about',
  '/about/why-zurichjs',
  '/ai-context',
  '/conferences/tech-conferences-zurich',
  '/events',
  '/media',
  '/meetups/ai-ml-zurich',
  '/meetups/javascript-zurich',
  '/membership',
  '/membership/terms',
  '/policies/code-of-conduct',
  '/policies/privacy-policy',
  '/policies/refund-policy',
  '/policies/terms-and-conditions',
  '/speakers',
  '/today',
  '/waitlist/conf',
]);
/** One event's page and its photos. */
const PAGES_BELOW = /^\/(?:events|media)\/[^/]+$/;

/** `path` is the page's own path at build time, never the address in the browser. */
export const analyticsAllowed = (path: string) => PAGES.has(path) || PAGES_BELOW.test(path);

interface CapturedEvent {
  event: string;
  properties: Record<string, unknown>;
  [key: string]: unknown;
}

const EVENTS = new Set(['$pageview', 'rsvp_handoff_click', 'conf_outbound_click', 'share_click', 'ics_download', 'rating_submit']);
/** What PostHog's cookieless mode needs, a rough kind of device, and our own click properties. */
const PROPERTIES = new Set([
  'token',
  'distinct_id',
  '$cookieless_mode',
  '$process_person_profile',
  '$host',
  '$raw_user_agent',
  '$timezone',
  '$time',
  '$insert_id',
  '$lib',
  '$lib_version',
  '$browser',
  '$os',
  '$device_type',
  'eventId',
  'calendar',
  'target',
  'placement',
  'confstate',
]);

/** The event as it may be sent: only these properties, and the page's own path in place of the address. */
export function minimalEvent(captured: CapturedEvent | null, page: { origin: string; path: string }): CapturedEvent | null {
  if (!captured || !EVENTS.has(captured.event)) return null;
  const { uuid, event, timestamp } = captured;
  const properties = Object.fromEntries(Object.entries(captured.properties).filter(([key]) => PROPERTIES.has(key)));
  return { uuid, event, timestamp, properties: { ...properties, $current_url: page.origin + page.path, $pathname: page.path } };
}

export const postHogOptions = (host: string, page: { origin: string; path: string }) => ({
  api_host: host,
  cookieless_mode: 'always',
  persistence: 'memory',
  person_profiles: 'never',
  respect_dnt: true,
  capture_pageview: true,
  capture_pageleave: false,
  autocapture: false,
  capture_dead_clicks: false,
  capture_heatmaps: false,
  capture_performance: false,
  capture_exceptions: false,
  disable_session_recording: true,
  disable_surveys: true,
  // Nothing switched on in PostHog's project settings can load more scripts or turn a feature back on.
  disable_external_dependency_loading: true,
  advanced_disable_flags: true,
  save_referrer: false,
  save_campaign_params: false,
  before_send: (captured: CapturedEvent | null) => minimalEvent(captured, page),
});

type PostHogWindow = Window & { posthog?: { init: (key: string, options: ReturnType<typeof postHogOptions>) => void } };

/** Removes what PostHog stored in this browser before it was cookieless. */
function forgetStored(key: string) {
  const name = `ph_${key}_posthog`;
  const expired = `${name}=; Max-Age=0; Path=/`;
  document.cookie = expired;
  document.cookie = `${expired}; Domain=.${location.hostname.split('.').slice(-2).join('.')}`;
  try {
    localStorage.removeItem(name);
  } catch {
    // Storage is blocked: nothing was stored.
  }
}

export function startAnalytics(key: string, host: string, path: string) {
  if (!key) return;
  forgetStored(key);
  const { doNotTrack, globalPrivacyControl } = navigator as Navigator & { globalPrivacyControl?: boolean };
  if (doNotTrack === '1' || globalPrivacyControl) return;
  const load = () => {
    const script = document.createElement('script');
    script.src = `${host.replace('.i.posthog.com', '-assets.i.posthog.com')}/static/array.js`;
    script.async = true;
    script.onload = () => (window as PostHogWindow).posthog?.init(key, postHogOptions(host, { origin: location.origin, path }));
    document.head.append(script);
  };
  if (document.readyState === 'complete') load();
  else window.addEventListener('load', load);
}
