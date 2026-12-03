'use client';
import { useState } from 'react';

export interface Series { key: string; label: string }
const COLORS = ['var(--s1)', 'var(--s2)'];
export const Legend = ({ series }: { series: Series[] }) => series.length > 1 ? <div className="legend">{series.map((s, i) => <span key={s.key}><i style={{ background: COLORS[i] }} />{s.label}</span>)}</div> : null;

/** Grouped columns over time, with a hover/focus tooltip and a screen-reader table. */
export function Columns({ rows, x, series, label }: { rows: any[]; x: string; series: Series[]; label: string }) {
  const [at, setAt] = useState<number | null>(null);
  const W = 680, H = 190, L = 30, B = 20, step = (W - L) / rows.length;
  const top = Math.max(4, ...rows.flatMap((r) => series.map((s) => r[s.key])));
  const unit = Math.ceil(top / 4), max = unit * 4, y = (v: number) => (H - B) * (1 - v / max);
  const bar = Math.min(14, (step - 8) / series.length - 2);
  const short = (v: string) => v.slice(8) + '/' + v.slice(5, 7);
  return <div className="chart"><Legend series={series} />
    <div style={{ position: 'relative' }} onMouseLeave={() => setAt(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
        {[0, 1, 2, 3, 4].map((n) => <g key={n}><line x1={L} x2={W} y1={y(n * unit)} y2={y(n * unit)} stroke="var(--line)" /><text x={L - 6} y={y(n * unit) + 4} textAnchor="end">{n * unit}</text></g>)}
        {rows.map((r, i) => <g key={r[x]} onMouseEnter={() => setAt(i)}>
          <rect x={L + i * step} width={step} height={H} fill={at === i ? 'var(--sunken)' : 'transparent'} />
          {series.map((s, j) => { const h = H - B - y(r[s.key]), bx = L + i * step + step / 2 + (j - series.length / 2) * (bar + 2) + 1, q = Math.min(4, h);
            return h > 0 && <path key={s.key} fill={COLORS[j]} d={`M${bx} ${H - B}v${-(h - q)}q0 ${-q} ${q} ${-q}h${bar - 2 * q}q${q} 0 ${q} ${q}v${h - q}z`} />; })}
          {(i % 2 === 1 || rows.length < 8) && <text x={L + i * step + step / 2} y={H - 4} textAnchor="middle">{short(r[x])}</text>}
        </g>)}
      </svg>
      {at !== null && <div className="tip" style={{ left: `${((L + at * step + step / 2) / W) * 100}%` }}><b>{short(rows[at][x])}</b>{series.map((s) => <div key={s.key}>{s.label}: <span className="num">{rows[at][s.key]}</span></div>)}</div>}
    </div>
    <div className="sr"><table><caption>{label}</caption><tbody>{rows.map((r) => <tr key={r[x]}><th scope="row">{r[x]}</th>{series.map((s) => <td key={s.key}>{s.label} {r[s.key]}</td>)}</tr>)}</tbody></table></div>
  </div>;
}

/** Horizontal bars with direct value labels: magnitude by category. */
export function Bars({ rows, x, series }: { rows: any[]; x: string; series: Series[] }) {
  const max = Math.max(1, ...rows.flatMap((r) => series.map((s) => r[s.key])));
  return <div className="chart"><Legend series={series} /><div className="bars">{rows.map((r, i) => [
    <div key={'l' + i}>{r[x]}</div>,
    <div key={'b' + i} style={{ display: 'grid', gap: 2 }}>{series.map((s, j) => <div className="bar" key={s.key} title={`${r[x]}, ${s.label}: ${r[s.key]}`}><i style={{ width: `${(r[s.key] / max) * 82}%`, background: COLORS[j] }} /><span className="num small">{r[s.key].toLocaleString('en')}</span></div>)}</div>,
  ])}</div></div>;
}
