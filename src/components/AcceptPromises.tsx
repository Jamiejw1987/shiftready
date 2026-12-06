'use client';

/** What a temp must confirm before taking a shift: getting there, their own safety boots and hi-vis, and the no-show rule. */
export const promiseText = (postcode: string) => [
  `I can get to ${postcode || 'the site'} in time for the start of the shift`,
  'I have my own safety boots and hi-vis jacket and will wear them',
  'I understand that if I keep accepting shifts and don’t turn up, I’ll be put on hold and taken off any further shifts',
];

export function AcceptPromises({ postcode, ticked, onChange }: { postcode: string; ticked: boolean[]; onChange: (t: boolean[]) => void }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {promiseText(postcode).map((t, i) => (
        <label key={i} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 16, lineHeight: 1.35, cursor: 'pointer' }}>
          <input type="checkbox" checked={!!ticked[i]} onChange={(e) => onChange(ticked.map((v, j) => (j === i ? e.target.checked : v)))}
            style={{ width: 22, height: 22, flex: '0 0 22px', marginTop: 1 }} />
          <span>{t}</span>
        </label>
      ))}
    </div>
  );
}
