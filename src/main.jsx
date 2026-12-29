import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import { initSqlServer } from './services/sqlServerClient.js';
import { addDemoSales, addDemoStock } from './services/sampleData.js';
import './index.css';

// Where products are stored has to be known before the first render.
initSqlServer()
  .then(() => addDemoStock())
  .then(() => addDemoSales())
  .catch((err) => console.warn('Sample stock was not added', err)) // the app works without it
  .then(() => {
    ReactDOM.createRoot(document.getElementById('root')).render(
      <React.StrictMode>
        <App />
      </React.StrictMode>
    );
  });
