import { useEffect, useRef, useState } from 'react';
import {
  WEEKDAY_LABELS, dateKey, dateKeyFromDate, formatForEngine, fetchAvailabilityDays,
} from '../lib/bookingEngineBooking.js';

// The month grid the two Ticket Booking tabs use, lifted into a component 2026-09-17 so the Ride
// Booking tab could have "the same calendar view for the day selection as the other booking pages"
// (Yann) without a third hand-rolled copy of it. The markup, the colours, the disabled rules and the
// availability fetch are deliberately identical to BookingEngineTicketBookingPage's — a day picker
// that looked *almost* like the other two would be worse than an honest date field.
//
// WHY A MONTH ENDPOINT AND NOT A MONTH OF SLOTS: `/products/:id/availability-days` returns one
// {date, available, slot_count} row per calendar day, computed server-side by the SAME SlotComputer the
// day view uses. Bucketing slot start times into days client-side computes availability by a second
// path, and the two drift apart the first time either is corrected.
//
// `d.date` is read straight into the Set and deliberately NOT round-tripped through `new Date(d.date)`:
// a bare date-only string parses as UTC midnight, and re-reading it with local getters lands on the
// WRONG calendar day in a negative-UTC-offset timezone — exactly the class of bug this endpoint's
// server-side day bucketing exists to avoid.
//
// The two existing pages keep their own inline copies for now. They carry no render harness, and a
// refactor of a 2000-line page nobody can test is a worse trade than one duplicated grid; migrating
// them onto this component is a small edit whenever they get one.
export default function BookingDayCalendar({
  engineCallCtx, serviceId, loungeId, selectedDateKey, onSelectDate, disabled,
}) {
  const [viewYear, setViewYear] = useState(() => new Date().getFullYear());
  const [viewMonth, setViewMonth] = useState(() => new Date().getMonth());
  const [availableDays, setAvailableDays] = useState(new Set());
  const [monthLoading, setMonthLoading] = useState(false);
  const [monthError, setMonthError] = useState('');
  const monthFetchTokenRef = useRef(0);

  useEffect(() => {
    // Bump the guard token even on the early-return path — otherwise a request already in flight from
    // a since-abandoned selection could still pass the "am I the newest?" check later, since nothing
    // here would have moved the goalposts.
    const myToken = ++monthFetchTokenRef.current;
    if (!serviceId || !loungeId) {
      setAvailableDays(new Set());
      setMonthError('');
      setMonthLoading(false);
      return;
    }
    setMonthLoading(true);
    setMonthError('');
    // The last day's own 23:59:59, not the next month's day-1 midnight: the endpoint excludes a `to`
    // that falls on the following local midnight, so this spelling is what keeps the 31st visible.
    const from = formatForEngine(new Date(viewYear, viewMonth, 1, 0, 0, 0));
    const to = formatForEngine(new Date(viewYear, viewMonth + 1, 0, 23, 59, 59));
    fetchAvailabilityDays(engineCallCtx, serviceId, { from, to, lounge: loungeId })
      .then((days) => {
        if (myToken !== monthFetchTokenRef.current) return;
        setAvailableDays(new Set(days.filter((d) => d && d.available).map((d) => d.date)));
      })
      .catch((e) => {
        if (myToken !== monthFetchTokenRef.current) return;
        setMonthError(e.message || String(e));
      })
      .finally(() => {
        if (myToken === monthFetchTokenRef.current) setMonthLoading(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serviceId, loungeId, viewYear, viewMonth]);

  const monthLabel = new Date(viewYear, viewMonth, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const firstWeekday = new Date(viewYear, viewMonth, 1).getDay();
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const todayK = dateKeyFromDate(new Date());
  const cells = [];
  for (let i = 0; i < firstWeekday; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);

  return (
    <div>
      <div className="btn-row" style={{ marginTop: 0 }}>
        <button className="btn tiny" onClick={() => {
          const d = new Date(viewYear, viewMonth - 1, 1);
          setViewYear(d.getFullYear()); setViewMonth(d.getMonth());
        }}>‹ Prev</button>
        <strong>{monthLabel}</strong>
        <button className="btn tiny" onClick={() => {
          const d = new Date(viewYear, viewMonth + 1, 1);
          setViewYear(d.getFullYear()); setViewMonth(d.getMonth());
        }}>Next ›</button>
        {monthLoading && <span className="status-line">Loading availability…</span>}
        {monthError && <span className="status-line err">✘ {monthError}</span>}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 4, maxWidth: 420, marginTop: 10 }}>
        {WEEKDAY_LABELS.map((w) => (
          <div key={w} style={{ textAlign: 'center', fontSize: 11.5, color: 'var(--muted)', fontWeight: 600 }}>{w}</div>
        ))}
        {cells.map((d, i) => {
          if (d === null) return <div key={`blank${i}`} />;
          const key = dateKey(viewYear, viewMonth, d);
          const available = availableDays.has(key);
          const isPast = key < todayK;
          const isSelected = key === selectedDateKey;
          return (
            <button
              key={key}
              className="btn tiny"
              disabled={disabled || isPast || !available}
              onClick={() => onSelectDate(key)}
              style={{
                opacity: isPast ? 0.35 : (available ? 1 : 0.4),
                background: isSelected ? 'var(--accent)' : (available && !isPast ? '#fff' : '#f2f2f2'),
                // `.btn`'s own CSS sets a white `color` unconditionally (it is meant for
                // solid-accent-background buttons) and `border: none` — both are overridden explicitly
                // for every branch, or available days show white text on the white background above.
                color: isSelected ? '#fff' : (available && !isPast ? 'var(--accent)' : 'var(--muted)'),
                border: `1px solid ${available && !isPast ? 'var(--accent)' : 'var(--border)'}`,
              }}
              title={available ? 'Has availability' : 'No availability'}
            >
              {d}
            </button>
          );
        })}
      </div>
    </div>
  );
}
