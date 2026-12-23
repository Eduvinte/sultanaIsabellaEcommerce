import React, { useState } from 'react';
import { Calculator, ExternalLink, MapPin, Trash2 } from 'lucide-react';
import { deliveryPrice } from '../shared/shipping.js';
import { communes, regions } from '../shared/chile.js';
import { Destination, pesos, regionCodes } from './Delivery.jsx';
import { api, ErrorText, Field } from './ui.jsx';

function PriceInput({ value, update, label, min = 0, max = 1000000 }) {
  return <span className="delivery-amount"><span aria-hidden="true">$</span>
    <input required type="number" aria-label={label} value={value} step="1" min={min} max={max}
      onChange={e => update(e.target.value === '' ? '' : Number(e.target.value))} /></span>;
}

function Simulator({ config }) {
  const [target, setTarget] = useState({ region: '13', commune: '13101' });
  const [goods, setGoods] = useState(25000);
  const price = deliveryPrice(config, 'home', target.commune, goods * 100);
  return <section className="delivery-card delivery-example">
    <h2><Calculator size={21}/> Simular un envío</h2>
    <Destination value={target} change={patch => setTarget(t => ({ ...t, ...patch }))} />
    <Field label="Productos después de descuentos">
      <PriceInput value={goods} label="Valor de los productos" update={setGoods} max={100000000} />
    </Field>
    <div className="delivery-quote" aria-live="polite">
      {price && goods !== '' && goods >= 0 ? <>
        <div><span>Despacho</span><b>{price.fee ? pesos(price.fee) : 'Gratis'}</b></div>
        <div><strong>Total</strong><strong>{pesos(goods * 100 + price.fee)}</strong></div>
        <small>{price.free ? 'Alcanza el mínimo para envío gratis' : price.override ? 'Tarifa especial de la comuna' : 'Tarifa regional'}</small>
      </> : target.commune && !price ? 'Sin cobertura o tarifa incompleta.' : 'Elige un destino e ingresa el monto.'}
    </div>
    <p>La simulación incluye los cambios sin guardar.</p>
  </section>;
}

function Exceptions({ config, change }) {
  const [area, setArea] = useState({ region: '13', commune: '' });
  const [value, setValue] = useState('');
  const [blocked, setBlocked] = useState(false);
  const entries = Object.entries(config.exceptions);
  function remove(code) {
    const copy = { ...config.exceptions };
    delete copy[code];
    change({ exceptions: copy });
  }
  return <section className="delivery-card">
    <h2>Excepciones por comuna</h2>
    <p>Estas reglas reemplazan el precio regional. Puedes excluir un destino sin afectar las demás comunas.</p>
    <form className="dispatch-form" onSubmit={e => {
      e.preventDefault();
      change({ exceptions: { ...config.exceptions, [area.commune]: blocked ? null : value } });
      setArea({ ...area, commune: '' }); setValue(''); setBlocked(false);
    }}>
      <Destination value={area} change={patch => setArea(prev => ({ ...prev, ...patch }))} />
      <div className="delivery-pair">
        <Field label="Regla"><select value={blocked ? 'block' : 'fee'} onChange={e => setBlocked(e.target.value === 'block')}>
          <option value="fee">Tarifa especial</option><option value="block">Sin cobertura</option>
        </select></Field>
        {!blocked && <Field label="Valor en pesos"><PriceInput value={value} label="Tarifa especial" update={setValue} /></Field>}
      </div>
      <button className="button compact secondary" disabled={!area.commune || (!blocked && value === '')}>Aplicar regla</button>
    </form>
    {entries.map(([code, fee]) => <div key={code} className="delivery-line">
      <b>{communes[code]}</b><span>{fee === null ? 'Sin cobertura' : pesos(fee * 100)}</span>
      <button className="icon-button" aria-label={'Quitar regla de ' + communes[code]} onClick={() => remove(code)}><Trash2 size={16}/></button>
    </div>)}
  </section>;
}

export default function ShippingAdmin({ initial, reload, notify }) {
  const [config, setConfig] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dirty, setDirty] = useState(false);
  function change(patch) {
    setConfig(c => ({ ...c, ...patch }));
    setDirty(true);
    setError('');
  }
  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const result = await api('/admin/shipping', { method: 'PUT', body: config });
      setConfig(result);
      setDirty(false);
      await reload();
      notify('Tarifas guardadas para los próximos pedidos.');
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  return <div className="delivery-admin">
    <div className="delivery-origin">
      <div><MapPin size={19}/> Origen · Colina, Región Metropolitana</div>
      <a href="https://www.correos.cl/cotizador" target="_blank" rel="noreferrer" className="text-link">Cotizar en CorreosChile <ExternalLink size={15}/></a>
    </div>
    <fieldset className="delivery-layout" disabled={busy}>
      <div className="delivery-col">
        <form className="delivery-col" id="shipping-config" onSubmit={save}>
          <section className="delivery-card">
            <h2>Tarifas por región</h2>
            <p>Precios fijos en CLP por pedido. Los valores iniciales son estimaciones para paquetes pequeños de hasta 500 g.</p>
            <div className="delivery-regions">
              {['13', ...regionCodes.filter(id => id !== '13')].map(id => <label key={id}>
                <span>{regions[id]}</span><PriceInput label={regions[id]} value={config.rates[id]}
                  update={price => change({ rates: { ...config.rates, [id]: price } })} />
              </label>)}
            </div>
          </section>
          <section className="delivery-card">
            <h2>Opciones de entrega</h2>
            <label className="checkbox"><input type="checkbox" checked={config.pickup}
              onChange={e => change({ pickup: e.target.checked })}/> Retiro gratis en Colina, previa coordinación</label>
            <label className="checkbox"><input type="checkbox" checked={config.collect}
              onChange={e => change({ collect: e.target.checked })}/> Por pagar al transportista al recibir</label>
            <label className="checkbox"><input type="checkbox" checked={config.freeFrom !== null}
              onChange={e => change({ freeFrom: e.target.checked ? 50000 : null })}/> Envío gratis desde un monto mínimo</label>
            {config.freeFrom !== null && <Field label="Mínimo tras aplicar los cupones">
              <PriceInput value={config.freeFrom} update={price => change({ freeFrom: price })}
                label="Mínimo de envío gratis" min={1} max={100000000} /></Field>}
          </section>
        </form>
        <Exceptions config={config} change={change} />
      </div>
      <div className="delivery-col">
        <Simulator config={config} />
        <section className="delivery-card">
          <h2>Despacho manual</h2>
          <p>Elige el transportista al despachar. Registra el costo y el seguimiento en Pedidos. La tarifa cobrada no cambiará.</p>
          <p>CorreosChile exige enviar las joyas como valores declarados. Confirma la cobertura y el costo en sucursal.</p>
          <a href="https://www.correos.cl/web/correos-chile-empresas/condiciones-de-servicio" target="_blank" rel="noreferrer"
            className="text-link">Condiciones de CorreosChile <ExternalLink size={14}/></a>
        </section>
      </div>
    </fieldset>
    <div className="delivery-save">
      <ErrorText>{error}</ErrorText>
      <span role="status">{dirty ? 'Cambios sin guardar' : 'Tarifas vigentes'}</span>
      <button className="button secondary compact" disabled={!dirty || busy} onClick={() => {
        setConfig(initial); setDirty(false); setError('');
      }}>Descartar</button>
      <button className="button compact" form="shipping-config" disabled={!dirty || busy}>{busy ? 'Guardando…' : 'Guardar tarifas'}</button>
    </div>
  </div>;
}
