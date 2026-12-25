import React, { useEffect, useState } from 'react';
import { ArrowLeft, Printer } from 'lucide-react';
import { instagramUrl, shopName } from '../shared/brand.js';
import { api, Brand, ErrorText } from './ui.jsx';

function Paragraph({ text }) {
  const parts = text.split(/((?:contacto|pedidos|devoluciones)@celisajoyas\.com|https:\/\/www\.instagram\.com\/sultana_isabella\/)/);
  return <p>{parts.map((part, index) => {
    if (part === instagramUrl) return <a key={index} href={instagramUrl} target="_blank" rel="noreferrer">@sultana_isabella</a>;
    if (part.endsWith('@celisajoyas.com')) return <a key={index} href={'mailto:' + part}>{part}</a>;
    return part;
  })}</p>;
}

export default function StoreInfo() {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api('/informacion').then(setInfo).catch(() => setError('No pudimos cargar la información. Vuelve a intentarlo o escribe a contacto@celisajoyas.com.'));
  }, []);
  useEffect(() => {
    if (!info) return;
    const section = info.sections.find(s => '#' + s.id === location.hash);
    if (section) document.getElementById(section.id)?.scrollIntoView();
  }, [info]);
  return <>
    <header className="info-header shell">
      <a href="/" aria-label={shopName + ', inicio'}><Brand /></a>
      <a href="/" className="text-link"><ArrowLeft size={17}/> Volver a la tienda</a>
    </header>
    <main className="info-page shell">
      <div className="info-heading">
        <h1>Información de compra</h1>
        {info && <button className="text-link" onClick={() => window.print()}><Printer size={18}/> Imprimir o guardar</button>}
      </div>
      <ErrorText>{error}</ErrorText>
      {!info && !error && <p role="status">Cargando información…</p>}
      {info?.preview && <p className="info-preview">Estamos preparando la colección. Las ventas están cerradas y estas condiciones son preliminares.</p>}
      {info && <div className="info-layout">
        <nav aria-label="Índice de información">
          {info.sections.map(s => <a key={s.id} href={'#' + s.id}>{s.title}</a>)}
        </nav>
        <article>
          {info.sections.map(s => <section id={s.id} key={s.id}>
            <h2>{s.title}</h2>
            {s.items.map(([heading, text]) => <div key={heading}>
              <h3>{heading}</h3>
              <Paragraph text={text} />
            </div>)}
          </section>)}
        </article>
      </div>}
      <a className="text-link info-return" href="/"><ArrowLeft size={17}/> Volver a la tienda</a>
    </main>
  </>;
}
