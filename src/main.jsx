import { shopName } from '../shared/brand.js';
import { migrateStorage } from './storage.js';
import React from 'react';
import { createRoot } from 'react-dom/client';
import Admin from './Admin.jsx';
import Store from './Store.jsx';
import StoreInfo from './StoreInfo.jsx';
import './styles.css';

try { migrateStorage(localStorage, sessionStorage); } catch { /* Almacenamiento restringido. */ }
const path = window.location.pathname.replace(/\/$/, '');
const isAdmin = path === '/admin';
const isInfo = path === '/informacion';
if (isAdmin) document.title = 'Administración · ' + shopName;
if (isInfo) document.title = 'Información de compra · ' + shopName;
createRoot(document.getElementById('root')).render(isAdmin ? <Admin /> : isInfo ? <StoreInfo /> : <Store />);
