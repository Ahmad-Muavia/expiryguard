import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import { initSqlServer } from './services/sqlServerClient.js';
import { removeOldSamples } from './services/storageService.js';
import './index.css';

removeOldSamples();

// Where products are stored has to be known before the first render.
initSqlServer().then(() => {
  ReactDOM.createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
});
