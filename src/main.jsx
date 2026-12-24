import { shopName } from '../shared/brand.js';
import { migrateStorage } from './storage.js';
import React from 'react';
import { createRoot } from 'react-dom/client';
import Admin from './Admin.jsx';
import Store from './Store.jsx';
import './styles.css';

try { migrateStorage(localStorage, sessionStorage); } catch { /* Almacenamiento restringido. */ }
const isAdmin = window.location.pathname.replace(/\/$/, '') === '/admin';
if (isAdmin) document.title = 'Administración · ' + shopName;
createRoot(document.getElementById('root')).render(isAdmin ? <Admin /> : <Store />);
