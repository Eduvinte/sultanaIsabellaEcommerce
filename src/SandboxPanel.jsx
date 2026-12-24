import { sandboxReference } from '../shared/brand.js';
import { cartKey, sandboxKey } from './storage.js';
import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, ChevronRight, CircleAlert, RefreshCw, Search, ShoppingBag } from 'lucide-react';
import { money } from '../shared/catalog.js';
import { lineRefund, openReturn, refundable, returns, shipments, states, stockLabels } from '../shared/sandbox.js';
import { api, Dialog, ErrorText, Field } from './ui.jsx';
import { DeliverySummary, DispatchEditor } from './Delivery.jsx';
import './sandbox.css';

const pesos = n => money(n, 'CLP');
const date = new Intl.DateTimeFormat('es-CL', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Santiago' });
const when = iso => date.format(new Date(iso));
const endpoint = '/admin/sumup/checkouts';
const labels = { ...states, ...returns };
const alertStates = ['DISPUTED','REVIEW','FAILED','ERROR','UNKNOWN'];
const stockItems = order => order.lines.map(l => l.quantity + ' × ' + l.name).join(', ');
const canReceive = row => ['SENT','DELIVERED'].includes(row.shipping);
const withinLimits = (row, amount) => row.maxRefund > 0 && amount >= row.minRefund && amount <= row.maxRefund;

function RefundLimit({ row, amount }) {
  return <p role="status">El reembolso de {pesos(amount)} sigue pendiente. {row.maxRefund > 0 && row.minRefund === row.maxRefund
    ? 'SumUp solo admite ' + pesos(row.maxRefund) + ' para esta transacción.'
    : 'SumUp no admite este importe por ahora.'} Pulsa «Verificar» para consultar los límites. No se enviará automáticamente.</p>;
}

function Status({ value }) {
  const tone = ['PAID','CONFIRMED','APPROVED'].includes(value) ? 'green' :
    [...alertStates,'DENIED'].includes(value) ? 'red' : ['PENDING','CHECK','REQUESTED','RECEIVED','REFUND_PENDING'].includes(value) ? 'amber' : '';
  return <span className={'badge ' + tone}><i aria-hidden="true" />{labels[value]}</span>;
}

function ActivityLog({ reference, pick, version }) {
  const [events, setEvents] = useState([]);
  const [error, setError] = useState('');
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('');
  const url = '/admin/sumup/activity?reference=' + (reference || '');
  async function load(before, signal) {
    setLoading(true);
    setError('');
    try {
      const list = await api(url + (before ? '&before=' + before : ''));
      if (signal?.aborted) return;
      setMore(list.length === 80);
      setEvents(prev => before ? [...prev, ...list] : list);
    } catch (e) {
      if (!signal?.aborted) setError(e.message);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    load(null, controller.signal);
    return () => controller.abort();
  }, [url, version]);
  const visible = events.filter(e => filter === 'Correo' ? e.mail : !filter || e.kind === filter);
  return <div className="su-history">
    {!reference && <div className="su-toolbar">
      <select aria-label="Tipo de evento" value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="">Todos los eventos</option>
        {['Webhook','Error','Pago','Intento','Verificación','Inventario','Envío','Devolución','Reintento','Conciliación','Pedido','Correo']
          .map(k => <option key={k}>{k}</option>)}
      </select>
      <button className="button secondary compact" disabled={loading} onClick={() => load()}><RefreshCw size={15}/> Actualizar</button>
    </div>}
    <ErrorText>{error}</ErrorText>
    {visible.map(e => <article className="su-event" key={e.id}>
      <div><b className={e.kind === 'Error' ? 'error-text' : ''}>{e.kind}</b> · {when(e.created)}
        {pick && <button className="text-link" onClick={() => pick(e.reference)}>{e.reference}</button>}</div>
      <p>{e.message}</p><small>{e.actor}</small>
      {e.mail && <details><summary>Vista previa del correo · Sin enviar</summary><p>{e.mail}</p></details>}
    </article>)}
    {!visible.length && !loading && <p className="table-empty">No hay movimientos en esta selección.</p>}
    {loading && <p role="status">Consultando movimientos…</p>}
    {more && <button className="text-link" disabled={loading} onClick={() => load(events.at(-1).id)}>Cargar anteriores</button>}
  </div>;
}

function ReturnForm({ row, act, close }) {
  const [type, setType] = useState(canReceive(row) && row.lines.length === 1 && row.delivery?.fee && !row.refunded
    ? String(row.lines[0].id) : 'full');
  const [units, setUnits] = useState(1);
  const [custom, setCustom] = useState('');
  const line = row.lines.find(l => String(l.id) === type);
  const previous = row.returns.filter(r => r.product === line?.id && (r.status === 'CONFIRMED' || r.restock))
    .reduce((n, r) => n + r.quantity, 0);
  const amount = line ? lineRefund(row, line.id, previous, units) :
    type === 'full' ? row.total - row.refunded : Number(custom) * 100;
  const physical = line && canReceive(row);
  const eligible = Number.isSafeInteger(amount) && amount > 0 && amount <= row.total - row.refunded &&
    (physical || withinLimits(row, amount)) && (!line || (Number.isInteger(units) && units > 0 && units <= line.quantity - previous));
  async function submit(e) {
    e.preventDefault();
    const reason = new FormData(e.currentTarget).get('reason');
    if (eligible && await act('request', {
      reason, amount, id: crypto.randomUUID(), product: line?.id, quantity: line ? units : undefined
    })) close();
  }
  return <form className="su-stack" onSubmit={submit}>
    <Field label="Tipo de reembolso"><select value={type} onChange={e => { setType(e.target.value); setUnits(1); }}>
      <option value="full">{row.delivery?.fee && !row.refunded ? 'Saldo completo con despacho' : 'Saldo completo'}</option>
      {row.minRefund !== row.maxRefund && <option value="amount">Monto específico</option>}
      {row.lines.filter(l => l.id).map(l => <option key={l.id} value={l.id}>Por pieza · {l.name}</option>)}
    </select></Field>
    {type === 'amount' && <Field label="Monto en pesos chilenos">
      <input type="number" min={row.minRefund / 100} max={row.maxRefund / 100} value={custom}
        required onChange={e => setCustom(e.target.value)} /></Field>}
    {line && <Field label="Unidades a devolver"><input type="number" min="1" max={line.quantity - previous}
      required value={units} onChange={e => setUnits(Number(e.target.value))} /></Field>}
    <p>{line ? 'El valor incluye el descuento proporcional y excluye el despacho. Si la pieza ya salió, confirma su recepción antes de reembolsar.'
      : 'Reembolso de dinero. Si necesitas registrar la recepción física, selecciona la opción por pieza.'}</p>
    <Field label="Motivo de la devolución"><textarea name="reason" rows="2" maxLength={300} required /></Field>
    <b>Importe solicitado · {pesos(amount)}</b>
    {eligible && physical && !withinLimits(row, amount) && <p role="status">Puedes recibir y reponer la pieza. SumUp aún no admite este importe y el reembolso quedará pendiente.</p>}
    {!eligible && <ErrorText>Revisa las unidades y los límites de la transacción.</ErrorText>}
    <div className="su-actions">
      <button type="submit" className="button compact" disabled={!eligible}>Registrar solicitud</button>
      <button type="button" className="text-link" onClick={close}>Volver</button>
    </div>
  </form>;
}

function ReturnActions({ item, act, row }) {
  const [step, setStep] = useState('');
  const [restock, setRestock] = useState(false);
  const { id, status } = item;
  const piece = row.lines.find(l => l.id === item.product);
  const ready = status === 'RECEIVED' || (status === 'APPROVED' && !item.physical);
  const allowed = ready && refundable(row.state) && withinLimits(row, item.amount) && row.refunded === item.baseline;
  const send = async (action, extra) => {
    if (await act(action, { id, ...extra })) setStep('');
  };
  return <div className="su-return">
    <div className="su-pair"><strong>{pesos(item.amount)}</strong><Status value={status} /></div>
    {piece && <b>{item.quantity} × {piece.name}</b>}
    <p>{item.reason}</p>
    <small>{when(item.created)} · {item.actor}</small>
    {item.restock === 1 && <p>Reposición registrada en Sandbox.</p>}
    {ready && !allowed && <RefundLimit row={row} amount={item.amount} />}
    {item.decision && <p>Motivo del rechazo · {item.decision}</p>}
    {['SENDING','CHECK'].includes(status) && <p>Solicitado a SumUp. Usa Verificar para actualizar sin volver a enviarlo.</p>}
    {step === 'deny' ? <form className="su-stack" onSubmit={e => {
      e.preventDefault();
      send('deny', { note: new FormData(e.currentTarget).get('note') });
    }}>
      <Field label="Motivo del rechazo"><input name="note" required maxLength={300} /></Field>
      <div className="su-actions"><button className="button compact">Confirmar rechazo</button>
        <button type="button" className="text-link" onClick={() => setStep('')}>Volver</button></div>
    </form> : step === 'refund' && allowed ? <>
      <p>Se solicitará a SumUp Sandbox devolver {pesos(item.amount)} en la transacción {row.transactionCode}.</p>
      <div className="su-actions">
        <button className="button compact" onClick={() => send('refund')}>Confirmar reembolso de prueba</button>
        <button className="text-link" onClick={() => setStep('')}>Volver</button>
      </div>
    </> : <div className="su-actions">
      {status === 'REQUESTED' && <button className="button compact" onClick={() => send('approve')}>Aprobar solicitud</button>}
      {status === 'APPROVED' && item.physical === 1 && <>
        <label className="checkbox"><input type="checkbox" checked={restock} onChange={e => setRestock(e.target.checked)}/>
          Reponer en inventario de prueba</label>
        <button className="button compact" onClick={() => send('receive', { restock })}>Confirmar recepción</button>
      </>}
      {allowed &&
        <button className="button compact" onClick={() => setStep('refund')}>Reembolsar {pesos(item.amount)}</button>}
      {['REQUESTED','APPROVED'].includes(status) &&
        <button className="text-link" onClick={() => setStep('deny')}>Denegar</button>}
    </div>}
  </div>;
}

function OrderDetails({ row, close, busy, act, error, message, stock, products }) {
  const [form, setForm] = useState(false);
  const [cancel, setCancel] = useState(false);
  const [editing, setEditing] = useState(false);
  const pickup = row.delivery?.method === 'pickup';
  const next = { WAITING: 'PREPARING', PREPARING: pickup ? 'READY' : 'SENT', READY: 'DELIVERED', SENT: 'DELIVERED' }[row.shipping];
  const shipLabel = { PREPARING: 'Preparar pedido', READY: 'Listo para retiro', SENT: 'Marcar como enviado', DELIVERED: 'Confirmar entrega' };
  const clear = refundable(row.state) && !row.returns.some(openReturn);
  const canPay = ['PENDING','FAILED','EXPIRED','CANCELLED','ERROR'].includes(row.state);
  const restored = row.returns.reduce((n, r) => n + (r.restock ? r.quantity : 0), 0);
  const stockTitle = restored && row.inventory === 'SOLD'
    ? (restored === row.lines.reduce((n, l) => n + l.quantity, 0) ? 'Inventario repuesto' : 'Reposición parcial')
    : stockLabels[row.inventory];
  return <Dialog title="Detalle de prueba" onClose={close}>
    <fieldset disabled={busy} className="su-stack su-detail">
      <div className="su-pair"><strong>{row.reference}</strong><Status value={row.state}/></div>
      <p>{when(row.created)} · {row.transactionCode || 'Sin transacción confirmada'}</p>
      {row.parent && <small>Reintento de {row.parent}</small>}
      {row.lines.map(l => <div className="su-pair" key={l.id}>
        <div><b>{l.quantity} × {l.name}</b>
          {!!l.id && <small>Disponibles en Sandbox · {Math.max(0, (products.find(p => p.id === l.id)?.stock || 0) - (stock[l.id] || 0))}</small>}</div>
        <span>{pesos(l.price * l.quantity)}</span></div>)}
      {row.code && <div className="su-pair">Cupón {row.code}<span>−{pesos(row.discount)}</span></div>}
      <DeliverySummary row={row}/>
      <div className="su-pair"><strong>Total</strong><strong>{pesos(row.total)}</strong></div>
      {row.refunded > 0 && <div className="su-pair"><b>Reembolsado</b><b>{pesos(row.refunded)}</b></div>}
      <p>{row.verifiedAt ? 'Verificado el ' + when(row.verifiedAt) : 'Sin verificar'}
        {row.notifiedAt && ' · Aviso recibido el ' + when(row.notifiedAt)}</p>
      {row.deadline && row.state === 'PENDING' && <p>Vence el {when(row.deadline)}.</p>}
      {row.state === 'FAILED' && <p>SumUp rechazó el último intento. Puedes volver a abrir el pago o cancelar la solicitud.</p>}
      {row.state === 'EXPIRED' && <p>El enlace venció. Al reintentar se verificará el precio y el stock de prueba.</p>}
      {row.state === 'UNKNOWN' && <p>Se perdió la respuesta de creación. Verifica esta referencia antes de volver a comprar.</p>}
      <div className="su-actions">
        {!['EXPIRED','CANCELLED','ERROR'].includes(row.state) &&
          <button className="button secondary compact" onClick={() => act('refresh')}><RefreshCw size={14}/> Verificar</button>}
        {canPay && <button className="button compact" onClick={() => act('retry', { token: crypto.randomUUID() })}>
          {row.state === 'PENDING' ? 'Continuar pago' : 'Reintentar pago'}</button>}
        {['PENDING','FAILED'].includes(row.state) && <button className="text-link" onClick={() => setCancel(!cancel)}>Cancelar solicitud</button>}
      </div>
      {cancel && canPay && <button className="button secondary" onClick={() => act('cancel')}>Confirmar cancelación en SumUp Sandbox</button>}
      {row.state === 'DISPUTED' && <p>Contracargo informado por SumUp. El despacho y los reembolsos están bloqueados mientras se revisa.</p>}
      <section className="su-stack">
        <h3>Entrega e inventario</h3>
        <p>{row.inventory === 'NONE' ? 'Prueba técnica sin envío.' : shipments[row.shipping] + ' · ' + stockTitle + ' en Sandbox'}</p>
        {!row.dispatch && row.tracking && <small>Seguimiento · {row.tracking}</small>}
        {!pickup && ['SENT','DELIVERED'].includes(row.shipping) && <>
          <button className="text-link" onClick={() => setEditing(!editing)}>{editing ? 'Volver' : 'Editar despacho'}</button>
          {editing && <DispatchEditor row={row} label="Guardar despacho" save={async info => {
            if (await act('dispatch', info)) setEditing(false);
          }} />}
        </>}
        {clear && next && !editing && !['CONFLICT','NONE'].includes(row.inventory) && (next === 'SENT' ?
          <DispatchEditor row={row} label={shipLabel[next]} save={info => act('ship', { status: next, ...info })} /> :
          <div><button className="button compact secondary" onClick={() => act('ship', { status: next })}>{shipLabel[next]}</button></div>)}
      </section>
      <section className="su-stack">
        <h3>Devoluciones</h3>
        {clear && (row.maxRefund ? <p>{row.minRefund === row.maxRefund ?
          'SumUp admite solo ' + pesos(row.maxRefund) + ' para esta transacción.' :
          'SumUp admite desde ' + pesos(row.minRefund) + ' hasta ' + pesos(row.maxRefund) + '.'}</p>
          : <p>{row.verifiedAt && row.transactionCode && row.minRefund ?
            'SumUp no habilitó un monto reembolsable para esta operación.' :
            'Verifica el pago para consultar la disponibilidad de reembolsos en SumUp.'}</p>)}
        {clear && (row.maxRefund > 0 || (canReceive(row) && row.transactionCode)) && (form ? <ReturnForm row={row} act={act} close={() => setForm(false)} /> :
          <div><button className="button compact secondary" onClick={() => setForm(true)}>Solicitar devolución</button></div>)}
        {!row.returns.length && !clear && <p>Sin solicitudes registradas.</p>}
        {row.returns.map(item => <ReturnActions key={item.id} item={item} row={row} act={act} />)}
      </section>
      <details className="su-audit"><summary>Historial y correos de prueba</summary>
        <ActivityLog reference={row.reference} version={row} />
      </details>
    </fieldset>
    <div className="su-feedback" role="status">
      <ErrorText>{error || row.lastError}</ErrorText>
      {busy ? 'Consultando…' : message}
    </div>
  </Dialog>;
}

function completeCart(row) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(sandboxKey));
    if (saved?.reference !== row.reference || !refundable(row.state)) return;
    if (JSON.stringify(saved.cart) === localStorage.getItem(cartKey)) localStorage.removeItem(cartKey);
    sessionStorage.removeItem(sandboxKey);
  } catch {}
}

export default function SandboxPanel({ data, section, reload, notify }) {
  const [selected, setSelected] = useState('');
  const [decline, setDecline] = useState(false);
  const [filter, setFilter] = useState('');
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const submitted = useRef(false);
  const rows = data.sandboxOrders;
  const detail = rows.find(r => r.reference === selected);
  const monitoring = section === 'monitoreo';
  const refunds = section === 'devoluciones';
  const issues = rows.filter(r => r.lastError || alertStates.includes(r.state) || r.returns.some(x => x.status === 'CHECK'));
  function pick(ref) {
    setSelected(ref);
    setError('');
    setMessage('');
  }
  async function act(action, params = {}, ref = selected) {
    if (submitted.current) return;
    submitted.current = true;
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const path = action === 'decline' ? endpoint : endpoint + '/' + ref + (action === 'refresh' ? '/refresh' : '/actions');
      const body = action === 'decline' ? { testDecline: true, expectedTotal: 1100, token: crypto.randomUUID() } : { action, ...params };
      const result = await api(path, { method: 'POST', body });
      if (['retry','decline'].includes(action) && result.checkoutUrl) {
        try {
          const prior = JSON.parse(sessionStorage.getItem(sandboxKey));
          if (prior?.reference === ref) sessionStorage.setItem(sandboxKey, JSON.stringify({ ...prior, reference: result.reference }));
        } catch {}
        window.location.assign(result.checkoutUrl);
        return;
      }
      completeCart(result);
      const feedback = action === 'refresh' ? 'SumUp · ' + states[result.state] : 'Cambios registrados en Sandbox.';
      setMessage(feedback);
      if (!ref) notify(feedback);
      await reload();
      return result;
    } catch (e) {
      setError(e.message);
      await reload();
    } finally {
      submitted.current = false;
      setBusy(false);
    }
  }
  useEffect(() => {
    const ref = new URLSearchParams(location.search).get('sumup');
    if (sandboxReference.test(ref) && !submitted.current) {
      history.replaceState(null, '', '/admin?seccion=pedidos');
      pick(ref);
      act('refresh', {}, ref);
    }
  }, []);
  const list = rows.filter(row => {
    const status = row.returns[0]?.status;
    if (refunds && !status && !refundable(row.state) && !row.refunded) return false;
    if (filter && (refunds ? status : row.state) !== filter) return false;
    return [row.reference, row.transactionCode, stockItems(row), row.code].join(' ').toLowerCase().includes(query.trim().toLowerCase());
  });
  return <section className="table-panel sandbox-panel" aria-label="SumUp Sandbox">
    <header>
      <div><h2>SumUp Sandbox</h2><p>Solo pruebas · Sin cobros reales ni cambios en el inventario de la tienda.</p></div>
      <div className="su-actions">
        {section === 'pagos' && <button className="button compact secondary" disabled={busy} onClick={() => { setError(''); setDecline(true); }}>Probar rechazo</button>}
        {!monitoring && <a href="/" className="button compact">Probar compra <ShoppingBag size={15} /></a>}
      </div>
    </header>
    {decline && <Dialog title="Simular pago rechazado" onClose={() => { if (!busy) setDecline(false); }}>
      <div className="su-stack">
        <p>Se abrirá una prueba de $11 CLP sin reserva de inventario. El importe por sí solo no garantiza el rechazo.</p>
        <p>Comprueba que SumUp muestre «Modo de prueba» y utiliza la <a className="text-link" href="https://developer.sumup.com/online-payments/testing/" target="_blank" rel="noreferrer">tarjeta ficticia de fallo de autenticación</a>.</p>
        <div className="su-return"><strong>Visa · 4012 0010 3746 1114</strong>
          <span>Prueba Celisa · 12/30 · CVV 123</span>
        </div>
        <p>Después vuelve a Pagos y abre el detalle para verificar o reintentar.</p>
        <ErrorText>{error}</ErrorText>
        <button className="button" disabled={busy} onClick={() => act('decline')}>{busy ? 'Abriendo…' : 'Abrir SumUp Sandbox'}</button>
      </div>
    </Dialog>}
    {!detail && !decline && <ErrorText>{error}</ErrorText>}
    {monitoring ? <>
      {issues.length > 0 && <div className="su-issues">
        <strong><CircleAlert size={16}/> Requieren revisión</strong>
        {issues.map(row => <button className="text-link" key={row.reference} onClick={() => pick(row.reference)}>
          {row.reference} · {row.lastError || states[row.state]} <ChevronRight size={14}/></button>)}
      </div>}
      <ActivityLog pick={pick} version={data} />
    </> : <>
      <div className="su-toolbar">
        <label className="table-search"><Search size={17} /><input type="search" aria-label="Buscar prueba" placeholder="Buscar por referencia, producto o transacción" value={query} onChange={e => setQuery(e.target.value)} /></label>
        <select aria-label="Filtrar estado" value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="">Todos los estados</option>
          {Object.entries(refunds ? returns : states).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <button className="icon-button" aria-label="Actualizar lista" onClick={reload}><RefreshCw size={17}/></button>
      </div>
      {refunds && <p className="su-help">Abre un pago para solicitar una devolución o revisar el monto que permite SumUp.</p>}
      <div className="su-list">
        {list.map(row => {
          const item = row.returns[0];
          return <button className="su-row" key={row.reference} onClick={() => pick(row.reference)}>
            <span><strong>{stockItems(row)}</strong><small>{row.reference}</small><small>{when(row.created)}</small></span>
            <span><strong>{pesos(row.total)}</strong><small>{row.refunded ? 'Devuelto ' + pesos(row.refunded) : row.code}</small></span>
            <span><Status value={refunds && item ? item.status : row.state}/><small>{row.transactionCode || 'Sin confirmar'}</small></span>
            <span>{section === 'orders' ? shipments[row.shipping] : refunds ? (item ? pesos(item.amount) : 'Ver opciones') :
              row.lastError ? 'Por revisar' : row.notifiedAt ? 'Aviso verificado' : row.verifiedAt ? 'API verificada' : 'Sin verificar'}
              <small>{row.lastError ? 'Ver incidencia' : row.parent ? 'Reintento' : 'Ver detalle'} <ArrowRight size={13}/></small></span>
          </button>;
        })}
        {!list.length && <p className="table-empty">No hay pruebas en esta selección.</p>}
      </div>
    </>}
    {detail && <OrderDetails row={detail} close={() => { if (!busy) pick(''); }} busy={busy} act={act} error={error}
      message={message} stock={data.sandboxStock} products={data.products} />}
  </section>;
}
