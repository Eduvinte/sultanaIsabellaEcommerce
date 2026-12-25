import { demoCoupon } from '../shared/brand.js';
import React, { useEffect, useState } from 'react';
import { ImagePlus, Plus } from 'lucide-react';
import { categories, money } from '../shared/catalog.js';
import { deliveryTotal } from '../shared/shipping.js';
import { DeliverySummary, DispatchEditor } from './Delivery.jsx';
import { api, Dialog, ErrorText, Field } from './ui.jsx';

const localDate = value => {
  if (!value) return '';
  const date = new Date(value);
  return new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
const toIso = value => value ? new Date(value).toISOString() : null;
const toCents = value => Math.round(Number(value) * 100);
const fromCents = value => value == null ? '' : value / 100;

function Amount({ name, value, min, currency }) {
  const step = currency === 'CLP' ? 1 : 0.01;
  return <input name={name} type="number" min={min ?? step} max="1000000" step={step} defaultValue={fromCents(value)} required />;
}

function Dates({ row }) {
  return <>
    <Field label="Inicio (opcional)"><input name="starts" type="datetime-local" defaultValue={localDate(row.starts)} /></Field>
    <Field label="Fin (opcional)"><input name="ends" type="datetime-local" defaultValue={localDate(row.ends)} /></Field>
    <label className="checkbox field-wide"><input name="active" type="checkbox" defaultChecked={row.active ?? true} /> Activar promoción</label>
  </>;
}

function ProductFields({ row, preview, selectFile, currency }) {
  return <>
    <Field label="Nombre del producto"><input name="name" required maxLength="120" defaultValue={row.name} /></Field>
    <Field label="SKU"><input name="sku" required maxLength="40" defaultValue={row.sku} /></Field>
    <Field label="Categoría"><select name="category" defaultValue={row.category || ''} required>
      <option value="" disabled>Selecciona una categoría</option>
      {categories.map(category => <option key={category}>{category}</option>)}
    </select></Field>
    <Field label={`Precio (${currency})`}><Amount currency={currency} name="price" value={row.price} /></Field>
    {!row.id && <Field label="Inventario inicial"><input name="stock" type="number" min="0" max="999999" step="1" required defaultValue="0" /></Field>}
    <Field label="Descripción" wide><textarea name="description" rows="3" required maxLength="1500" defaultValue={row.description} /></Field>
    <label className="upload-area field-wide">
      {preview ? <img src={preview} alt="Vista previa del producto" /> : <span className="upload-icon"><ImagePlus /></span>}
      <span><strong>{preview ? 'Cambiar imagen' : 'Subir imagen'}</strong><small>JPG, PNG o WebP · hasta 8 MB</small></span>
      <input type="file" accept="image/jpeg,image/png,image/webp" aria-label="Imagen del producto" onChange={selectFile} />
    </label>
    <label className="checkbox field-wide"><input type="checkbox" name="published" defaultChecked={row.published ?? true} /> Publicar en la tienda</label>
  </>;
}

function OfferFields({ row, products, currency }) {
  return <>
    <Field label="Producto" wide><select name="productId" required defaultValue={row.product_id || ''}>
      <option value="" disabled>Selecciona un producto</option>{products.map(product => <option key={product.id} value={product.id}>
        {product.name} · {money(product.price, currency)}
      </option>)}
    </select></Field>
    <Field label={`Precio de oferta (${currency})`} wide><Amount currency={currency} name="price" value={row.price} /></Field>
    <Dates row={row} />
  </>;
}

function CouponFields({ row, currency }) {
  const [kind, setKind] = useState(row.kind || 'percent');
  return <>
    <Field label="Código"><input name="code" required minLength="3" maxLength="32" pattern="[A-Za-z0-9][A-Za-z0-9_\x2D]{2,31}" className="uppercase" placeholder={demoCoupon} defaultValue={row.code} /></Field>
    <Field label="Tipo"><select name="kind" value={kind} onChange={event => setKind(event.target.value)}><option value="percent">Porcentaje</option><option value="fixed">Importe fijo</option></select></Field>
    <Field label={kind === 'percent' ? 'Descuento (%)' : `Descuento (${currency})`}>
      {kind === 'percent' ? <input key="percent" name="value" type="number" min="1" max="100" step="1" required defaultValue={row.kind === kind ? row.value : ''} />
        : <Amount key="fixed" currency={currency} name="value" value={row.kind === kind ? row.value : null} />}
    </Field>
    <Field label={`Compra mínima (${currency})`}><Amount currency={currency} name="minimum" value={row.minimum ?? 0} min="0" /></Field>
    <Field label="Límite de usos (opcional)" wide><input name="maxUses" type="number" min="1" max="999999" step="1" defaultValue={row.max_uses ?? ''} /></Field>
    <Dates row={row} />
  </>;
}

const names = { products: 'producto', offers: 'oferta', coupons: 'código promocional' };

export function Editor({ resource, row = {}, data, close, complete }) {
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(row.image || '');
  const [uploaded, setUploaded] = useState(row.image || '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const inventory = resource === 'stock';
  const title = inventory ? 'Ajustar inventario' : row.id ? 'Editar ' + names[resource] : resource === 'offers' ? 'Nueva oferta' : 'Nuevo ' + names[resource];

  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  function selectFile(event) {
    const file = event.target.files[0];
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 8 * 1024 * 1024) {
      event.target.value = '';
      setError('Selecciona una imagen JPG, PNG o WebP de hasta 8 MB.');
      return;
    }
    setError('');
    setFile(file);
    setUploaded('');
  }

  async function submit(event) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError('');
    try {
      let body;
      if (inventory) {
        await api(`/admin/products/${row.id}/stock`, { method: 'PATCH', body: { change: Number(values.change) } });
      } else {
        if (resource === 'products') {
          let image = uploaded;
          if (file && !image) {
            image = (await api('/admin/images', { method: 'POST', raw: file })).image;
            setUploaded(image);
          }
          if (!image) throw new Error('Sube una imagen del producto.');
          body = { name: values.name, sku: values.sku, category: values.category, description: values.description, image,
            price: toCents(values.price), stock: Number(values.stock || 0), published: values.published === 'on' };
        } else {
          const dates = { active: values.active === 'on', starts: toIso(values.starts), ends: toIso(values.ends) };
          body = resource === 'offers'
            ? { ...dates, productId: Number(values.productId), price: toCents(values.price) }
            : { ...dates, code: values.code, kind: values.kind, value: values.kind === 'percent' ? Number(values.value) : toCents(values.value),
              minimum: toCents(values.minimum), maxUses: values.maxUses ? Number(values.maxUses) : null };
        }
        await api('/admin/' + resource + (row.id ? '/' + row.id : ''), { method: row.id ? 'PUT' : 'POST', body });
      }
      await complete(inventory ? 'Inventario actualizado.' : 'Cambios guardados.');
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy(false);
    }
  }

  return <Dialog title={title} onClose={() => { if (!busy) close(); }}>
    <form className="editor-form" onSubmit={submit}>
      {inventory && <>
        <p className="field-wide editor-context">{row.name} · {row.stock} unidades disponibles</p>
        <Field label="Unidades a sumar o restar" wide><input name="change" type="number" min={-row.stock} max={999999 - row.stock} step="1" placeholder="Ej. 5 o -2" required /></Field>
      </>}
      {resource === 'products' && <ProductFields row={row} preview={preview} selectFile={selectFile} currency={data.currency} />}
      {resource === 'offers' && <OfferFields row={row} products={data.products} currency={data.currency} />}
      {resource === 'coupons' && <CouponFields row={row} currency={data.currency} />}
      <div className="field-wide"><ErrorText>{error}</ErrorText></div>
      <div className="dialog-actions field-wide">
        <button type="button" className="button secondary" disabled={busy} onClick={close}>Cancelar</button>
        <button className="button" disabled={busy}>{busy ? 'Guardando…' : 'Guardar cambios'}</button>
      </div>
    </form>
  </Dialog>;
}

export function ConfirmDelete({ resource, row, close, complete }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function remove() {
    setBusy(true);
    try {
      await api(`/admin/${resource}/${row.id}`, { method: 'DELETE' });
      await complete('Registro eliminado.');
    } catch (error) {
      setError(error.message);
      setBusy(false);
    }
  }
  return <Dialog title="Eliminar registro" onClose={() => { if (!busy) close(); }}>
    <p>¿Quieres eliminar {row.name || row.code || 'esta oferta'}?</p>
    <ErrorText>{error}</ErrorText>
    <div className="dialog-actions"><button className="button secondary" onClick={close} disabled={busy}>Cancelar</button>
      <button className="button danger" onClick={remove} disabled={busy}>{busy ? 'Eliminando…' : 'Eliminar'}</button></div>
  </Dialog>;
}

function Returns({ row, busy, submit }) {
  const [requestId] = useState(() => crypto.randomUUID());
  const remaining = deliveryTotal(row) - row.refunded;
  const open = row.returns.find(item => !item.closed);
  function request(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    submit('returns', { id: requestId, action: 'request', baseline: row.refunded,
      amount: toCents(form.get('amount')), reason: form.get('reason') });
  }
  return <section className="flow-controls">
    <strong>Devoluciones · Reembolsado {money(row.refunded, 'CLP')}</strong>
    {row.returns.map(item => <div className="order-meta" key={item.id}>
      <strong>{item.resolution || 'Solicitud recibida'} · {money(item.amount, 'CLP')}</strong>
      <span>{item.reason}</span>
    </div>)}
    {remaining > 0 && <button className="button secondary" disabled={busy}
      onClick={() => submit('refresh')}>Verificar reembolsos en SumUp</button>}
    {open ? <>
      <p>Gestiona el reembolso en SumUp. La tienda avisa al cliente cuando comprueba el movimiento.</p>
      {row.refunded !== open.baseline && <p>El monto devuelto difiere del solicitado. Revisa el saldo en SumUp.</p>}
      <button className="text-link" disabled={busy} onClick={() => {
        if (window.confirm('¿Cerrar esta solicitud? El saldo y el inventario se mantendrán sin cambios.')) {
          submit('returns', { id: open.id, action: 'close' });
        }
      }}>Cerrar solicitud manualmente</button>
    </> : remaining > 0 && <details>
      <summary>Registrar solicitud de devolución</summary>
      <form className="flow-controls" onSubmit={request}>
        <p>Registra aquí una solicitud recibida del cliente. El reembolso se tramita por separado en SumUp.</p>
        <Field label="Monto solicitado en CLP"><input type="number" required min="1" max={remaining / 100} name="amount" /></Field>
        <Field label="Motivo interno"><textarea required maxLength="300" name="reason" /></Field>
        <button className="button" disabled={busy}>Registrar solicitud</button>
      </form>
    </details>}
  </section>;
}

export function OrderDetail({ row, flowEnabled, sumupLive, close, complete }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState('');
  const [copied, setCopied] = useState(false);
  async function dispatch(body) {
    setBusy(true);
    try {
      await api('/admin/orders/' + row.id + '/dispatch', { method: 'PUT', body });
      await complete('Despacho actualizado.');
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  const payment = row.payment_state || (link && 'Pendiente');
  const fullyRefunded = row.refunded > 0 && row.refunded === deliveryTotal(row);
  const statuses = payment ? (row.status === 'Confirmado' && !fullyRefunded ? ['Entregado'] : [])
    : row.status === 'Pendiente' ? ['Confirmado', 'Cancelado'] : row.status === 'Confirmado' ? ['Entregado', 'Cancelado'] : [];
  const provider = row.sumup_payment ? 'SumUp' : 'Flow';
  async function sumupAction(path, body) {
    setBusy(true);
    setError('');
    try {
      const result = await api('/admin/orders/' + row.id + '/sumup/' + path, { method: 'POST', body });
      if (path === 'returns') await complete(body.action === 'close' ? 'Solicitud cerrada.' : 'Solicitud registrada.');
      else if (path === 'refresh') await complete('Total reembolsado en SumUp · ' + money(result.refunded, 'CLP'));
      else await complete('SumUp · ' + result.state);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  async function managePayment(refresh = false) {
    setBusy(true);
    setError('');
    try {
      const data = await api('/admin/orders/' + row.id + '/' + provider.toLowerCase() + (refresh ? '/refresh' : ''), { method: 'POST' });
      if (data.checkoutUrl) setLink(data.checkoutUrl);
      else await complete(provider + ' · ' + data.state);
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy(false);
    }
  }
  async function save(event) {
    event.preventDefault();
    const status = new FormData(event.currentTarget).get('status');
    setBusy(true);
    try {
      await api('/admin/orders/' + row.id, { method: 'PATCH', body: { status } });
      await complete('Pedido actualizado.');
    } catch (error) {
      setError(error.message);
      setBusy(false);
    }
  }
  return <Dialog title={row.reference} onClose={() => { if (!busy) link ? complete('Enlace de pago generado.') : close(); }}>
    <div className="order-meta"><strong>{row.name}</strong><span>{row.email}</span>{row.phone && <span>{row.phone}</span>}{row.notes && <p>{row.notes}</p>}</div>
    <ul className="order-lines">{row.lines.map(line => <li key={line.id}><span>{line.quantity} × {line.name}</span><span>{money(line.price * line.quantity, row.currency)}</span></li>)}</ul>
    {row.coupon_code && <p>Descuento {row.coupon_code} · {money(row.discount, row.currency)}</p>}
    <DeliverySummary row={row}/>
    <p><strong>Total {money(deliveryTotal(row), row.currency)}</strong></p>
    <p>Estado actual · {row.status}</p>
    {row.mail?.length > 0 && <div className="order-meta"><strong>Correos del pedido</strong>
      {row.mail.map((m,i) => <span key={i}>{m.title} · {m.state}</span>)}
    </div>}
    {!fullyRefunded && row.delivery && row.delivery.method !== 'pickup' && ['Confirmado','Entregado'].includes(row.status) &&
      <DispatchEditor row={row} save={dispatch} disabled={busy} label="Guardar despacho" />}
    {payment && <p>{provider} · {payment}{row.sumup_code && ' · ' + row.sumup_code}{row.flow_order && ' · N.º ' + row.flow_order}{row.environment === 'sandbox' && ' (prueba)'}</p>}
    {sumupLive && !!row.sumup_payment && payment === 'Pagado' && <Returns row={row} busy={busy} submit={sumupAction}/>}
    {row.status === 'Pendiente' && row.currency === 'CLP' && deliveryTotal(row) > 0 &&
      <div className="flow-controls">
        {flowEnabled && !row.sumup_payment && !link && <>
          {!payment && <p>Al crear el enlace, Flow pasará a confirmar el pago. El enlace vence en 30 minutos.</p>}
          <button className="button secondary" disabled={busy} onClick={() => managePayment()}>
            {payment ? 'Ver enlace de pago' : 'Crear enlace de pago con Flow'}
          </button>
        </>}
        {link && <>
          <Field label="Enlace de pago"><input readOnly value={link} onFocus={event => event.target.select()} /></Field>
          <button className="button" disabled={busy} onClick={async () => {
            try { await navigator.clipboard.writeText(link); setCopied(true); }
            catch { setError('Selecciona y copia el enlace en el campo de arriba.'); }
          }}>{copied ? 'Enlace copiado' : 'Copiar enlace'}</button>
        </>}
        {payment && <button className="text-link" disabled={busy} onClick={() => managePayment(true)}>Verificar pago en {provider}</button>}
        {sumupLive && !!row.sumup_payment && payment === 'Pendiente' && <>
          {!!row.declined && <p>Último intento rechazado. El pedido sigue reservado.</p>}
          <button className="text-link" disabled={busy} onClick={() => {
            if (window.confirm('¿Cancelar ' + row.reference + ' y desactivar el enlace de pago en SumUp? Se liberará la reserva.')) {
              sumupAction('cancel', { reference: row.reference });
            }
          }}>Cancelar pedido pendiente</button>
        </>}
      </div>}
    <ErrorText>{error}</ErrorText>
    {statuses.length > 0 && <form className="order-update" onSubmit={save}>
      <Field label="Cambiar estado"><select name="status" required defaultValue=""><option value="" disabled>Selecciona un estado</option>{statuses.map(status => <option key={status}>{status}</option>)}</select></Field>
      <button className="button" disabled={busy}>{busy ? 'Guardando…' : 'Actualizar'}</button>
    </form>}
  </Dialog>;
}

export function AddButton({ resource, onClick }) {
  return <button className="button" onClick={onClick}><Plus size={19} />{resource === 'offers' ? 'Nueva oferta' : 'Nuevo ' + names[resource]}</button>;
}
