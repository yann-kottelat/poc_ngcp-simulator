import { useRef } from 'react';
import { Flow } from '@hapio/hapio-booking-flow-react';

// Storage key the Flow widget's own internal state store persists itself under (confirmed by
// reading the installed package's bundled source, node_modules/@hapio/hapio-booking-flow-react/
// dist/index.es.js — searched for `name: "` and found exactly one `persist` config using this
// name, nothing else). See handleRestartBooking below for why this key, and a full reload, are the
// only reliable way to reset the widget.
const HAPIO_FLOW_STORAGE_KEY = 'hapio-booking-store';

// New tab, per explicit instruction: "by using npm install @hapio/hapio-booking-flow-react, please
// create a new tab for the booking page for Hapio," using the exact `Flow`/`config` usage pattern
// the instruction itself supplied.
//
// Unlike every other page in this app, the widget itself doesn't go through this backend's
// /api/hapio/proxy — `@hapio/hapio-booking-flow-react` is a pre-built component that calls Hapio's
// own API directly from the browser (its own bundled axios), so all it needs from us is the same
// Hapio base URL and API token already sitting in this app's lifted connection state — the exact
// pair HapioConnectionPanel.jsx collects and tests, and every other Hapio page here already receives
// as `hapioCallCtx`/`hapioConfigured` props from AppRoot.jsx. This page takes the raw `hapioBaseUrl`/
// `hapioToken` values instead of a callable proxy, since the widget needs to hold the token itself
// rather than have this app make calls on its behalf — there is deliberately no separate token entry
// or ledger read/write here anymore; Connection settings above is the one place that credential lives.
//
// Per the token's own required scopes (this package's README: location:view, resource:view,
// resource_service:view, service:view, bookable_slot:view, booking:create), this is a customer-
// facing BOOKING flow, not an admin/management screen — it walks someone through picking a Location,
// Service, Resource, Date and Time slot and submitting a booking, exactly mirroring how Hapio itself
// keeps those three entities independent until a Booking ties them together. This page is a preview/
// embed of that customer flow for testing purposes, not a natural fit for "(tcPOS)"/"(Medusa)" style
// labelling since it talks to neither of those.
export default function HapioBookingPage({ hapioBaseUrl, hapioToken, hapioConfigured }) {
  // Adversarial review caught a real gap here: the `key={`${hapioBaseUrl}|${hapioToken}`}` below does
  // force <Flow> to unmount/remount whenever the connection changes, but that alone does NOT give a
  // clean instance — the widget's Zustand `persist` middleware writes selections and the last booking
  // result to the SAME fixed, connection-agnostic localStorage key (HAPIO_FLOW_STORAGE_KEY) no matter
  // which project produced them, and only expires that data on its own timers (storeExpireTime, ~23h;
  // afterBookingExipreTime for a just-completed booking, 5 min) — not on a key change. So switching to
  // a different Hapio project in "Connection settings" without also clicking "Start a new booking"
  // would silently rehydrate the FORMER project's selections (or, within 5 minutes of a completed
  // booking, its finished-booking screen) into the freshly-keyed widget instance, referencing
  // location/service/resource ids that may not even exist under the new credentials.
  //
  // Fixed by clearing that storage key ourselves whenever the connection actually changes (comparing
  // against what it was last render via a ref) — done here in the render body, not an effect, so it
  // runs before the freshly-keyed <Flow> below ever mounts and reads that key back out; `undefined` on
  // the very first render deliberately skips the clear, so a normal page load doesn't wipe a
  // legitimate in-progress or just-finished booking for the connection already configured.
  const prevConnRef = useRef(undefined);
  const currentConn = `${hapioBaseUrl}|${hapioToken}`;
  if (prevConnRef.current !== undefined && prevConnRef.current !== currentConn) {
    try {
      window.localStorage.removeItem(HAPIO_FLOW_STORAGE_KEY);
    } catch {
      // Same non-fatal case as handleRestartBooking below — a blocked localStorage just means the
      // widget's own (unreachable) rehydration is left to whatever it would have done anyway.
    }
  }
  prevConnRef.current = currentConn;

  // The widget only ever moves forward on its own — there's no "book another" button inside it, and
  // its selection/step progress isn't reachable from outside in any *supported* way:
  //  - Which step is showing is a plain `useState` local to the Flow component itself. Once a
  //    booking finishes, an internal effect jumps this to (and locks it on) the final "Completed"
  //    step, with nothing in the widget that ever moves it back. In principle a React `key` change
  //    on <Flow> would force a fresh mount with a fresh useState — but that alone isn't enough (see
  //    below), and there's no cleaner escape hatch offered.
  //  - Its selected Location/Service/Resource/Date/Time and last booking result live in a Zustand
  //    store the widget builds entirely for itself, INSIDE its own bundled code — it is not the
  //    `@hapio/hapio-ui-state-manager` package as also installed alongside it (confirmed by reading
  //    the widget's actual built file: it has no import of that package or of Zustand at all — the
  //    whole store implementation is bundled/inlined into it at its own build time). That makes it a
  //    private singleton this app has no supported way to reach or reset directly — remounting
  //    <Flow> changes nothing here, since the fresh instance reads this same lingering module-level
  //    state straight back out and re-locks itself onto the finished booking immediately.
  //  The one thing that store and this app's own code do share is where it's persisted: Zustand's
  //  persist middleware writes it to this browser's `localStorage` under a fixed key
  //  (HAPIO_FLOW_STORAGE_KEY, confirmed in the bundled source), which this app CAN reach directly —
  //  it's just regular browser storage, same origin. Clearing that key and then fully reloading the
  //  page forces every module (including the widget's private store) to be freshly re-evaluated from
  //  scratch, with nothing left to rehydrate from — a real, clean restart, however many times you
  //  want, without relying on any of the widget's internal implementation staying the way it is today
  //  beyond this one persisted key.
  function handleRestartBooking() {
    try {
      window.localStorage.removeItem(HAPIO_FLOW_STORAGE_KEY);
    } catch {
      // localStorage can throw (private browsing, storage disabled by policy) — reloading below
      // still helps in the common case; only a genuinely blocked localStorage would leave the old
      // booking state to rehydrate, no worse off than not clicking the button at all.
    }
    window.location.reload();
  }

  return (
    <div className="page">
      <div className="card">
        <h2>Hapio booking widget</h2>
        <p className="desc">
          The booking flow below (<code>@hapio/hapio-booking-flow-react</code>) talks straight to
          Hapio's own API from this browser tab — there's no NGCP/tcPOS/Medusa proxy involved — using
          the same Hapio base URL and API token configured in "Connection settings" above. The token
          needs these abilities: <code>location:view</code>, <code>resource:view</code>,{' '}
          <code>resource_service:view</code>, <code>service:view</code>, <code>bookable_slot:view</code>,{' '}
          <code>booking:create</code>.
        </p>
      </div>

      {!hapioConfigured && (
        <div className="card">
          <p className="desc">
            Enter a Hapio base URL and API token in "Connection settings" at the top of the page to
            load the booking flow.
          </p>
        </div>
      )}

      {hapioConfigured && (
        <>
          <div className="btn-row">
            <button className="btn secondary" onClick={handleRestartBooking}>Start a new booking (reloads this page)</button>
            <span style={{ fontSize: 12.5, color: 'var(--muted)' }}>
              The widget has no "book again" step of its own — use this any time (finished or not) to
              clear the current selection/result and start over. It reloads the page to do it, so
              you'll briefly leave and come straight back to this tab.
            </span>
          </div>
          <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
            <Flow key={currentConn} config={{ hapioApiToken: hapioToken, hapioBaseURL: hapioBaseUrl }} />
          </div>
        </>
      )}
    </div>
  );
}
