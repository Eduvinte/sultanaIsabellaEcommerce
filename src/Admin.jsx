import { shopName } from '../shared/brand.js';
import React, { useEffect, useState } from 'react';
import { ArrowLeft, Box, ClipboardList, CreditCard, Activity, Undo2, ExternalLink, LogOut, Pencil, Search, ShoppingBag, Tag, Ticket, Trash2, Truck } from 'lucide-react';
import { deliveryTotal } from '../shared/shipping.js';
import { categories, money } from '../shared/catalog.js';
import { AddButton, ConfirmDelete, Editor, OrderDetail } from './AdminForms.jsx';
import { api, Brand, ErrorText, Field } from './ui.jsx';

const SandboxPanel = React.lazy(() => import('./SandboxPanel.jsx'));
const ShippingAdmin = React.lazy(() => import('./ShippingAdmin.jsx'));

const sections = [
  { id: 'products', title: 'Productos', description: 'Administra las piezas de tu colección.', icon: ShoppingBag },
  { id: 'stock', title: 'Inventario', description: 'Consulta existencias y ajusta las unidades disponibles.', icon: Box },
  { id: 'offers', title: 'Ofertas', description: 'Define precios especiales y programa su vigencia.', icon: Tag },
  { id: 'coupons', title: 'Códigos promocionales', description: 'Crea descuentos para aplicar en la bolsa.', icon: Ticket },
  { id: 'orders', title: 'Pedidos', description: 'Consulta los pedidos recibidos y actualiza su estado.', icon: ClipboardList },
  { id: 'despachos', title: 'Despachos', description: 'Define cuánto cobrar por enviar cada pedido.', icon: Truck },
  { id: 'pagos', title: 'Pagos', description: 'Consulta los cobros de prueba y recupera pagos pendientes.', icon: CreditCard, sandbox: true },
  { id: 'devoluciones', title: 'Devoluciones', description: 'Gestiona solicitudes, recepción de piezas y reembolsos.', icon: Undo2, sandbox: true },
  { id: 'monitoreo', title: 'Monitoreo', description: 'Revisa los avisos, las verificaciones y los errores de SumUp.', icon: Activity, sandbox: true }
];

function Badge({ children, tone = 'neutral' }) {
  return <span className={'badge ' + tone}><i aria-hidden="true" />{children}</span>;
}

function StockStatus({ stock }) {
  if (stock === 0) return <Badge tone="red">Agotado</Badge>;
  if (stock < 5) return <Badge tone="amber">Stock bajo</Badge>;
  return <Badge tone="green">Disponible</Badge>;
}

function PromotionStatus({ row }) {
  if (row.live && row.max_uses != null && row.uses >= row.max_uses) return <Badge tone="amber">Límite alcanzado</Badge>;
  if (row.live) return <Badge tone="green">Activa</Badge>;
  const scheduled = row.active && row.starts && row.starts > new Date().toISOString();
  return <Badge>{scheduled ? 'Programada' : row.active ? 'Vencida' : 'Inactiva'}</Badge>;
}

function Table({ headers, children, empty }) {
  return <div className="table-scroll"><table>
    <thead><tr>{headers.map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
    <tbody>{children.length ? children : <tr><td colSpan={headers.length} className="table-empty">{empty}</td></tr>}</tbody>
  </table></div>;
}

function Actions({ row, edit, remove }) {
  const label = row.name || row.code || 'oferta';
  return <div className="table-actions">
    <button className="icon-button" aria-label={'Editar ' + label} onClick={() => edit(row)}><Pencil size={17} /></button>
    <button className="icon-button" aria-label={'Eliminar ' + label} onClick={() => remove(row)}><Trash2 size={17} /></button>
  </div>;
}

function ProductTable({ data, inventory, edit, remove }) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const rows = data.products.filter(product => (!category || product.category === category)
    && (product.name + ' ' + product.sku).toLowerCase().includes(search.trim().toLowerCase()));
  const headers = inventory ? ['Producto', 'Categoría', 'Unidades disponibles', 'Estado', 'Acciones'] : ['Producto', 'Categoría', 'Precio', 'Inventario', 'Estado', 'Acciones'];
  return <div className="table-panel">
    <div className="table-toolbar">
      <label className="table-search"><Search size={19} /><input type="search" placeholder="Buscar producto…" aria-label="Buscar producto" value={search} onChange={event => setSearch(event.target.value)} /></label>
      <select aria-label="Filtrar por categoría" value={category} onChange={event => setCategory(event.target.value)}>
        <option value="">Todas las categorías</option>{categories.map(item => <option key={item}>{item}</option>)}
      </select>
    </div>
    <Table headers={headers} empty="No hay productos para mostrar.">
      {rows.map(row => <tr key={row.id}>
        <td><div className="product-cell"><img src={row.image} alt="" /><div><strong>{row.name}</strong><small>SKU: {row.sku}</small></div></div></td>
        <td>{row.category}</td>
        {!inventory && <td>{money(row.price, data.currency)}</td>}
        <td>{row.stock}{inventory && data.sumupSandbox &&
          <small className="stock-sandbox">Sandbox · {Math.max(0, row.stock - (data.sandboxStock[row.id] || 0))} disponibles</small>}</td>
        <td>{inventory || (row.published && row.stock < 5) ? <StockStatus stock={row.stock} /> : row.published ? <Badge tone="green">Publicado</Badge> : <Badge>Borrador</Badge>}</td>
        <td>{inventory ? <button className="button secondary compact" onClick={() => edit(row)}>Ajustar</button> : <Actions row={row} edit={edit} remove={remove} />}</td>
      </tr>)}
    </Table>
  </div>;
}

const dateOnly = date => new Intl.DateTimeFormat('es', { dateStyle: 'medium' }).format(new Date(date));

function PromotionTable({ resource, data, edit, remove }) {
  const offer = resource === 'offers';
  const names = new Map(data.products.map(product => [product.id, product.name]));
  return <div className="table-panel">
    <Table headers={offer ? ['Producto', 'Precio de oferta', 'Vigencia', 'Estado', 'Acciones'] : ['Código', 'Descuento', 'Usos', 'Vigencia', 'Estado', 'Acciones']}
      empty={offer ? 'Aún no hay ofertas.' : 'Aún no hay códigos promocionales.'}>
      {data[resource].map(row => <tr key={row.id}>
        <td><strong>{offer ? names.get(row.product_id) : row.code}</strong></td>
        <td>{offer || row.kind === 'fixed' ? money(offer ? row.price : row.value, data.currency) : row.value + ' %'}</td>
        {!offer && <td>{row.uses}{row.max_uses != null && ' / ' + row.max_uses}</td>}
        <td>{row.starts ? dateOnly(row.starts) : 'Sin inicio'} · {row.ends ? dateOnly(row.ends) : 'Sin fin'}</td>
        <td><PromotionStatus row={row} /></td><td><Actions row={row} edit={edit} remove={remove} /></td>
      </tr>)}
    </Table>
  </div>;
}

function OrderTable({ rows, select }) {
  return <div className="table-panel">
    <Table headers={['Pedido', 'Cliente', 'Fecha', 'Total', 'Estado', 'Acciones']} empty="Aún no hay pedidos.">
      {rows.map(row => <tr key={row.id}>
        <td><strong>{row.reference}</strong>{row.payment_state && <small>{row.sumup_payment ? 'SumUp' : 'Flow'} · {row.payment_state}</small>}</td><td>{row.name}</td><td>{dateOnly(row.created)}</td>
        <td>{money(deliveryTotal(row), row.currency)}</td>
        <td><Badge tone={row.status === 'Cancelado' ? 'red' : row.status === 'Pendiente' ? 'amber' : 'green'}>{row.status}</Badge></td>
        <td><button className="button secondary compact" onClick={() => select(row)}>Ver pedido</button></td>
      </tr>)}
    </Table>
  </div>;
}

function Login({ accessLink, afterLogin }) {
  const [activating, setActivating] = useState(Boolean(accessLink));
  const reset = accessLink?.reset;
  const [activatedEmail, setActivatedEmail] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    setError('');
    const body = Object.fromEntries(new FormData(event.currentTarget));
    if (activating && body.password !== body.repeat) {
      setError('Las contraseñas no coinciden.');
      return;
    }
    setBusy(true);
    try {
      if (activating) {
        await api(reset ? '/reset-admin-password' : '/activate-admin', { method: 'POST', body: {
          token: accessLink.token, email: body.email, password: body.password
        } });
        setActivatedEmail(body.email);
        setActivating(false);
        return;
      }
      await api('/login', { method: 'POST', body });
      afterLogin();
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy(false);
    }
  }
  return <main className="login-wrap">
    <a href="/" className="text-link login-back"><ArrowLeft size={17} /> Volver a la tienda</a>
    <section className="login-card">
      <Brand stacked />
      <h1>{activating ? (reset ? 'Cambia tu contraseña' : 'Activa tu cuenta') : 'Administración'}</h1>
      {activating && <p>Escribe el correo al que llegó el enlace y elige una contraseña de al menos 12 caracteres.</p>}
      {activatedEmail && <p className="notice" role="status">{reset ? 'Contraseña actualizada.' : 'Cuenta activada.'} Inicia sesión con tu nueva contraseña.</p>}
      <form key={activating ? 'activate' : 'login'} onSubmit={submit}>
        <Field label="Correo electrónico"><input required type="email" name="email" autoComplete="username" defaultValue={activatedEmail} /></Field>
        <Field label={activating ? 'Nueva contraseña' : 'Contraseña'}><input required type="password" name="password"
          minLength={activating ? 12 : undefined} maxLength={512} autoComplete={activating ? 'new-password' : 'current-password'} /></Field>
        {activating && <Field label="Repite la contraseña"><input required type="password" name="repeat" minLength={12} maxLength={512} autoComplete="new-password" /></Field>}
        <ErrorText>{error}</ErrorText>
        <button className="button" disabled={busy}>{activating
          ? (busy ? 'Guardando…' : reset ? 'Guardar nueva contraseña' : 'Crear contraseña')
          : (busy ? 'Entrando…' : 'Iniciar sesión')}</button>
        {activating && <button type="button" className="text-link" disabled={busy} onClick={() => {
          setError('');
          setActivating(false);
        }}>{reset ? 'Volver al inicio de sesión' : 'Ya tengo una cuenta'}</button>}
      </form>
    </section>
  </main>;
}

export default function Admin({ accessLink }) {
  const [signedIn, setSignedIn] = useState(accessLink ? false : null);
  const [link, setLink] = useState(accessLink);
  const [data, setData] = useState(null);
  const [active, setActive] = useState(() => {
    const query = new URLSearchParams(location.search);
    if (query.has('sumup') || query.get('seccion') === 'pedidos') return 'orders';
    return sections.find(s => s.id === query.get('seccion'))?.id || 'products';
  });
  const [modal, setModal] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const section = sections.find(section => section.id === active);

  async function checkSession() {
    setError('');
    try {
      setSignedIn((await api('/session')).authenticated);
    } catch (error) {
      setError(error.message);
    }
  }
  async function reload() {
    setError('');
    try {
      setData(await api('/admin'));
    } catch (error) {
      if (error.status === 401) {
        setModal(null);
        setData(null);
        setSignedIn(false);
      } else {
        setError(error.message);
      }
    }
  }
  useEffect(() => { if (!accessLink) checkSession(); }, [accessLink]);
  useEffect(() => { if (signedIn) reload(); }, [signedIn]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  async function complete(message) {
    setModal(null);
    setNotice(message);
    await reload();
  }

  async function signOut() {
    try {
      await api('/logout', { method: 'POST' });
      setData(null);
      setSignedIn(false);
      setActive('products');
    } catch (error) {
      setError(error.message);
    }
  }

  if (signedIn === null) return <main className="admin-loading">
    {error ? <><ErrorText>{error}</ErrorText><button className="text-link" onClick={checkSession}>Reintentar</button></> : <p role="status">Cargando administración…</p>}
  </main>;
  if (!signedIn) return <Login accessLink={link} afterLogin={() => { setLink(null); setSignedIn(true); }} />;

  const edit = row => setModal({ type: 'edit', row });
  const remove = row => setModal({ type: 'delete', row });
  const close = () => setModal(null);
  return <div className="admin-shell">
    <aside className="admin-sidebar">
      <a className="admin-brand" href="/" aria-label={shopName + ', tienda'}><Brand stacked /></a>
      <nav aria-label="Administración">
        {sections.filter(s => s.id === 'despachos' ? data?.shipping : !s.sandbox || data?.sumupSandbox).map(({ id, title, icon: Icon }) => <button key={id} aria-current={active === id ? 'page' : undefined} onClick={() => { setActive(id); setNotice(''); history.replaceState(null, '', '/admin?seccion=' + (id === 'orders' ? 'pedidos' : id)); }}><Icon /> {title}</button>)}
      </nav>
      <div className="admin-side-bottom">
        <a href="/"><ExternalLink /> Ver tienda</a><button onClick={signOut}><LogOut /> Cerrar sesión</button>
      </div>
    </aside>
    <main className="admin-main">
      <header className="admin-heading"><div><h1>{section.title}</h1><p>{section.description}</p></div>
        {data && ['products', 'offers', 'coupons'].includes(active) && <AddButton resource={active} onClick={() => edit(undefined)} />}
      </header>
      {notice && <div className="notice" role="status">{notice}</div>}
      <ErrorText>{error}</ErrorText>
      {error && <button className="text-link" onClick={reload}>Reintentar</button>}
      {!data && !error && <p role="status">Cargando datos…</p>}
      {data && <>
        {['products', 'stock'].includes(active) && <>
          <div className="admin-stats">
            <div><span>Productos publicados</span><strong>{data.products.filter(p => p.published).length}</strong></div>
            <div><span>Unidades en inventario</span><strong>{data.products.reduce((total, p) => total + p.stock, 0)}</strong></div>
            <div><span>Stock bajo</span><strong>{data.products.filter(p => p.stock < 5).length}</strong></div>
          </div>
          <ProductTable key={active} data={data} inventory={active === 'stock'} edit={edit} remove={remove} />
        </>}
        {['offers', 'coupons'].includes(active) && <PromotionTable resource={active} data={data} edit={edit} remove={remove} />}
        {active === 'despachos' && (data.shipping ?
          <React.Suspense fallback={<p role="status">Cargando tarifas…</p>}>
            <ShippingAdmin initial={data.shipping} reload={reload} notify={setNotice} />
          </React.Suspense> : <p>Los despachos desde Colina requieren precios en CLP.</p>)}
        {(active === 'orders' || section.sandbox) && data.sumupSandbox &&
          <React.Suspense fallback={<p role="status">Cargando pruebas…</p>}>
            <SandboxPanel key={active} data={data} reload={reload} notify={setNotice} section={active} />
          </React.Suspense>}
        {section.sandbox && !data.sumupSandbox && <p className="notice">SumUp Sandbox está desactivado.</p>}
        {active === 'orders' && <>
          {data.preview ? <p className="notice">{data.productionConfigured ? 'SumUp en producción · Ventas cerradas. Puedes editar el catálogo sin recibir pedidos ni cobros.' : 'Vista previa · La tienda no recibe pedidos reales.'}</p>
            : data.sumupLive ? <p className="notice">Cobros reales en CLP · SumUp confirma los pagos.</p>
            : data.currency === 'CLP' && !data.flowEnabled && <p className="notice">Los pedidos nuevos se confirman manualmente.</p>}
          {data.mailStatus?.configured && <p className="notice">{data.mailStatus.enabled
            ? 'Resend · Avisos de pago, cancelación, vencimiento, entrega y devoluciones activos.'
            : 'Resend configurado · El envío de correos a clientes está pausado.'}</p>}
          <OrderTable rows={data.orders} select={row => setModal({ type: 'order', row })} />
        </>}
        {modal?.type === 'edit' && <Editor resource={active} row={modal.row} data={data} close={close} complete={complete} />}
        {modal?.type === 'delete' && <ConfirmDelete resource={active} row={modal.row} close={close} complete={complete} />}
        {modal?.type === 'order' && <OrderDetail row={modal.row} flowEnabled={data.flowEnabled} sumupLive={data.sumupLive} close={close} complete={complete} />}
      </>}
    </main>
  </div>;
}
