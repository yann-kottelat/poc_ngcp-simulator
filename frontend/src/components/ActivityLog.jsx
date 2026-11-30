import { useState } from 'react';

// Kumo (and Medusa) error bodies are real ASP.NET/EF error payloads —
// `title`/`detail`/`exceptionDetails`, the latter a full stack trace that can
// run to several KB. Two bugs this used to have: (1) it JSON.stringify'd the
// *whole* response object again before slicing, so any embedded "\r\n" in a
// string field showed up as the literal two characters "\r\n" rather than a
// line break; (2) it hard-capped at 400 characters, which cut off a
// DbUpdateException's inner-exception text (the part that actually names the
// violated constraint/column) well before the useful part. This renders the
// structured fields directly with real line breaks, uncapped inside a
// scrollable box, plus a copy-to-clipboard button so the full text is easy to
// hand off verbatim.

function ErrorDetail({ data }) {
  const [copied, setCopied] = useState(false);

  // Kumo's own error shape (RFC 9110 problem-details-ish): title/detail/
  // exceptionDetails. Fall back to a pretty-printed dump of whatever came
  // back if it doesn't look like that shape (e.g. a plain string, or a
  // completely different error format from some other host).
  const isObject = data && typeof data === 'object';
  const title = isObject ? data.title : null;
  const detail = isObject ? data.detail : null;
  const exceptionDetails = isObject ? data.exceptionDetails : null;
  const fullText = typeof data === 'string' ? data : JSON.stringify(data, null, 2);

  function handleCopy() {
    navigator.clipboard?.writeText(fullText).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  }

  return (
    <div style={{ marginTop: 4 }}>
      {(title || detail) && (
        <div style={{ color: '#ff8080', marginTop: 3 }}>
          {title && <strong>{title}</strong>}
          {title && detail && ' — '}
          {detail}
        </div>
      )}
      <pre className="json-dump" style={{ marginTop: 6, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
        {exceptionDetails || fullText}
      </pre>
      <button className="btn secondary" style={{ marginTop: 4, fontSize: 11, padding: '3px 8px' }} onClick={handleCopy}>
        {copied ? '✔ Copied' : 'Copy full error'}
      </button>
    </div>
  );
}

export default function ActivityLog({ entries }) {
  return (
    <div className="card">
      <h2>Activity log</h2>
      <div id="log">
        {entries.length === 0 && <div className="entry">No calls yet.</div>}
        {entries.map((e) => {
          const ok = e.result && e.result.ok;
          const statusText = e.result ? `${e.result.status} ${e.result.statusText || ''}`.trim() : 'network error';
          return (
            <div className="entry" key={e.id}>
              <span className={ok ? 'm-ok' : 'm-err'}>{ok ? '✔' : '✘'} {e.method}</span>{' '}
              <span className="m-path">{e.apiPath}</span> — {statusText}
              {!ok && e.result && <ErrorDetail data={e.result.data} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}
