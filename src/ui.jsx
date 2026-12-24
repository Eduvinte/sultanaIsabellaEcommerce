import { shopName } from '../shared/brand.js';
import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

export async function api(path, { method = 'GET', body, raw } = {}) {
  const response = await fetch('/api' + path, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : raw ? { 'Content-Type': raw.type } : undefined,
    body: body ? JSON.stringify(body) : raw
  });
  if (response.status === 204) return;
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || 'No se pudo completar la solicitud.'), { status: response.status });
  return data;
}

export function Star({ className = '' }) {
  return <svg className={'star ' + className} width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M12 0c1.8 7.15 4.85 10.2 12 12-7.15 1.8-10.2 4.85-12 12C10.2 16.85 7.15 13.8 0 12 7.15 10.2 10.2 7.15 12 0Z" />
  </svg>;
}

export function Brand({ stacked = false }) {
  const [name, category] = shopName.toUpperCase().split(' ');
  return <span className={'brand ' + (stacked ? 'brand-stacked' : '')}>
    <Star /><span><strong>{name}</strong><small>{category}</small></span>
  </span>;
}

export function Dialog({ title, drawer = false, onClose, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const element = ref.current;
    element.showModal();
    const prior = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      element.close();
      document.body.style.overflow = prior;
    };
  }, []);
  return <dialog ref={ref} className={drawer ? 'dialog drawer' : 'dialog'} aria-label={title}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => { if (event.target === ref.current) onClose(); }}>
    <section className="dialog-inner">
      <header className="dialog-title"><h2>{title}</h2><button type="button" className="icon-button" aria-label="Cerrar" onClick={onClose}><X /></button></header>
      {children}
    </section>
  </dialog>;
}

export function ErrorText({ children }) {
  return children ? <p className="error-text" role="alert">{children}</p> : null;
}

export function Field({ label, children, wide = false }) {
  return <label className={'field' + (wide ? ' field-wide' : '')}><span>{label}</span>{children}</label>;
}
