import React, { useState } from 'react';
import { MapPin, Truck } from 'lucide-react';
import { communes, regions } from '../shared/chile.js';
import { deliveryEstimate, deliveryModes } from '../shared/shipping.js';
import { money } from '../shared/catalog.js';
import { Field } from './ui.jsx';
import './delivery.css';

export const pesos = cents => money(cents, 'CLP');
export const regionCodes = ['15','01','02','03','04','05','13','06','07','16','08','09','14','10','11','12'];
const areas = regionCodes.map(id => [id, Object.entries(communes)
  .filter(([key]) => key.startsWith(id)).sort((a,b) => a[1].localeCompare(b[1], 'es'))]);
const places = Object.fromEntries(areas);

export function Destination({ value, change }) {
  return <div className="delivery-pair">
    <Field label="Región"><select required value={value.region}
      onChange={e => change({ region: e.target.value, commune: '' })}>
      <option value="">Elige región</option>
      {regionCodes.map(id => <option key={id} value={id}>{regions[id]}</option>)}
    </select></Field>
    <Field label="Comuna"><select required value={value.commune} disabled={!value.region}
      onChange={e => change({ commune: e.target.value })}>
      <option value="">Elige comuna</option>
      {places[value.region]?.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select></Field>
  </div>;
}

export function DeliveryChoice({ config, value, setValue, rate, goods, contact = false, sandbox = false }) {
  const change = patch => setValue(current => ({ ...current, ...patch }));
  const pickup = value.method === 'pickup';
  const remaining = (config.freeFrom || 0) * 100 - goods;
  return <div className="delivery-choice">
    <h3><Truck size={19} /> Entrega desde Colina</h3>
    <Field label="Forma de entrega">
      <select value={value.method} onChange={e => change({ method: e.target.value })}>
        <option value="home">{deliveryModes.home}</option>
        {config.pickup && <option value="pickup">{deliveryModes.pickup} · Gratis</option>}
        {config.collect && <option value="collect">{deliveryModes.collect}</option>}
      </select>
    </Field>
    {!pickup && <Destination value={value} change={change} />}
    {rate && <p><strong>{pickup ? 'Retiro' : 'Entrega'} en {deliveryEstimate(value.method, value.commune)}</strong> desde la confirmación del pago. Plazo estimado.</p>}
    {pickup && <p>Coordinaremos el lugar y la hora del retiro contigo.</p>}
    {!pickup && value.commune && !rate && <p role="alert" className="error-text">Sin despacho a esta comuna. Elige otro destino.</p>}
    {rate?.method === 'collect' && <p>Pagas el envío directamente al transportista al recibir. El valor se confirma al despachar.</p>}
    {rate?.method === 'home' && remaining > 0 && rate.fee > 0 && <p>Te faltan {pesos(remaining)} para el envío gratis.</p>}
    {contact && rate && !pickup && <>
      {sandbox && <p>Usa datos ficticios para esta prueba. No se solicitará un envío real.</p>}
      <Field label="Nombre de quien recibe"><input required autoComplete="shipping name" maxLength={120} value={value.recipient}
        onChange={e => change({ recipient: e.target.value })} /></Field>
      <Field label="Teléfono de contacto"><input type="tel" required autoComplete="shipping tel" maxLength={32} value={value.phone}
        onChange={e => change({ phone: e.target.value })} /></Field>
      <Field label="Calle, número y departamento"><input required autoComplete="shipping street-address" maxLength={240} value={value.address}
        onChange={e => change({ address: e.target.value })} /></Field>
    </>}
  </div>;
}

export function DeliverySummary({ row }) {
  const { delivery, dispatch } = row;
  if (!delivery) return dispatch ? <div className="delivery-summary">
    <strong>{dispatch.carrier}</strong>
    {dispatch.tracking && <p>Seguimiento · {dispatch.tracking}</p>}
    {dispatch.cost != null && <p>Pagado en sucursal · {pesos(dispatch.cost * 100)}</p>}
  </div> : null;
  const pickup = delivery.method === 'pickup';
  const collect = delivery.method === 'collect';
  const diff = dispatch?.cost == null ? null : delivery.fee - dispatch.cost * 100;
  return <div className="delivery-summary">
    <div><strong><MapPin size={16}/> {deliveryModes[delivery.method]}</strong>
      <b>{collect ? 'Por pagar' : delivery.fee ? pesos(delivery.fee) : 'Gratis'}</b></div>
    {!pickup && <>
      <p>{delivery.recipient} · {delivery.phone}</p>
      <p>{delivery.address} · {communes[delivery.commune]}, {regions[delivery.commune.slice(0,2)]}</p>
      {dispatch && <p><b>{dispatch.carrier}</b>{dispatch.tracking && ' · Seguimiento ' + dispatch.tracking}</p>}
      {diff != null && <p>Pagado en sucursal · {pesos(dispatch.cost * 100)}<br />
        {diff === 0 ? 'Coincide con lo cobrado' : diff < 0 ? 'Costo a tu cargo · ' + pesos(-diff) : 'Diferencia a favor · ' + pesos(diff)}</p>}
    </>}
  </div>;
}

export function DispatchEditor({ row, save, label, disabled }) {
  const [carrier, setCarrier] = useState(row.dispatch?.carrier || '');
  const [tracking, setTracking] = useState(row.dispatch?.tracking || row.tracking || '');
  const [cost, setCost] = useState(row.dispatch?.cost ?? '');
  return <form className="dispatch-form" onSubmit={e => {
    e.preventDefault();
    save({ carrier, tracking, cost: cost === '' ? null : Number(cost) });
  }}>
    <Field label="Transportista"><input required maxLength={80} placeholder="CorreosChile u otro" value={carrier}
      onChange={e => setCarrier(e.target.value)} /></Field>
    <div className="delivery-pair">
      <Field label="N.º de seguimiento"><input maxLength={100} value={tracking} onChange={e => setTracking(e.target.value)} /></Field>
      <Field label="Pagado en sucursal (CLP)"><input type="number" min="0" max="1000000" step="1"
        placeholder="Opcional" value={cost} onChange={e => setCost(e.target.value)} /></Field>
    </div>
    <button type="submit" className="button compact" disabled={disabled || !carrier.trim()}>{label}</button>
  </form>;
}
