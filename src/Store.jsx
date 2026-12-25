import { shopName, instagramUrl } from '../shared/brand.js';
import { cartKey, paymentKey, sandboxKey } from './storage.js';
import React, { Fragment, useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, Instagram, Menu, Minus, Plus, Search, ShoppingBag, Trash2 } from 'lucide-react';
import { categories, money } from '../shared/catalog.js';
import { deliveryPrice } from '../shared/shipping.js';
import { DeliveryChoice } from './Delivery.jsx';
import { api, Brand, Dialog, ErrorText, Field, Star } from './ui.jsx';


function returnReceipt() {
  return /^#pago=((?:sumup-)?[a-f0-9]{48})$/.exec(location.hash)?.[1] || null;
}

function readCart() {
  try {
    const saved = JSON.parse(localStorage.getItem(cartKey) || '{}');
    return Object.fromEntries(Object.entries(saved).filter(([id, count]) => /^\d+$/.test(id) && Number.isSafeInteger(count) && count > 0));
  } catch {
    return {};
  }
}

function Price({ product, currency }) {
  return <span className="price">
    {product.salePrice != null && <s>{money(product.price, currency)}</s>}
    <span>{money(product.salePrice ?? product.price, currency)}</span>
  </span>;
}

function PaymentResult({ receipt, close, paid }) {
  const sumup = receipt.startsWith('sumup-');
  const provider = sumup ? 'SumUp' : 'Flow';
  const [payment, setPayment] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    let timer;
    async function check() {
      setError('');
      try {
        const data = await api(sumup ? '/sumup/live/receipt' : '/flow/receipt', { method: 'POST', body: { receipt } });
        if (!active) return;
        setPayment(data);
        if (data.state === 'Pendiente') timer = setTimeout(check, 10000);
        else if (data.state === 'Pagado') paid(receipt);
      } catch (error) {
        if (active) setError(error.message);
      }
    }
    check();
    return () => { active = false; clearTimeout(timer); };
  }, [receipt, attempt, paid, sumup]);

  const success = payment?.state === 'Pagado';
  const pending = payment?.state === 'Pendiente';
  const declined = pending && payment.declined && payment.checkoutUrl;
  const title = payment?.refunded > 0 ? 'Reembolso confirmado' : success ? 'Pago confirmado'
    : declined ? 'Pago rechazado' : pending ? 'Pago en verificación'
    : payment?.state === 'Vencido' ? 'Pedido vencido' : payment?.state === 'Cancelado' ? 'Pedido cancelado' : 'Pago no completado';
  return <Dialog title={'Pago con ' + provider} onClose={close}>
    <div className="cart-empty" aria-live="polite">
      {payment ? <>
        {success && <span className="success-icon"><Check /></span>}
        <h3>{title}</h3>
        <p><strong>{payment.reference}</strong> · {money(payment.total, payment.currency)} CLP</p>
        <p>{payment.refunded > 0 ? 'Total reembolsado por SumUp · ' + money(payment.refunded, payment.currency) + ' CLP'
          : success ? 'Gracias por tu compra. Te contactaremos para coordinar la entrega.'
          : declined ? 'SumUp rechazó el último intento. Si aún no pagaste, puedes volver a intentarlo con este pedido.'
          : pending ? 'Estamos esperando la confirmación de ' + provider + '. Guarda tu referencia y evita repetir el pago.'
          : 'El pedido se canceló. Puedes volver a intentarlo desde tu bolsa.'}</p>
        {sumup && pending && payment.checkoutUrl && !error &&
          <a className="text-link" href={payment.checkoutUrl}>{declined ? 'Reintentar en SumUp' : 'Si aún no pagaste, continúa en SumUp'}</a>}
      </> : !error && <p>Consultando el estado de tu pago…</p>}
      <ErrorText>{error}</ErrorText>
      {error && <button className="text-link" onClick={() => setAttempt(n => n + 1)}>Verificar otra vez</button>}
      <button className="button" onClick={close}>Volver a la tienda</button>
    </div>
  </Dialog>;
}

function Cart({ lines, change, currency, flowEnabled, preview, sumupSandbox, sumupLive, shipping, termsVersion, onPayment, onClose, onOrder, backToCatalog }) {
  const [selection, setDestination] = useState({ method: 'home', region: '', commune: '', recipient: '', phone: '', address: '' });
  const destination = selection.method !== 'home' && !shipping?.[selection.method]
    ? { ...selection, method: 'home' } : selection;
  const [code, setCode] = useState('');
  const [applied, setApplied] = useState('');
  const [quote, setQuote] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [checkout, setCheckout] = useState(false);
  const [method, setMethod] = useState(flowEnabled ? 'flow' : 'manual');
  const [result, setResult] = useState(null);
  const token = useRef(crypto.randomUUID());
  const items = lines.map(({ product, quantity }) => ({ id: product.id, quantity }));
  const subtotal = lines.reduce((sum, { product, quantity }) => sum + (product.salePrice ?? product.price) * quantity, 0);
  const pricedCart = JSON.stringify({ items, subtotal });
  const sandboxRequest = useRef(null);
  const discount = quote?.signature === pricedCart ? quote.discount : 0;
  const goods = subtotal - discount;
  const rate = deliveryPrice(shipping, destination.method, destination.commune, goods);
  const expectedTotal = goods + (rate?.fee ?? 0);
  const delivery = !shipping ? undefined : destination.method === 'pickup' ? { method: 'pickup' } : destination;
  const needsDestination = !!shipping && !rate;
  const canPay = flowEnabled && expectedTotal > 0;
  const useFlow = canPay && method === 'flow';
  const unavailable = lines.some(({ product, quantity }) => quantity > product.stock);

  useEffect(() => {
    if (quote && quote.signature !== pricedCart) {
      setApplied('');
      setQuote(null);
    }
  }, [pricedCart, quote]);

  async function apply(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const data = await api('/quote', { method: 'POST', body: { items, code } });
      setApplied(data.code || '');
      setQuote({ ...data, signature: pricedCart });
    } catch (error) {
      setApplied('');
      setQuote(null);
      setError(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function startSandbox(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const signature = JSON.stringify({ items, expectedTotal, applied, delivery });
    if (sandboxRequest.current?.signature !== signature) {
      sandboxRequest.current = { signature, token: crypto.randomUUID() };
    }
    try {
      const result = await api('/admin/sumup/checkouts', {
        method: 'POST', body: { items, code: applied, delivery, expectedTotal, token: sandboxRequest.current.token }
      });
      if (!result.checkoutUrl) throw new Error('Revisa el resultado en Administración → Pagos antes de volver a intentarlo.');
      try {
        const cart = Object.fromEntries(items.map(({ id, quantity }) => [id, quantity]));
        sessionStorage.setItem(sandboxKey, JSON.stringify({ reference: result.reference, cart }));
      } catch {}
      window.location.assign(result.checkoutUrl);
    } catch (error) {
      if (error.status && error.status < 500) sandboxRequest.current = null;
      setError(error.message);
      if (error.status === 409) await onOrder(false);
      setBusy(false);
    }
  }

  async function submit(event) {
    event.preventDefault();
    if (shipping && !document.getElementById('delivery-choice').reportValidity()) return;
    setBusy(true);
    setError('');
    try {
      const values = Object.fromEntries(new FormData(event.currentTarget));
      const confirmation = await api('/orders', {
        method: 'POST',
        body: { ...values, items, code: applied, delivery, token: token.current, expectedTotal,
          paymentMethod: sumupLive ? 'sumup' : useFlow ? 'flow' : 'manual' }
      });
      if (confirmation.receipt) {
        try {
          const cart = Object.fromEntries(items.map(({ id, quantity }) => [id, quantity]));
          sessionStorage.setItem(paymentKey, JSON.stringify({ receipt: confirmation.receipt, cart }));
        } catch {}
        if (confirmation.checkoutUrl) window.location.assign(confirmation.checkoutUrl);
        else onPayment(confirmation.receipt);
        return;
      }
      setResult(confirmation);
      onOrder();
    } catch (error) {
      setError(error.message);
      if (error.status === 409) {
        setApplied('');
        setQuote(null);
        await onOrder(false);
      }
    } finally {
      setBusy(false);
    }
  }

  const title = result ? 'Pedido recibido' : checkout ? 'Datos del pedido' : 'Tu bolsa';
  return <Dialog title={title} drawer onClose={() => { if (!busy) onClose(); }}>
    {result ? <div className="cart-empty">
      <span className="success-icon"><Check /></span>
      <h3>Gracias por tu pedido</h3><p>Tu referencia es <strong>{result.reference}</strong>.</p>
      <p>El pedido quedó pendiente de confirmación. Conserva tu referencia para consultarlo.</p>
      <button className="button" onClick={backToCatalog}>Volver a la colección <ArrowRight size={17} /></button>
    </div> : lines.length === 0 ? <div className="cart-empty">
      <ShoppingBag size={40} strokeWidth={1.2} /><h3>Tu bolsa está vacía</h3>
      <button className="button" onClick={backToCatalog}>Explorar colección <ArrowRight size={17} /></button>
    </div> : <>
      {checkout ? <form className="checkout" id="checkout-form" onSubmit={submit}>
        <p>{sumupLive ? 'Pagarás en SumUp y volverás a ' + shopName + ' para ver la confirmación de tu compra.'
          : useFlow ? 'Te llevaremos a Flow para pagar. Te contactaremos para coordinar la entrega.'
          : 'Deja tus datos para que la tienda pueda contactarte y confirmar el pedido.'}</p>
        {canPay && <Field label="Forma de pago"><select value={method} onChange={event => setMethod(event.target.value)} disabled={busy}>
          <option value="flow">Pagar en línea con Flow</option>
          <option value="manual">Coordinar con la tienda</option>
        </select></Field>}
        <Field label="Nombre completo"><input name="name" autoComplete="name" required maxLength="120" /></Field>
        <Field label="Correo electrónico"><input name="email" type="email" autoComplete="email" required maxLength="150" /></Field>
        <Field label="Teléfono (opcional)"><input name="phone" type="tel" autoComplete="tel" maxLength="40" /></Field>
        <Field label="Notas (opcional)"><textarea name="notes" rows="2" maxLength="500" /></Field>
        {sumupLive && <div className="purchase-terms">
          <p><strong>Derecho a retracto</strong> · Tienes 10 días desde que recibas tu joya para solicitarlo. <a href="/informacion#devoluciones" target="_blank" rel="noreferrer">Cómo ejercerlo</a></p>
          <label><input type="checkbox" key={termsVersion} name="acceptedTerms" value={termsVersion} required />
            <span>Acepto los <a href="/informacion#terminos" target="_blank" rel="noreferrer">términos y condiciones</a> y he leído la <a href="/informacion#privacidad" target="_blank" rel="noreferrer">política de privacidad</a>.</span>
          </label>
        </div>}
      </form> : <fieldset className="cart-contents" disabled={busy}>
        <ul className="cart-lines">
          {lines.map(({ product, quantity }) => <li key={product.id}>
            <img src={product.image} alt="" />
            <div><h3>{product.name}</h3><Price product={product} currency={currency} />
              <div className="quantity">
                <button type="button" aria-label={'Quitar una unidad de ' + product.name} onClick={() => change(product.id, quantity - 1)}><Minus size={14} /></button>
                <span>{quantity}</span>
                <button type="button" aria-label={'Sumar una unidad de ' + product.name} disabled={quantity >= product.stock} onClick={() => change(product.id, quantity + 1)}><Plus size={14} /></button>
              </div>
              {quantity > product.stock && <span className="stock-warning">Disponibles: {product.stock}</span>}
            </div>
            <button className="icon-button" aria-label={'Eliminar ' + product.name + ' de la bolsa'} onClick={() => change(product.id, 0)}><Trash2 size={16} /></button>
          </li>)}
        </ul>
        <form className="coupon-form" onSubmit={apply}>
          <Field label="Código promocional"><input value={code} onChange={event => setCode(event.target.value.toUpperCase())} placeholder="Escribe tu código" maxLength="32" /></Field>
          <button className="button secondary" disabled={busy || !code || unavailable}>Aplicar</button>
        </form>
        {applied && <div className="applied"><span><Check size={15} /> {applied} aplicado</span><button onClick={() => { setApplied(''); setQuote(null); setCode(''); }}>Quitar</button></div>}
      </fieldset>}
      {shipping && <form id="delivery-choice" onSubmit={sumupSandbox ? startSandbox : e => e.preventDefault()}>
        <fieldset className="cart-contents" disabled={busy}>
          <DeliveryChoice config={shipping} value={destination} setValue={setDestination} rate={rate}
            goods={goods} contact={sumupSandbox || checkout} sandbox={sumupSandbox} />
        </fieldset>
      </form>}
      <ErrorText>{error}</ErrorText>
      <div className="cart-total">
        <div><span>Subtotal</span><span>{money(subtotal, currency)}</span></div>
        {discount > 0 && <div><span>Descuento</span><span>−{money(discount, currency)}</span></div>}
        {shipping && <div aria-live="polite"><span>{rate?.method === 'pickup' ? 'Retiro' : 'Despacho'}</span>
          <span>{!rate ? 'Por calcular' : rate.method === 'collect' ? 'Por pagar al recibir' : rate.fee ? money(rate.fee, currency) : 'Gratis'}</span></div>}
        <div className="total-line"><strong>{needsDestination ? 'Productos' : 'Total'} ({currency})</strong><strong>{money(expectedTotal, currency)}</strong></div>
        {preview && sumupSandbox ? <>
          <p className="preview-note"><strong>SumUp Sandbox · Solo administración</strong><br />
            Usa una tarjeta de prueba. La reserva de stock se simula sin cobros reales.</p>
          <button className="button" form="delivery-choice" disabled={busy || unavailable || needsDestination || expectedTotal <= 0}>
            {busy ? 'Abriendo SumUp…' : 'Probar con SumUp'} <ArrowRight size={17} />
          </button>
        </> : preview ? <>
          <p className="preview-note">Estamos preparando la colección. Las compras aún no están disponibles.</p>
          <button className="button" onClick={backToCatalog}>Seguir explorando <ArrowRight size={17} /></button>
        </> : checkout ? <>
          <button className="button" form="checkout-form" disabled={busy || unavailable || needsDestination}>{busy ? 'Registrando…' : sumupLive ? 'Pagar con SumUp' : useFlow ? 'Pagar con Flow' : 'Confirmar pedido'} <ArrowRight size={17} /></button>
          <button className="text-link return-link" onClick={() => { setCheckout(false); setError(''); }} disabled={busy}>Volver a la bolsa</button>
        </> : <button className="button" disabled={busy || unavailable || needsDestination} onClick={() => { setError(''); setCheckout(true); }}>Continuar al pedido <ArrowRight size={17} /></button>}
      </div>
    </>}
  </Dialog>;
}

export default function Store() {
  const [catalog, setCatalog] = useState({ products: [], currency: 'MXN' });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [category, setCategory] = useState('Todos');
  const [offers, setOffers] = useState(false);
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [cart, setCart] = useState(readCart);
  const [panel, setPanel] = useState(null);
  const [receipt, setReceipt] = useState(returnReceipt);
  const clearPaidCart = React.useCallback(key => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(paymentKey));
      if (saved?.receipt !== key) return;
      if (JSON.stringify(saved.cart) === JSON.stringify(readCart())) setCart({});
      sessionStorage.removeItem(paymentKey);
    } catch {}
  }, []);
  const collection = useRef(null);
  const search = useRef(null);

  async function refresh() {
    setError('');
    try { setCatalog(await api('/catalog')); }
    catch (error) { setError(error.message); }
    finally { setLoading(false); }
  }

  useEffect(() => { refresh(); }, []);
  useEffect(() => {
    try { localStorage.setItem(cartKey, JSON.stringify(cart)); } catch {}
  }, [cart]);
  useEffect(() => { if (searchOpen) search.current?.focus(); }, [searchOpen]);

  const shown = catalog.products.filter(product => {
    const matchesCategory = category === 'Todos' || product.category === category;
    const matchesQuery = (product.name + ' ' + product.category + ' ' + product.sku).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
    return matchesCategory && matchesQuery && (!offers || product.salePrice != null);
  });
  const lines = catalog.products.filter(product => cart[product.id]).map(product => ({ product, quantity: cart[product.id] }));
  const count = lines.reduce((sum, line) => sum + line.quantity, 0);
  const selected = typeof panel === 'number' ? catalog.products.find(product => product.id === panel) : null;

  function change(id, quantity) {
    setCart(previous => {
      const next = { ...previous };
      if (quantity > 0) next[id] = quantity;
      else delete next[id];
      return next;
    });
  }
  function goToCollection(nextCategory = 'Todos', onlyOffers = false) {
    setCategory(nextCategory);
    setOffers(onlyOffers);
    setQuery('');
    setMenuOpen(false);
    window.requestAnimationFrame(() => collection.current?.scrollIntoView({ behavior: 'smooth' }));
  }

  return <>
    <div className="announcement"><Star /> {catalog.preview ? 'Colección en preparación' : 'Joyas para celebrarte'} <Star /></div>
    <header className="store-header shell">
      <button className="icon-button mobile-menu" aria-label="Menú" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}><Menu /></button>
      <a className="brand-link" href="/" aria-label={shopName + ', inicio'}><Brand /></a>
      <nav className={menuOpen ? 'store-nav open' : 'store-nav'} aria-label="Tienda">
        <a href="/" aria-current={!offers ? 'page' : undefined}>Inicio</a>
        <button onClick={() => goToCollection()}>Colección</button>
        <button className={offers ? 'selected' : ''} onClick={() => goToCollection('Todos', true)}>Ofertas</button>
      </nav>
      <div className="store-actions">
        <button className="icon-button" aria-label="Buscar joyas" aria-expanded={searchOpen} onClick={() => { setSearchOpen(!searchOpen); if (searchOpen) setQuery(''); }}><Search /></button>
        <button className="icon-button bag-button" aria-label={`Abrir bolsa, ${count} artículos`} onClick={() => { setPanel('cart'); refresh(); }}><ShoppingBag /><span aria-hidden="true">{count}</span></button>
      </div>
    </header>
    {searchOpen && <form className="search-bar shell" onSubmit={event => {
      event.preventDefault(); setCategory('Todos'); setOffers(false); collection.current?.scrollIntoView({ behavior: 'smooth' });
    }}>
      <Search size={20} /><input ref={search} type="search" aria-label="Buscar por nombre o categoría" placeholder="Buscar por nombre o categoría…" value={query} onChange={event => { setQuery(event.target.value); setCategory('Todos'); }} />
      <button className="button">Buscar</button>
    </form>}
    <main>
      <section className="hero">
        <div className="hero-copy">
          <h1>Joyas que <em>cuentan historias.</em></h1>
          <p>Joyas artesanales en plata&nbsp;950, cobre, bronce y alpaca.</p>
          <button className="button light" onClick={() => goToCollection()}>Explorar colección <ArrowRight size={20} /></button>
        </div>
        <img className="hero-image" src="/images/hero-jade.webp" alt="Arete de plata martillada, anillo de cobre y collar de perla" fetchPriority="high" />
      </section>
      <nav className="category-ribbon" aria-label="Explorar categorías">
        {categories.map((item, i) => <Fragment key={item}>{i > 0 && <Star />}<button onClick={() => goToCollection(item)}>{item}</button></Fragment>)}
      </nav>
      <section className="collection shell" id="coleccion" ref={collection}>
        <div className="collection-heading"><h2>{offers ? 'Ofertas' : 'La colección'}</h2>
          <button className="text-link" onClick={() => goToCollection('Todos', !offers)}>{offers ? 'Ver colección' : 'Ver ofertas'} <ArrowRight size={19} /></button></div>
        <div className="category-tabs" aria-label="Filtrar colección">
          {['Todos', ...categories].map(item => <button key={item} aria-pressed={category === item} onClick={() => setCategory(item)}>{item}</button>)}
        </div>
        <ErrorText>{error}</ErrorText>
        {error && <button className="text-link" onClick={refresh}>Reintentar</button>}
        {loading && <p role="status" className="empty-list">Cargando la colección…</p>}
        {!loading && !error && shown.length === 0 && <p className="empty-list">No hay joyas que coincidan con esta selección.</p>}
        <div className="product-grid">
          {shown.map(product => <button className="product-card" key={product.id} onClick={() => setPanel(product.id)}>
            <span className="product-image"><img src={product.image} alt="" loading="lazy" />
              {product.stock === 0 ? <span className="product-label">Agotado</span> : product.salePrice != null ? <span className="product-label">Oferta</span> : null}
              <span className="product-open" aria-hidden="true"><Plus size={20} /></span>
            </span>
            <span className="product-name">{product.name}</span><Price product={product} currency={catalog.currency} />
          </button>)}
        </div>
      </section>
    </main>
    <footer className="store-footer">
      <div className="shell footer-content">
        <div className="footer-column">
          <a href="/" aria-label={shopName + ', inicio'}><Brand /></a>
          <a className="text-link" href={instagramUrl} target="_blank" rel="noreferrer"><Instagram size={17} /> Instagram</a>
        </div>
        <nav className="footer-column" aria-label="Atención al cliente">
          <strong>Atención al cliente</strong>
          <a href="/informacion#contacto">Contacto y vendedor</a>
          <a href="/informacion#entregas">Despachos y retiro</a>
          <a href="/informacion#devoluciones">Cambios, retracto y garantía</a>
        </nav>
        <nav className="footer-column" aria-label="Información de compra">
          <strong>Información de compra</strong>
          <a href="/informacion#terminos">Términos y condiciones</a>
          <a href="/informacion#privacidad">Política de privacidad</a>
          <a href="/admin">Administración</a>
        </nav>
      </div>
    </footer>
    {selected && <Dialog title={selected.name} onClose={() => setPanel(null)}>
      <div className="product-detail">
        <img src={selected.image} alt={selected.name} />
        <div><p className="detail-category">{selected.category}</p>
          <Price product={selected} currency={catalog.currency} /><p>{selected.description}</p>
          <button className="button" disabled={(cart[selected.id] || 0) >= selected.stock} onClick={() => {
            change(selected.id, (cart[selected.id] || 0) + 1); setPanel('cart');
          }}><ShoppingBag size={18} /> {selected.stock === 0 ? 'Agotado' : (cart[selected.id] || 0) >= selected.stock ? 'Límite en tu bolsa' : 'Agregar a la bolsa'}</button>
          {(cart[selected.id] || 0) > 0 && <button className="text-link" onClick={() => setPanel('cart')}>Ver mi bolsa <ArrowRight size={16} /></button>}
        </div>
      </div>
    </Dialog>}
    {receipt && <PaymentResult receipt={receipt} paid={clearPaidCart} close={() => {
      history.replaceState(null, '', location.pathname + location.search);
      setReceipt(null);
      refresh();
    }} />}
    {panel === 'cart' && <Cart lines={lines} change={change} currency={catalog.currency} flowEnabled={catalog.flowEnabled} preview={catalog.preview}
      sumupSandbox={catalog.sumupSandbox} sumupLive={catalog.sumupLive} shipping={catalog.shipping} termsVersion={catalog.termsVersion}
      onPayment={key => { history.replaceState(null, '', '/#pago=' + key); setPanel(null); setReceipt(key); }}
      onClose={() => setPanel(null)}
      backToCatalog={() => { setPanel(null); goToCollection(); }}
      onOrder={async (clear = true) => { if (clear) setCart({}); await refresh(); }} />}
  </>;
}
