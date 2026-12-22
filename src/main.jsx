import React from 'react';
import { createRoot } from 'react-dom/client';
import Admin from './Admin.jsx';
import Store from './Store.jsx';
import './styles.css';

const isAdmin = window.location.pathname.replace(/\/$/, '') === '/admin';
if (isAdmin) document.title = 'Administración · Sultana Isabella';
createRoot(document.getElementById('root')).render(isAdmin ? <Admin /> : <Store />);
