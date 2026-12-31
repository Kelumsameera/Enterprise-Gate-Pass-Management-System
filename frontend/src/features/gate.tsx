'use client';
import Link from 'next/link';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { distance, PASS_TYPES, type PassType } from '@shared/domain';
import { Journey } from '@/components/action-form';
import { Icon, type IconName } from '@/components/icons';
import { Alert, Badge, Button, Checkbox, Empty, Facts, Input, LinkButton, Loaded, Modal, PageHead, Pager, Panel, PassTypeLabel, PhotoInput, Segments, Select, Table, Tabs, type Column } from '@/components/ui';
import { useData, useNow } from '@/hooks/data';
import { useSession } from '@/providers/session';
import { api, jpeg, request, type ApiError } from '@/services/api';
import { dateTime, span, timeOnly, typeName, words, type Tone } from '@/utils/format';
import { IncidentForm } from './incidents';
import { local, mark, say, t } from '@/i18n';
import { awayFacts, Direction, itemNote, passFacts } from './passes';

let audio: AudioContext | undefined;
function beep(ok: boolean) {
  if (localStorage.getItem('gpms-sound') === 'off') return;
  if (typeof AudioContext === 'undefined') return; // a missing sound must never hide a gate result
  audio ??= new AudioContext();
  const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime;
  o.frequency.value = ok ? 880 : 220;
  g.gain.setValueAtTime(0.2, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + (ok ? 0.18 : 0.5));
  o.connect(g).connect(audio.destination);
  o.start();
  o.stop(t + 0.5);
}

const CAMERA_ERRORS: Record<string, string> = {
  insecure: mark('The camera only works over a secure (HTTPS) connection.'),
  NotAllowedError: mark('Camera access is blocked. Allow the camera for this site in the browser settings, then try again.'),
  NotFoundError: mark('No camera was found on this device. Use a handheld scanner or find the pass by name.'),
  NotReadableError: mark('The camera is being used by another app. Close that app, then try again.'),
};
function Camera({ onCode }: { onCode: (c: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState(''), [ready, setReady] = useState(false), [attempt, setAttempt] = useState(0);
  const [cameras, setCameras] = useState<[string, string][]>([]), [chosen, setChosen] = useState(() => localStorage.getItem('gpms-camera') ?? '');
  const found = useEffectEvent(onCode);
  useEffect(() => {
    let stream: MediaStream | undefined, timer: ReturnType<typeof setTimeout>, stopped = false;
    const size = { width: { ideal: 1280 }, height: { ideal: 720 } };
    const start = (video: MediaTrackConstraints) => navigator.mediaDevices.getUserMedia({ video });
    (async () => {
      if (!navigator.mediaDevices) throw Object.assign(new Error(), { name: 'insecure' });
      // The rear camera is preferred until someone picks another; a saved camera may have been unplugged.
      const rear = { ...size, facingMode: { ideal: 'environment' } };
      stream = chosen ? await start({ ...size, deviceId: { exact: chosen } }).catch((e) => { if (e.name === 'NotAllowedError') throw e; return start(rear); }) : await start(rear);
      const el = video.current;
      if (stopped || !el) return stream.getTracks().forEach((t) => t.stop());
      el.srcObject = stream;
      await el.play();
      const all = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput' && d.deviceId);
      const decode = (await import('jsqr')).default;
      if (stopped) return;
      setCameras(all.map((d, i) => [d.deviceId, d.label || say('Camera {v}', { v: i + 1 })]));
      setReady(true);
      const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      const tick = () => {
        if (stopped) return;
        if (el.videoWidth) {
          canvas.width = 640;
          canvas.height = Math.round((640 * el.videoHeight) / el.videoWidth);
          ctx.drawImage(el, 0, 0, canvas.width, canvas.height);
          const hit = decode(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height, { inversionAttempts: 'dontInvert' });
          if (hit?.data) return found(hit.data); // the parent closes the camera, so one code is read once
        }
        timer = setTimeout(tick, 120);
      };
      stream.getVideoTracks()[0].addEventListener('ended', () => { if (!stopped) { setReady(false); setError(say('The camera was disconnected.')); } });
      tick();
    })().catch((e) => { if (!stopped) setError(say(CAMERA_ERRORS[e.name] ?? mark('The camera could not be started. Use a handheld scanner or find the pass by name.'))); });
    return () => { stopped = true; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, [chosen, attempt]);
  if (error) return <div className="stack"><Alert tone="warn">{error}</Alert><div><Button onClick={() => { setError(''); setReady(false); setAttempt(attempt + 1); }}>{t('Try again')}</Button></div></div>;
  return <div className="stack">{!ready && <div className="muted" role="status"><span className="spin" />{' '}{t('Starting the camera')}</div>}
    <div className="video"><video ref={video} muted playsInline aria-label={t('Camera view')} /></div>
    {cameras.length > 1 && <Select label={t('Camera')} options={cameras} value={cameras.some(([id]) => id === chosen) ? chosen : cameras[0][0]} onChange={(e) => { setReady(false); setChosen(e.target.value); localStorage.setItem('gpms-camera', e.target.value); }} />}</div>;
}

/** On a phone or tablet a selected field opens the keyboard over the page. A handheld scanner finds its field without that, see below. */
const touch = () => window.matchMedia('(pointer: coarse)').matches;
/** Handheld scanners type like a keyboard. A scan that starts while no text field is active goes to the scan field. */
function useScannerKeys(input: { current: HTMLInputElement | null }) {
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key.length !== 1 || e.key === ' ' || e.ctrlKey || e.altKey || e.metaKey) return;
      if ((e.target as HTMLElement).closest('input:not([type=checkbox]), select, textarea, dialog')) return;
      input.current?.focus();
    };
    document.addEventListener('keydown', on);
    return () => document.removeEventListener('keydown', on);
  }, [input]);
}

/** Live link to the server, from the event stream and the browser's own network state. */
export function useConnected() {
  const [on, setOn] = useState(() => typeof window === 'undefined' || ((window as any).gpmsConnected ?? navigator.onLine));
  useEffect(() => {
    const live = (e: Event) => setOn((e as CustomEvent<boolean>).detail && navigator.onLine), net = () => setOn(navigator.onLine && (window as any).gpmsConnected !== false);
    window.addEventListener('gpms-connection', live); window.addEventListener('online', net); window.addEventListener('offline', net);
    return () => { window.removeEventListener('gpms-connection', live); window.removeEventListener('online', net); window.removeEventListener('offline', net); };
  }, []);
  return on;
}
function Connection() {
  const on = useConnected();
  return on ? <span className="conn ok" role="status"><span className="conn-dot" />{t('Connected')}</span>
    : <span className="conn bad" role="alert"><span className="conn-dot" />{t('No connection. Do not allow passage on this screen; follow the emergency procedure.')}</span>;
}
/** Full screen for a gate PC or tablet: no menus, larger controls. Escape or the button leaves it. */
function useKiosk() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    document.body.classList.toggle('kiosk', on);
    const left = () => { if (!document.fullscreenElement) setOn(false); };
    document.addEventListener('fullscreenchange', left);
    return () => { document.removeEventListener('fullscreenchange', left); document.body.classList.remove('kiosk'); };
  }, [on]);
  const toggle = () => {
    if (on) { if (document.fullscreenElement) void document.exitFullscreen(); setOn(false); return; }
    setOn(true);
    document.documentElement.requestFullscreen?.().catch(() => {}); // the layout still changes where full screen is not allowed
  };
  return [on, toggle] as const;
}

/** A server outside the factory can show gate activity but never record it. */
export function GateScan() {
  const { settings } = useSession();
  return settings.gateMovements ? <Scanner /> : <><PageHead title={t('Scan and verify')} /><Alert>{t('This server does not record gate movements. Use the system at the gate.')}</Alert></>;
}
type Method = 'QR' | 'EMPLOYEE_NUMBER' | 'VEHICLE_NUMBER' | 'PASS_REFERENCE' | 'VISITOR_NAME';
const METHODS: [Method, string, IconName][] = [['QR', mark('Scan QR Code'), 'scan'], ['EMPLOYEE_NUMBER', mark('Employee Number'), 'user'], ['VEHICLE_NUMBER', mark('Vehicle Registration Number'), 'truck'], ['PASS_REFERENCE', mark('Gate Pass Reference Number'), 'pass'], ['VISITOR_NAME', mark('Visitor name'), 'badge']];

function Scanner() {
  const { user, settings, can, toast } = useSession();
  const gates = useData<any[]>('/gates');
  const mine = (gates.data ?? []).filter((g) => g.isActive && user.gateIds.includes(g.id));
  const [chosen, setChosen] = useState(() => Number(localStorage.getItem('gpms-gate')) || 0);
  const gateId = mine.some((g) => g.id === chosen) ? chosen : mine.length === 1 ? mine[0].id : 0;
  const [method, setMethod] = useState<Method>('QR');
  const [camera, setCamera] = useState(false), [busy, setBusy] = useState(false), [code, setCode] = useState('');
  const [result, setResult] = useState<any>(null);
  const [incident, setIncident] = useState<string | null>(null), [summary, setSummary] = useState(false);
  const [sound, setSound] = useState(() => localStorage.getItem('gpms-sound') !== 'off');
  const input = useRef<HTMLInputElement>(null), lock = useRef(false);
  useScannerKeys(input);
  const [kiosk, toggleKiosk] = useKiosk();

  const verify = async (body: { code: string } | { passId: number; lookup: Method }) => {
    if (lock.current || !gateId) return;
    lock.current = true; setBusy(true); setCamera(false); setResult(null);
    try { const r = await api.post('/gate/verify', { gateId, ...body }); setResult({ ...r, key: Date.now() }); beep(r.ok); } catch (e) {
      // No answer from the server is never treated as permission.
      setResult({ ok: false, code: 'ERROR', message: (e as ApiError).status ? (e as Error).message : say('The server cannot be reached. Do not allow passage on this screen; follow the emergency procedure.') });
      beep(false);
    }
    lock.current = false; setBusy(false); setCode('');
  };
  // On one column the answer is below the scan field, so it is brought into view.
  const shown = useRef<HTMLSpanElement>(null);
  useEffect(() => { if (result && window.matchMedia('(max-width: 1000px)').matches) shown.current?.nextElementSibling?.scrollIntoView({ block: 'start' }); }, [result]);
  const clear = () => { setResult(null); if (!touch()) setTimeout(() => input.current?.focus()); };
  const choose = (m: Method) => { setMethod(m); setCamera(false); setResult(null); };

  return <div className="gate"><PageHead title={t('Scan and verify')}><Connection /><span className="row gate-more"><Button icon="scan" onClick={toggleKiosk}>{kiosk ? t('Leave full screen') : t('Full screen')}</Button>{settings.modules.TEMPORARY_GUARDROOM && can('pass.create.temporary_guardroom') && <LinkButton href="/passes/new?type=TEMPORARY_GUARDROOM" icon="booth">{t('Guardroom record')}</LinkButton>}<Button onClick={() => setSummary(true)}>{t('Shift summary')}</Button><Button icon="alert" onClick={() => setIncident('')}>{t('Report incident')}</Button></span></PageHead>
    <Loaded of={gates}>{!mine.length ? <Empty>{t('You are not assigned to an active gate. Ask an administrator.')}</Empty> : <div className="split">
      <div className="stack">
        <Panel><div className="body stack">
          <div className="row gate-row"><div className="grow"><Select label={t('Gate')} required empty={t('Choose your gate')} options={mine.map((g) => [g.id, local(g)])} value={gateId || ''} onChange={(e) => { setChosen(Number(e.target.value)); localStorage.setItem('gpms-gate', e.target.value); clear(); }} /></div>
            <Checkbox label={t('Play sounds')} checked={sound} onChange={(e) => { setSound(e.target.checked); localStorage.setItem('gpms-sound', e.target.checked ? 'on' : 'off'); }} /></div>
          {!!gateId && settings.manualLookup && <div className="methods"><Segments label={t('How do you want to find the pass?')} value={method} onChange={choose} options={METHODS.map(([k, l, icon]) => [k, t(l), icon])} /></div>}
          {!!gateId && method === 'QR' && <form className="row find" onSubmit={(e) => { e.preventDefault(); if (code.trim()) void verify({ code }); }}>
            <div className="grow"><Input ref={input} label={t('Scan with a handheld scanner')} placeholder={t('Ready to scan')} autoFocus={!touch()} autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} /></div>
            <Button type="submit" busy={busy}>{t('Verify')}</Button><Button icon="camera" variant={camera ? '' : 'primary'} onClick={() => { setCamera(!camera); setResult(null); }}>{camera ? t('Stop camera') : t('Use camera')}</Button>
          </form>}
          {camera && !!gateId && <Camera onCode={(c) => void verify({ code: c })} />}
          {!!gateId && method !== 'QR' && <Lookup key={method} by={method} gateId={gateId} hidden={!!result} onSearch={() => setResult(null)} onPick={(passId) => void verify({ passId, lookup: method })} />}
        </div></Panel>
        <span ref={shown} hidden />
        {busy && <Panel><Empty><span className="spin" />{' '}{t('Verifying')}</Empty></Panel>}
        {result && (result.ok ? <Movement key={result.key} r={result} onScan={(c) => void verify({ code: c })} onRescan={() => (result.method === 'QR' ? clear() : void verify({ passId: result.pass.id, lookup: result.verificationMethod }))} onClose={clear} onDone={(m) => { toast(m); clear(); }} /> : <section className="panel" role="alert">
          <div className="verdict bad"><Icon name="x" size={34} /><div>{t('Movement Not Authorized')}<small>{[result.message, result.passNo].filter(Boolean).join(' ')}</small></div></div>
          <div className="body row"><Button variant="primary" onClick={clear}>{t('Next scan')}</Button>{result.code === 'AWAITING_COMPLETION' && <LinkButton href={`/passes/${result.passId}`}>{t('Complete journey')}</LinkButton>}<Button onClick={() => setIncident(result.passNo ?? '')}>{t('Report incident')}</Button></div></section>)}
      </div>
      <RecentMovements gateId={gateId} />
    </div>}</Loaded>
    {incident !== null && <IncidentForm passNo={incident} gateId={gateId || null} onClose={() => setIncident(null)} />}
    {summary && <ShiftSummary onClose={() => setSummary(false)} />}</div>;
}

function Movement({ r, onScan, onRescan, onClose, onDone }: { r: any; onScan: (code: string) => void; onRescan: () => void; onClose: () => void; onDone: (m: string) => void }) {
  const p = r.pass, entry = r.direction === 'IN', need = r.reading, m = p.meter, now = useNow();
  const [qty, setQty] = useState<Record<number, string>>({}), [damaged, setDamaged] = useState<number[]>([]);
  const [checked, setChecked] = useState(false), [badge, setBadge] = useState(''), [badgeBack, setBadgeBack] = useState(false), [note, setNote] = useState('');
  const [reading, setReading] = useState(''), [photo, setPhoto] = useState<File | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [recorded, setRecorded] = useState<string | null>(null);
  const photoId = useRef<number | null>(null), sending = useRef(false);
  // The countdown follows the server's clock, not this device's: a wrong clock on a gate PC must not stretch the time.
  const [offset] = useState(() => new Date(r.serverTime ?? Date.now()).getTime() - Date.now());
  const left = () => Math.max(0, Math.ceil((new Date(r.expiresAt).getTime() - (Date.now() + offset)) / 1000));
  const [seconds, setSeconds] = useState(left), expired = seconds <= 0 && !recorded;
  const tick = useEffectEvent(() => setSeconds(left()));
  useEffect(() => {
    if (recorded) return;
    const timer = setInterval(tick, 500);
    return () => clearInterval(timer);
  }, [recorded]);
  const confirm = async () => {
    if (sending.current || expired) return; // one confirmation at a time; a double tap sends once
    sending.current = true; setBusy(true); setError('');
    try {
      if (photo && !photoId.current) photoId.current = (await request('POST', `/passes/${p.id}/meter-photo`, await jpeg(photo))).data.id;
      const done = await api.post('/gate/movements', { verificationId: r.verificationId, identityChecked: checked, badgeNo: badge, badgeReturned: badgeBack, note, photoId: photoId.current, ...(need && { reading: Number(reading) }),
        items: p.items.map((i: any) => ({ itemId: i.id, quantity: Number(qty[i.id] || 0), damaged: damaged.includes(i.id) })) });
      beep(true);
      // Shown only now, after the server has committed the movement.
      setRecorded(say(entry ? mark('Entry recorded for {title}.') : mark('Exit recorded for {title}.'), { title: p.title }) + (done.distance != null ? ' ' + say('{n} km travelled.', { n: done.distance }) : ''));
    } catch (e) {
      beep(false);
      const err = e as ApiError;
      if (err.code === 'VERIFICATION_EXPIRED') setSeconds(0);
      setError(err.status ? err.message : say('The server cannot be reached. The movement may not be recorded. Scan the pass again to check.'));
    }
    sending.current = false; setBusy(false);
  };
  if (recorded) return <section className="panel" role="status"><div className="verdict ok"><Icon name="check" size={34} /><div>{t('Recorded')}<small>{recorded}</small></div></div>
    <div className="body row"><Button variant="primary" big autoFocus onClick={() => onDone(recorded)}>{t('Next scan')}</Button></div></section>;
  const low = need?.reset ? need.reset.after : need?.start, end = Number(reading), known = need?.need === 'end' && reading !== '' && end >= low;
  const action = need?.need === 'start' ? t('Confirm Journey Start') : need?.need === 'end' ? t('Confirm Journey Completion') : entry ? t('Record Entry') : t('Record Exit');
  return <section className="panel"><form onSubmit={(e) => { e.preventDefault(); void confirm(); }} onKeyDown={(e) => {
    // Enter only records a movement on the button itself: a scanner ends every code with Enter.
    const el = e.target as HTMLElement;
    if (e.key !== 'Enter' || !(el instanceof HTMLInputElement)) return;
    e.preventDefault();
    const scanned = /GPMS1:[A-Za-z0-9_-]{43}/.exec(el.value);
    if (scanned) onScan(scanned[0]);
  }}>
    <div className={`verdict ${expired ? 'bad' : 'ok'}`} role="status"><Icon name={expired ? 'clock' : 'check'} size={34} /><div>{expired ? t('Verification expired') : <>{t('Movement Authorized')}: {entry ? t('Entry') : t('Exit')}</>}<small>{p.title}, {p.passNo}</small></div>
      <span className={`countdown num ${seconds <= 20 ? 'late' : ''}`} aria-live={seconds <= 20 ? 'polite' : 'off'} aria-label={t('{n} seconds left to confirm', { n: seconds })}>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span></div>
    <div className="body stack">
      {expired ? <Alert tone="warn">{t('This verification timed out and nothing was recorded. Scan the pass again.')}</Alert> : <Alert tone="info">{t('Confirmation Required')}. {t('Check the person and the items, then record the movement.')}</Alert>}
      {p.overdue && <Alert tone="warn">{t('This return is overdue. It was due {returnDueAt}.', { returnDueAt: dateTime(p.returnDueAt) })}</Alert>}
      {r.outsideHours && <Alert tone="warn">{t('This gate is outside its normal operating hours.')}</Alert>}
      <div className="row" style={{ alignItems: 'start' }}>
        {r.photo ? <figure className="id-photo"><img className="photo" src={`/api/v1/attachments/${r.photo.id}`} alt={t('Photo of {title}', { title: p.title })} /><figcaption className={`small ${r.photo.verified ? '' : 'err'}`}>{r.photo.verified ? t('Checked by HR') : t('Own photo, not checked')}</figcaption></figure>
          : p.employee && <figure className="id-photo"><span className="photo none"><Icon name="user" size={30} /></span><figcaption className="small">{t('No photo. Check the company ID.')}</figcaption></figure>}
        <div className="grow stack"><PassTypeLabel type={p.type} /><Facts items={[...passFacts(p), [t('Expected'), dateTime(p.startsAt)], [t('Return by'), dateTime(p.returnDueAt)], ...awayFacts(p, now)]} /></div></div>
      {p.linked.length > 0 && <Alert tone="warn">{t('Goods on this vehicle have their own passes. Verify each one:')} {p.linked.map((x: any) => `${x.passNo} (${typeName(x.type)}, ${t(x.status === 'ISSUED' ? mark('Approved') : x.status === 'ACTIVE' || x.status === 'COMPLETED' ? mark('Already verified') : mark('Not approved'))})`).join('; ')}</Alert>}
      {need && <fieldset className="item"><legend>{t('Meter reading')}</legend>
        <div className="odo-input"><Input label={need.need === 'start' ? t('Start Meter Reading') : t('End Meter Reading')} hint={need.need === 'end' ? t('At the start: {start} km', { start: m.start }) : t('In kilometres, as shown on the odometer')} type="number" inputMode="decimal" min={low ?? 0} step="0.1" required value={reading} onChange={(e) => setReading(e.target.value)} /></div>
        {known && <Journey start={need.start} end={end} distance={distance({ start: need.start, end, reset: need.reset })} />}
        <PhotoInput label={t('Photo of the odometer')} required={need.photoRequired} value={photo} onChange={(x) => { photoId.current = null; setPhoto(x); }} /></fieldset>}
      {p.items.length > 0 && <fieldset className="item"><legend>{r.isReturn ? t('Count what is coming back') : t('Count the items')}</legend>{p.items.map((i: any) => { const left = Math.round((i.quantity - i.returnedQty) * 1000) / 1000;
        return <div key={i.id} className="row count-row"><div className="grow wrap">{i.description}<div className="muted small">{[i.code, itemNote(p.type, i)].filter(Boolean).join(', ')}</div></div><span className="num">{r.isReturn ? t('{left} of {quantity} still out', { left, quantity: i.quantity }) : t('Approved {quantity}', { quantity: i.quantity })} {i.uom}</span>
          <div style={{ width: 110 }}><Input label={t('Counted: {description}', { description: i.description })} hideLabel type="number" min="0" max={r.isReturn ? left : undefined} step="0.001" required placeholder={t('Counted')} value={qty[i.id] ?? ''} onChange={(e) => setQty({ ...qty, [i.id]: e.target.value })} /></div>
          {r.isReturn && <Checkbox label={t('Damaged')} checked={damaged.includes(i.id)} onChange={(e) => setDamaged(e.target.checked ? [...damaged, i.id] : damaged.filter((x) => x !== i.id))} />}</div>; })}</fieldset>}
      {p.type === 'VISITOR' && entry && <Input label={t('Visitor badge number')} required={false} value={badge} onChange={(e) => setBadge(e.target.value)} />}
      {p.visitor?.badgeNo && !entry && <Checkbox label={t('Badge {badgeNo} was returned', { badgeNo: p.visitor.badgeNo })} checked={badgeBack} onChange={(e) => setBadgeBack(e.target.checked)} />}
      {r.method === 'MANUAL' && <fieldset className="item"><legend>{t('Confirm Identity')}</legend><Checkbox required label={p.type === 'VEHICLE' ? t("I checked the number plate and the driver's identity") : t("I checked this person's identity")} hint={t('Required because no QR code was scanned')} checked={checked} onChange={(e) => setChecked(e.target.checked)} /></fieldset>}
      <Input label={t('Note')} required={false} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
      <Alert>{error}</Alert>
      <div className="row decide-gate">{expired ? <Button variant="primary" big icon="scan" onClick={onRescan}>{t('Scan again')}</Button> : <Button type="submit" variant="primary" big icon={entry ? 'check' : 'out'} busy={busy}>{action}</Button>}<Button big onClick={onClose}>{t('Do not record')}</Button></div>
    </div></form></section>;
}

/** The approval, shown apart from whether the person may pass now. */
const approval = (p: any): [string, Tone] => p.notificationOnly ? [mark('Notification Only'), 'info'] : p.status.startsWith('PENDING') ? [mark('Pending Approval'), 'warn']
  : ({ REJECTED: [mark('Rejected'), 'bad'], EXPIRED: [mark('Expired'), 'bad'], REVOKED: [mark('Revoked'), 'bad'], CANCELLED: [mark('Cancelled'), 'bad'], COMPLETED: [mark('Already Completed'), ''] } as Record<string, [string, Tone]>)[p.status] ?? [mark('Approved'), 'ok'];
function Lookup({ by, gateId, hidden, onPick, onSearch }: { by: Method; gateId: number; hidden: boolean; onPick: (id: number) => void; onSearch: () => void }) {
  const [q, setQ] = useState(''), [find, setFind] = useState('');
  const r = useData<any[]>(find ? `/gate/lookup?by=${by}&gateId=${gateId}&q=${encodeURIComponent(find)}` : null), searching = !!find && r.loading;
  return <><form className="row find" onSubmit={(e) => { e.preventDefault(); onSearch(); setFind(q.trim()); r.reload(); }}>
    <div className="grow"><Input label={t(METHODS.find(([k]) => k === by)![1])} required autoFocus autoComplete="off" maxLength={60} value={q} onChange={(e) => setQ(e.target.value)} /></div><Button type="submit" variant="primary" icon="search" busy={searching}>{t('Find pass')}</Button></form>
    {r.error && <Alert>{r.error.message}</Alert>}
    {!hidden && r.data && find && !searching && !r.error && (r.data.length ? <div aria-live="polite" className="stack">{r.data.length > 1 && <Alert tone="info">{t('Multiple Matching Passes')}. {t('Choose the right one.')}</Alert>}
      <ul className="found">{r.data.map((p) => { const [label, tone] = approval(p); return <li key={p.id} className={p.allowed ? 'ok' : ''}><div className="grow"><div className="row"><strong>{p.title}</strong><Badge tone={tone}>{t(label)}</Badge></div>
        <div className="small">{p.passNo}, {typeName(p.type)}</div><div className="muted small">{[p.employeeNo, p.vehicleNo, p.departmentName, p.gateName ?? t('Any active gate'), t('{validFrom} to {validUntil}', { validFrom: dateTime(p.validFrom ?? p.startsAt), validUntil: dateTime(p.validUntil ?? p.returnDueAt) })].filter(Boolean).join(', ')}</div>
        <div className={`eligible ${p.allowed ? 'ok' : 'bad'}`}><Icon name={p.allowed ? 'check' : 'x'} size={16} /><span>{p.allowed ? <>{t('Movement Authorized')}: {p.direction === 'IN' ? t('Entry') : t('Exit')}</> : <>{t('Movement Not Authorized')}. {p.message}</>}</span></div></div>
        {p.allowed ? <Button variant="primary" onClick={() => onPick(p.id)}>{t('Verify')}</Button> : (p.code === 'AWAITING_COMPLETION' || p.notificationOnly) && <LinkButton href={`/passes/${p.id}`}>{t('Open')}</LinkButton>}</li>; })}</ul></div> : <Alert tone="warn">{t('No Matching Gate Pass')}</Alert>)}</>;
}

function RecentMovements({ gateId }: { gateId: number }) {
  const m = useData(`/gate/monitor${gateId ? `?gateId=${gateId}` : ''}`, ['movements', 'passes']);
  return <Panel title={t('Recent movements')} action={<Link href="/monitor">{t('Live monitor')}</Link>}><Loaded of={m}>{m.data && <>
    <div className="stats flat"><div><b>{m.data.today.entries}</b><span>{t('Entries today')}</span></div><div><b>{m.data.today.exits}</b><span>{t('Exits today')}</span></div></div>
    {m.data.recent.length ? <ul className="list">{m.data.recent.slice(0, 12).map((x: any) => <li key={x.id}><span className="muted num">{timeOnly(x.occurredAt)}</span><div className="grow">{x.title}<div className="muted small">{x.passNo}</div></div><Direction d={x.direction} /></li>)}</ul> : <Empty>{t('No movements yet.')}</Empty>}</>}</Loaded></Panel>;
}

function ShiftSummary({ onClose }: { onClose: () => void }) {
  const [hours, setHours] = useState('8');
  const s = useData(`/gate/shift-summary?hours=${hours}`);
  return <Modal title={t('Shift summary')} onClose={onClose}><div className="stack"><Select label={t('Period')} options={[['4', t('Last 4 hours')], ['8', t('Last 8 hours')], ['12', t('Last 12 hours')]]} value={hours} onChange={(e) => setHours(e.target.value)} />
    <Loaded of={s}>{s.data && <><Table caption={t('Movements')} empty={t('No movements recorded.')} rows={s.data.movements as any[]} columns={[{ label: t('Gate'), render: (r) => r.gateName }, { label: t('Type'), render: (r) => typeName(r.type) }, { label: t('Entries'), right: true, render: (r) => r.entries }, { label: t('Exits'), right: true, render: (r) => r.exits }]} />
      <Facts items={[[t('Refused scans'), s.data.refusals.map((r: any) => `${words(r.code)}: ${r.n}`).join(', ') || t('None')], [t('Incidents reported'), s.data.incidents]]} /></>}</Loaded><div className="actions"><Button onClick={() => window.print()}>{t('Print')}</Button></div></div></Modal>;
}

/** Everything that is on its way, at all gates the officer watches. Counts and the list come from the server, so nothing is missed past one page. */
export function Monitor() {
  const { can, user } = useSession(), now = useNow();
  const gates = useData<any[]>('/gates'), departments = useData<any[]>(can('gate.monitor', 'pass.view.all') ? '/departments' : null);
  const [gate, setGate] = useState(''), [department, setDepartment] = useState(''), [type, setType] = useState<PassType | ''>(''), [owner, setOwner] = useState(''), [way, setWay] = useState(''), [tab, setTab] = useState<'active' | 'recent'>('active'), [late, setLate] = useState(false);
  const [q, setQ] = useState(''), [find, setFind] = useState(''), [page, setPage] = useState(1);
  useEffect(() => { const timer = setTimeout(() => { setFind(q.trim()); setPage(1); }, 300); return () => clearTimeout(timer); }, [q]);
  const query = new URLSearchParams(Object.entries({ gateId: gate, departmentId: department, type, ownership: owner, side: tab === 'active' ? way : '', overdue: late ? '1' : '', q: find, page: String(page), pageSize: '50' }).filter(([, v]) => v));
  const m = useData(`/gate/monitor?${query}`, ['movements', 'passes']), today = m.data?.today, counts = m.data?.counts;
  const open = can('pass.view.all', 'gate.record');
  const pick = (next: () => void) => { next(); setPage(1); setTab('active'); };
  const tile = (value: number, label: string, choose?: PassType, ownership = '', warn = false) => choose ? <button type="button" className={warn && value ? 'late' : ''} aria-pressed={type === choose && owner === ownership} onClick={() => pick(() => { const on = type === choose && owner === ownership; setType(on ? '' : choose); setOwner(on ? '' : ownership); setLate(false); })}><b className="num">{value}</b><span>{label}</span></button> : <div className={warn && value ? 'late' : ''}><b className="num">{value}</b><span>{label}</span></div>;
  const pass: Column<any> = { label: t('Pass'), render: (r) => <div className="stack" style={{ gap: 3 }}>{open ? <Link className="no num" href={`/passes/${r.passId ?? r.id}`}>{r.passNo}</Link> : r.passNo}<PassTypeLabel type={r.type} /></div> };
  return <><PageHead title={t('Live monitor')} />
    <Loaded of={m}>{m.data && <div className="stack">
      <div className="stats dozen">{tile(m.data.approved, t('Approved passes'))}{tile(counts.employeesOutside, t('Employees outside'), 'EMPLOYEE')}{tile(counts.visitorsInside, t('Visitors inside'), 'VISITOR')}{tile(counts.companyVehiclesOut, t('Company vehicles outside'), 'VEHICLE', 'COMPANY_VEHICLE')}{tile(counts.hiredVehiclesOut, t('Hired vehicles on a journey'), 'VEHICLE', 'HIRED_VEHICLE')}
        {tile(counts.returnableOpen, t('Returnable passes open'), 'RETURNABLE')}<button type="button" className={counts.overdue ? 'late' : ''} aria-pressed={late} onClick={() => pick(() => { setLate(!late); setType(''); setOwner(''); })}><b className="num">{counts.overdue}</b><span>{t('Overdue')}</span></button>
        {tile(today.entries, t('Entries today'))}{tile(today.exits, t('Exits today'))}{tile(today.scrap, t('Scrap collections today'))}{tile(today.shipments, t('Shipments today'))}{tile(today.guardroom, t('Guardroom records today'))}</div>
      <Panel><Tabs label={t('Live monitor')} value={tab} onChange={setTab} items={[['active', t('In progress')], ['recent', t('Recent movements')]]} />
        <div className="filters"><Select label={t('Gate')} empty={t('All my gates')} options={(gates.data ?? []).filter((g) => can('gate.monitor') || user.gateIds.includes(g.id)).map((g) => [g.id, local(g)])} value={gate} onChange={(e) => pick(() => setGate(e.target.value))} />
          {departments.data && <Select label={t('Department')} empty={t('All departments')} options={departments.data.map((d) => [d.id, local(d)])} value={department} onChange={(e) => pick(() => setDepartment(e.target.value))} />}
          <Select label={t('Type')} empty={t('All types')} options={PASS_TYPES.map((k) => [k, typeName(k)])} value={type} onChange={(e) => { setType(e.target.value as PassType); setOwner(''); setPage(1); }} />
          <Select label={t('Direction')} empty={t('All')} options={tab === 'recent' ? [['IN', t('Entry')], ['OUT', t('Exit')]] : [['OUT', t('Outside')], ['IN', t('Inside')]]} value={way} onChange={(e) => { setWay(e.target.value); setPage(1); }} />
          {tab === 'active' && <Input label={t('Search')} icon="search" placeholder={t('Name, pass, employee or vehicle number')} maxLength={60} value={q} onChange={(e) => setQ(e.target.value)} />}
          {tab === 'active' && <Checkbox label={t('Only overdue')} checked={late} onChange={(e) => { setLate(e.target.checked); setPage(1); }} />}</div>
        {tab === 'recent' ? <Table caption={t('Recent movements')} rows={(m.data.recent as any[]).filter((r) => (!type || r.type === type) && (!way || r.direction === way))} columns={[{ label: t('Time'), render: (r) => dateTime(r.occurredAt) }, { label: t('Movement'), render: (r) => <Direction d={r.direction} /> }, { label: t('For'), render: (r) => r.title }, pass, { label: t('Gate'), render: (r) => r.gateName }, { label: t('Officer'), render: (r) => r.officerName }]} />
          : <><Table caption={t('In progress')} busy={m.loading} empty={t('None right now.')} rows={m.data.active} columns={[{ label: t('For'), render: (r) => <div>{r.title}<div className="muted small">{[r.employeeNo, r.company, r.ownership && words(r.ownership), r.badgeNo && t('Badge {badgeNo}', { badgeNo: r.badgeNo })].filter(Boolean).join(', ')}</div></div> }, pass, { label: t('Department'), render: (r) => r.departmentName }, { label: t('Since'), render: (r) => <div>{dateTime(r.since)}, {r.gateName}<div className="small num"><strong>{span(Math.max(0, Math.floor((now - Date.parse(r.since)) / 60_000)))}</strong> {r.firstDirection === 'IN' ? t('Inside') : t('Outside')}</div></div> },
            { label: t('Due'), render: (r) => <div className="row">{dateTime(r.returnDueAt)}{r.overdue && <Badge tone="bad">{t('Overdue')}</Badge>}{r.awaitsCompletion && <Badge tone="warn">{t('Journey not completed')}</Badge>}</div> }]} />
            <Pager meta={m.data.meta} onPage={setPage} /></>}
      </Panel></div>}</Loaded></>;
}
