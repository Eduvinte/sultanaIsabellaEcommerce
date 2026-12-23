import React, { useEffect, useState } from 'react';
import { ArrowLeft, Box, ClipboardList, ExternalLink, LogOut, Pencil, Search, ShoppingBag, Tag, Ticket, Trash2 } from 'lucide-react';
import { categories, money } from '../shared/catalog.js';
import { AddButton, ConfirmDelete, Editor, OrderDetail } from './AdminForms.jsx';
import { api, Brand, ErrorText, Field } from './ui.jsx';

const sections = [
  { id: 'products', title: 'Productos', description: 'Administra las piezas de tu colección.', icon: ShoppingBag },
  { id: 'stock', title: 'Inventario', description: 'Consulta existencias y ajusta las unidades disponibles.', icon: Box },
  { id: 'offers', title: 'Ofertas', description: 'Define precios especiales y programa su vigencia.', icon: Tag },
  { id: 'coupons', title: 'Códigos promocionales', description: 'Crea descuentos para aplicar en la bolsa.', icon: Ticket },
  { id: 'orders', title: 'Pedidos', description: 'Consulta los pedidos recibidos y actualiza su estado.', icon: ClipboardList }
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
        <td>{row.stock}</td>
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

const sandboxLabels = {
  CREATING: 'Iniciando', PENDING: 'Pendiente', PAID: 'Pagado en prueba', FAILED: 'Rechazado',
  EXPIRED: 'Vencido', ERROR: 'No iniciado'
};

function SandboxOrders({ rows, reload, notify }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  async function verify(reference) {
    setBusy(reference);
    setError('');
    try {
      const result = await api('/admin/sumup/checkouts/' + reference + '/refresh', { method: 'POST' });
      if (result.state === 'PAID') {
        try {
          const saved = JSON.parse(sessionStorage.getItem('sultana-sumup'));
          if (saved?.reference === reference) {
            if (JSON.stringify(saved.cart) === localStorage.getItem('sultana-bolsa')) localStorage.removeItem('sultana-bolsa');
            sessionStorage.removeItem('sultana-sumup');
          }
        } catch {}
      }
      notify('SumUp Sandbox · ' + sandboxLabels[result.state]);
      await reload();
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy('');
    }
  }
  useEffect(() => {
    const reference = new URLSearchParams(location.search).get('sumup');
    if (/^SI-TEST-[A-F0-9]{16}$/.test(reference)) {
      history.replaceState(null, '', '/admin?seccion=pedidos');
      verify(reference);
    }
  }, []);
  return <section className="table-panel sandbox-panel" aria-label="SumUp Sandbox">
    <header>
      <div><h2>SumUp Sandbox</h2><p>Solo pruebas. No hay cobros reales ni cambios de inventario.</p></div>
      <a href="/" className="button compact">Probar compra <ExternalLink size={15} /></a>
    </header>
    <ErrorText>{error}</ErrorText>
    <Table headers={['Prueba', 'Total', 'Estado', 'Confirmación']} empty="Inicia una compra de prueba desde la bolsa.">
      {rows.map(row => <tr key={row.reference}>
        <td><strong>{row.lines.map(line => line.quantity + ' × ' + line.name).join(', ')}</strong>
          <small>{row.reference} · {dateOnly(row.created)}</small></td>
        <td>{money(row.total, 'CLP')}{row.code && <small>{row.code}</small>}</td>
        <td><Badge tone={row.state === 'PAID' ? 'green' : row.state === 'PENDING' ? 'amber' : 'neutral'}>
          {sandboxLabels[row.state]}</Badge>
          {row.transactionCode && <small>{row.transactionCode}</small>}</td>
        <td>{['PENDING', 'FAILED'].includes(row.state)
          ? <button className="button secondary compact" disabled={!!busy} onClick={() => verify(row.reference)}>
            {busy === row.reference ? 'Verificando…' : 'Verificar'}</button>
          : row.notifiedAt ? 'Aviso verificado' : row.verifiedAt ? 'API verificada' : '—'}</td>
      </tr>)}
    </Table>
  </section>;
}

function OrderTable({ rows, select }) {
  return <div className="table-panel">
    <Table headers={['Pedido', 'Cliente', 'Fecha', 'Total', 'Estado', 'Acciones']} empty="Aún no hay pedidos.">
      {rows.map(row => <tr key={row.id}>
        <td><strong>{row.reference}</strong>{row.payment_state && <small>Flow · {row.payment_state}</small>}</td><td>{row.name}</td><td>{dateOnly(row.created)}</td>
        <td>{money(row.subtotal - row.discount, row.currency)}</td>
        <td><Badge tone={row.status === 'Cancelado' ? 'red' : row.status === 'Pendiente' ? 'amber' : 'green'}>{row.status}</Badge></td>
        <td><button className="button secondary compact" onClick={() => select(row)}>Ver pedido</button></td>
      </tr>)}
    </Table>
  </div>;
}

function Login({ afterLogin }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault();
    setError('');
    setBusy(true);
    const body = Object.fromEntries(new FormData(event.currentTarget));
    try {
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
      <h1>Administración</h1>
      <form onSubmit={submit}>
        <Field label="Correo electrónico"><input required type="email" name="email" autoComplete="username" /></Field>
        <Field label="Contraseña"><input required type="password" name="password" autoComplete="current-password" /></Field>
        <ErrorText>{error}</ErrorText>
        <button className="button" disabled={busy}>{busy ? 'Entrando…' : 'Iniciar sesión'}</button>
      </form>
    </section>
  </main>;
}

export default function Admin() {
  const [signedIn, setSignedIn] = useState(null);
  const [data, setData] = useState(null);
  const [active, setActive] = useState(() => {
    const query = new URLSearchParams(location.search);
    return query.has('sumup') || query.get('seccion') === 'pedidos' ? 'orders' : 'products';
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
  useEffect(() => { checkSession(); }, []);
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
  if (!signedIn) return <Login afterLogin={() => setSignedIn(true)} />;

  const edit = row => setModal({ type: 'edit', row });
  const remove = row => setModal({ type: 'delete', row });
  const close = () => setModal(null);
  return <div className="admin-shell">
    <aside className="admin-sidebar">
      <a className="admin-brand" href="/" aria-label="Sultana Isabella, tienda"><Brand stacked /></a>
      <nav aria-label="Administración">
        {sections.map(({ id, title, icon: Icon }) => <button key={id} aria-current={active === id ? 'page' : undefined} onClick={() => { setActive(id); setNotice(''); }}><Icon /> {title}</button>)}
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
        {active === 'orders' && <>
          {data.sumupSandbox && <SandboxOrders rows={data.sandboxOrders} reload={reload} notify={setNotice} />}
          {data.preview ? <p className="notice">Vista previa · La tienda no recibe pedidos reales.</p>
            : data.currency === 'CLP' && !data.flowEnabled && <p className="notice">Flow está desactivado. Los pedidos nuevos se confirman manualmente.</p>}
          <OrderTable rows={data.orders} select={row => setModal({ type: 'order', row })} />
        </>}
        {modal?.type === 'edit' && <Editor resource={active} row={modal.row} data={data} close={close} complete={complete} />}
        {modal?.type === 'delete' && <ConfirmDelete resource={active} row={modal.row} close={close} complete={complete} />}
        {modal?.type === 'order' && <OrderDetail row={modal.row} flowEnabled={data.flowEnabled} close={close} complete={complete} />}
      </>}
    </main>
  </div>;
}
