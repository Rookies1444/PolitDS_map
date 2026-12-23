import React from 'react';
import { createRoot } from 'react-dom/client';
import 'maplibre-gl/dist/maplibre-gl.css';
import './styles.css';
import App from './App.jsx';
import Owner from './Owner.jsx';
import { PAGE, reloadOnPageChange } from './page.js';

// Keeps the site itself in the browser, so it opens without a connection (see sw.js). Not in development.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {}));
}

reloadOnPageChange();
createRoot(document.getElementById('root')).render(PAGE === 'owner' ? <Owner /> : <App />);
